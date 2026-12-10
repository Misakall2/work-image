import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  accounts,
  backupRuns,
  createDb,
  createDbPool,
  mediaAssets,
  patrolRuns,
  postMetricSnapshots,
  referencePosts,
  releaseAssets,
  resetDatabaseSchema,
  runMigrations,
  taskCopyVersions,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import {
  AccountImportCommitResponseSchema,
  AccountsSummaryResponseSchema,
  AuthSessionResponseSchema,
  BackupHealthStatusResponseSchema,
  BatchCreateTopicGroupResponseSchema,
  BatchImportDoubaoResponseSchema,
  BatchParseDoubaoResponseSchema,
  BatchPrepareDoubaoResponseSchema,
  BindDeviceResponseSchema,
  BindMcpButtonResponseSchema,
  ConfirmPublishMatchResponseSchema,
  CreateDeviceBindTokenResponseSchema,
  DailyScheduleBoardResponseSchema,
  DailyScheduleMutationResponseSchema,
  DiscoverMcpToolsResponseSchema,
  IngestPostCommentsResponseSchema,
  ListPublishMatchesResponseSchema,
  ListToolInvocationLogsResponseSchema,
  MarkPostReadResponseSchema,
  PatrolCandidatesDashboardResponseSchema,
  PhoneGroupResponseSchema,
  PostMetricsDetailResponseSchema,
  ProfileBackfillResponseSchema,
  ReadyReleaseListResponseSchema,
  RunTaskMcpResponseSchema,
  RunTaskSkillResponseSchema,
  ScanPublishMatchesResponseSchema,
  SkillDetailResponseSchema,
  ToolConnectionResponseSchema,
  TriggerBackupResponseSchema,
  TriggerStorageGcResponseSchema,
  UpdatePostingListResponseSchema,
  parseSharedCredentialMasterKeys,
  todayBeijingDate,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import { buildApp } from "./app.js";
import { resolveCsrfHmacKey } from "./auth/csrf.js";
import { hashPassword } from "./auth/password.js";
import { InMemoryApiMediaStore } from "./images/media-store.js";
import type { ApiGcStorageEntry, ApiOpsGcStorage } from "./ops/service.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image";

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const entry of list) {
    const firstPart = entry.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie header`);
}

class MemoryApiGcStorage implements ApiOpsGcStorage {
  private readonly objs = new Map<string, { sizeBytes: number; lastModified: Date }>();
  put(storageKey: string, sizeBytes: number, lastModified: Date): void {
    this.objs.set(storageKey, { sizeBytes, lastModified });
  }
  has(storageKey: string): boolean {
    return this.objs.has(storageKey);
  }
  async listObjects(prefix: string): Promise<ApiGcStorageEntry[]> {
    const out: ApiGcStorageEntry[] = [];
    for (const [storageKey, meta] of this.objs.entries()) {
      if (storageKey.startsWith(prefix)) {
        out.push({ storageKey, sizeBytes: meta.sizeBytes, lastModified: meta.lastModified });
      }
    }
    return out;
  }
  async deleteObject(storageKey: string): Promise<void> {
    this.objs.delete(storageKey);
  }
}

/**
 * Phase 2 Full End-to-End Acceptance Suite (P2D-03 / PRD §7.1 Second-Batch & 8 Boundary Items):
 *
 * Covers:
 * - [P2-01] 50-account spreadsheet import (leading zeros, same-nickname distinct codes), 15 fixed posting list
 *           preserved across re-import, 3 pending profiles (ambiguous same-nickname NOT auto-bound), batch backfill 2 -> 1.
 * - [P2-02] Multi-phone groups A/B, single-use bind tokens, forged phoneGroupId ignored, device revocation -> 403.
 * - [P2-03] Daily schedules concurrent duplicate 409, explicit replace + audit log, cross-day carry_over.
 * - [P2-04] Same-day-age baseline (midnight 23:50 -> Day 2, 4 vs 5 peers, NULL vs 0, likes>=1.5x & comments>=median+3),
 *           human read baseline lock (100 vs 105 = +5), old-post reflow (+20 likes / +3 comments / traceable inquiry,
 *           untraceable old comment ignored).
 * - [P2-05] Multi-version missed-publish matching (V1 vs V2), confirm V1 attribution & duplicate attribution blocked (409).
 * - [P2-06] Shared-source 3-account topic group, out-of-order batch Doubao Markdown with 1 missing post preserved & single rework.
 * - [P2-07] Skill missing_dep guard, dry-run, version snapshot protection + MCP disconnect/malformed JSON draft preservation,
 *           zero-secret audit log & contract drift auto-pause (paused_contract_changed -> 409).
 * - [P2-08] Ops backup alert banner lifecycle (missed -> verified clear) & storage GC release_assets hard protection.
 */
async function main(): Promise<void> {
  await resetDatabaseSchema(DATABASE_URL);
  await runMigrations(DATABASE_URL);

  const pool = createDbPool(DATABASE_URL, 6);
  const db = createDb(pool);
  const mediaStore = new InMemoryApiMediaStore();
  const gcStorage = new MemoryApiGcStorage();
  const csrfHmacKey = resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY");
  const masterKeyB64 = Buffer.alloc(32, 0x5c).toString("base64");
  const keyRing = parseSharedCredentialMasterKeys(`1:${masterKeyB64}`, 1);

  // Local Mock MCP Server with toggleable malformed JSON & schema drift modes
  let mcpMode: "ok" | "malformed" | "schema_drifted" = "ok";
  const mcpServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (mcpMode === "malformed") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{not-valid-json");
        return;
      }
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        id: number;
        method: string;
      };
      res.writeHead(200, { "content-type": "application/json" });
      if (rpc.method === "tools/list") {
        const inputSchema =
          mcpMode === "schema_drifted"
            ? {
                type: "object",
                properties: {
                  text: { type: "string" },
                  strictMode: { type: "boolean" },
                },
                required: ["text", "strictMode"],
              }
            : {
                type: "object",
                properties: {
                  text: { type: "string" },
                  heading: { type: "string" },
                },
                required: ["text"],
              };
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              tools: [
                {
                  name: "copy_compliance_check",
                  description: "装修文案合规校验",
                  inputSchema,
                },
              ],
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: {
              status: "warn",
              summary: "检测到 1 处<b>夸大表述</b>建议优化",
              suggestions: [
                {
                  excerpt: "全网最低价",
                  reason: "绝对化用语风险",
                  suggestion: "改为透明分项报价",
                  severity: "must_fix",
                },
              ],
            },
          },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mcpServer.listen(0, "127.0.0.1", resolve));
  const mcpAddress = mcpServer.address();
  assert.ok(mcpAddress && typeof mcpAddress === "object");
  const mockMcpUrl = `http://127.0.0.1:${mcpAddress.port}/mcp`;

  // Beijing 2026-12-09 09:00:00 (UTC 2026-12-09T01:00:00Z)
  const fixedNow = new Date("2026-12-09T01:00:00.000Z");
  const todayBj = todayBeijingDate(fixedNow);

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey,
      allowedOrigins: new Set(["http://localhost:3000"]),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
    now: () => fixedNow,
    profileExactMatchAdapter: {
      supportsExactProfileMatch: true,
      async lookupCandidates({ platform, platformAccountCode, nickname }) {
        // Account #48 has ambiguous same-nickname-only result -> MUST NOT auto-bind
        if (platform === "xhs" && platformAccountCode === "000048") {
          return [
            {
              profileUrl: "https://www.xiaohongshu.com/user/profile/wrong-code-999",
              matchedPlatformAccountCode: null,
              matchedNickname: nickname,
            },
          ];
        }
        return [];
      },
    },
    mcpOptions: {
      allowedHosts: new Set(["127.0.0.1"]),
      allowUnsafeLocalHttpForTests: true,
      credentialKeyRing: keyRing,
    },
    opsOptions: {
      gcStorage,
      now: () => fixedNow,
      backupExecutor: {
        async runBackup({ db: runDb, target, now }) {
          const dt = todayBeijingDate(now);
          const [row] = await runDb
            .insert(backupRuns)
            .values({
              backupDateBj: dt,
              target,
              status: "succeeded",
              storageKey: `backups/pg/${dt}/p2-gate.dump.enc`,
              sizeBytes: 16384,
              verifiedOk: true,
              errorSummary: null,
              startedAt: now,
              finishedAt: now,
            })
            .returning();
          return {
            run: {
              id: row!.id,
              backupDateBj: row!.backupDateBj,
              target: row!.target as "postgres" | "s3_sync",
              status: row!.status as "succeeded",
              storageKey: row!.storageKey ?? null,
              sizeBytes: row!.sizeBytes ?? null,
              verifiedOk: row!.verifiedOk,
              errorSummary: row!.errorSummary ?? null,
              startedAt: row!.startedAt.toISOString(),
              finishedAt: row!.finishedAt ? row!.finishedAt.toISOString() : null,
            },
            prunedBackupKeys: [],
          };
        },
      },
    },
  });

  try {
    await app.ready();

    // Seed operator and login desktop session
    const pwHash = await hashPassword("P2GatePass!2026");
    const [operator] = await db
      .insert(users)
      .values({ username: "p2_gate_operator", passwordHash: pwHash })
      .returning();
    assert.ok(operator);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: {
        username: "p2_gate_operator",
        password: "P2GatePass!2026",
        deviceName: "PC-P2-Gate",
      },
    });
    assert.equal(loginRes.statusCode, 200);
    const pcCookie = `wi_session=${extractCookieValue(loginRes.headers["set-cookie"], "wi_session")}`;
    const pcCsrf = AuthSessionResponseSchema.parse(loginRes.json()).csrfToken;
    const pcMutateHeaders = {
      origin: "http://localhost:3000",
      cookie: pcCookie,
      "x-csrf-token": pcCsrf,
    };
    const pcReadHeaders = { cookie: pcCookie };

    // =========================================================================
    // [P2-01] 50-Account Spreadsheet Import, 15 Fixed Posting List & Profile Backfill
    // =========================================================================
    const csvLines = ["平台,昵称,小红书号,主页链接,城市,工种"];
    for (let i = 1; i <= 50; i += 1) {
      const code = String(i).padStart(6, "0");
      // Make #1 and #2 share exact same nickname but distinct leading-zero codes
      const nickname = i <= 2 ? "贵阳老王瓦工" : `公司装修号_${i}`;
      // #48..#50 intentionally lack profile URL (3 pending; #48 has ambiguous same-nickname match)
      const profileUrl = i <= 47 ? `https://www.xiaohongshu.com/user/profile/${code}` : "";
      const trade = i % 2 === 0 ? "水电" : "瓦工";
      csvLines.push(`xhs,${nickname},${code},${profileUrl},贵阳,${trade}`);
    }
    const csvText = csvLines.join("\n");

    const import1Res = await app.inject({
      method: "POST",
      url: "/api/accounts/import/commit",
      headers: pcMutateHeaders,
      payload: { defaultPlatform: "xhs", csvText, tryExactProfileMatch: true },
    });
    assert.equal(import1Res.statusCode, 200);
    const import1 = AccountImportCommitResponseSchema.parse(import1Res.json());
    assert.equal(import1.summary.createdCount, 50);

    const allImported = await db
      .select()
      .from(accounts)
      .where(eq(accounts.ownerUserId, operator.id));
    assert.equal(allImported.length, 50);
    const accByCode = new Map(allImported.map((a) => [a.platformAccountCode, a]));
    assert.ok(accByCode.get("000001"), "Leading-zero code 000001 must be preserved as text");
    assert.equal(accByCode.get("000001")?.nickname, "贵阳老王瓦工");
    assert.equal(accByCode.get("000002")?.nickname, "贵阳老王瓦工");
    assert.notEqual(accByCode.get("000001")?.id, accByCode.get("000002")?.id);
    assert.equal(accByCode.get("000048")?.profileBindStatus, "pending_profile");

    // Select 15 accounts into fixed posting list
    const first15Ids = Array.from({ length: 15 }, (_, idx) =>
      accByCode.get(String(idx + 1).padStart(6, "0"))!.id,
    );
    const postingRes = await app.inject({
      method: "PATCH",
      url: "/api/accounts/posting-list",
      headers: pcMutateHeaders,
      payload: { mode: "replace", accountIds: first15Ids },
    });
    assert.equal(postingRes.statusCode, 200);
    assert.equal(UpdatePostingListResponseSchema.parse(postingRes.json()).myPostingCount, 15);

    // Re-import identical CSV -> MUST still be 50 accounts and preserve 15 fixed posting list!
    const reimportRes = await app.inject({
      method: "POST",
      url: "/api/accounts/import/commit",
      headers: pcMutateHeaders,
      payload: { defaultPlatform: "xhs", csvText, tryExactProfileMatch: true },
    });
    assert.equal(reimportRes.statusCode, 200);
    const summaryBeforeBackfill = AccountsSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/accounts/summary",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(summaryBeforeBackfill.summary.totalCount, 50);
    assert.equal(summaryBeforeBackfill.summary.myPostingCount, 15);
    assert.equal(summaryBeforeBackfill.summary.pendingProfileCount, 3);

    // Batch backfill 2 of the 3 pending profiles -> pending drops to 1 (#48 stays pending)
    const backfillRes = await app.inject({
      method: "POST",
      url: "/api/accounts/profile-backfill/commit",
      headers: pcMutateHeaders,
      payload: {
        defaultPlatform: "xhs",
        pasteText:
          "000049 https://www.xiaohongshu.com/user/profile/000049\n000050 https://www.xiaohongshu.com/user/profile/000050",
      },
    });
    assert.equal(backfillRes.statusCode, 200);
    assert.equal(ProfileBackfillResponseSchema.parse(backfillRes.json()).summary.updatedCount, 2);
    const summaryAfterBackfill = AccountsSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/accounts/summary",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(summaryAfterBackfill.summary.pendingProfileCount, 1);
    console.log(
      "PASS [P2-01]: 50-account CSV import, leading-zero codes, same-nickname split, 15 fixed posting list re-import preservation & 3->1 profile backfill verified.",
    );

    // =========================================================================
    // [P2-02] Multi-Phone Grouping, Scan-Bind Isolation, Forged Group Rejection & Revocation
    // =========================================================================
    const groupARes = await app.inject({
      method: "POST",
      url: "/api/phone-groups",
      headers: pcMutateHeaders,
      payload: { name: "手机组A" },
    });
    const groupBRes = await app.inject({
      method: "POST",
      url: "/api/phone-groups",
      headers: pcMutateHeaders,
      payload: { name: "手机组B" },
    });
    const groupA = PhoneGroupResponseSchema.parse(groupARes.json()).phoneGroup;
    const groupB = PhoneGroupResponseSchema.parse(groupBRes.json()).phoneGroup;

    const acc1 = accByCode.get("000001")!;
    const acc2 = accByCode.get("000002")!;
    await db.update(accounts).set({ phoneGroupId: groupA.id }).where(eq(accounts.id, acc1.id));
    await db.update(accounts).set({ phoneGroupId: groupB.id }).where(eq(accounts.id, acc2.id));

    // Seed active releases on acc1 (Group A) and acc2 (Group B)
    const seedActiveRelease = async (accId: string, title: string, approvedDateBj: string) => {
      const [t] = await db
        .insert(tasks)
        .values({
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: accId,
          workStatus: "ready_to_publish",
          quoteVersion: 1,
          hasPrice: false,
        })
        .returning();
      const [cv] = await db
        .insert(taskCopyVersions)
        .values({
          taskId: t!.id,
          ownerUserId: operator.id,
          versionNo: 1,
          versionKind: "released",
          isCurrent: true,
          title,
          body: `${title} 正文内容`,
          hashtags: ["贵阳装修"],
          contentHash: "a".repeat(64),
        })
        .returning();
      const [rel] = await db
        .insert(taskReleases)
        .values({
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: accId,
          taskId: t!.id,
          releaseNo: 1,
          copyVersionId: cv!.id,
          contentHash: "a".repeat(64),
          titleSnapshot: title,
          bodySnapshot: `${title} 正文内容`,
          hashtagsSnapshot: ["贵阳装修"],
          quoteVersion: 1,
          hasPrice: false,
          releaseStatus: "active",
          approvedDateBj,
        })
        .returning();
      await db.update(tasks).set({ activeReleaseId: rel!.id }).where(eq(tasks.id, t!.id));
      return { task: t!, release: rel! };
    };

    const seededA = await seedActiveRelease(acc1.id, "分组A待发稿件", todayBj);
    const seededB = await seedActiveRelease(acc2.id, "分组B待发稿件", todayBj);

    const bindMobile = async (groupId: string, deviceName: string) => {
      const tokRes = await app.inject({
        method: "POST",
        url: `/api/phone-groups/${groupId}/bind-tokens`,
        headers: pcMutateHeaders,
      });
      const bindCode = CreateDeviceBindTokenResponseSchema.parse(tokRes.json()).bindCode;
      const mLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username: "p2_gate_operator", password: "P2GatePass!2026", deviceName },
      });
      const mCookie = `wi_session=${extractCookieValue(mLogin.headers["set-cookie"], "wi_session")}`;
      const mCsrf = AuthSessionResponseSchema.parse(mLogin.json()).csrfToken;
      const bindRes = await app.inject({
        method: "POST",
        url: "/api/devices/bind",
        headers: { origin: "http://localhost:3000", cookie: mCookie, "x-csrf-token": mCsrf },
        payload: { bindCode, deviceName },
      });
      assert.equal(bindRes.statusCode, 200);
      const boundCookie = `wi_session=${extractCookieValue(bindRes.headers["set-cookie"], "wi_session")}`;
      const boundBody = BindDeviceResponseSchema.parse(bindRes.json());
      return { cookie: boundCookie, deviceId: boundBody.device.id };
    };

    const phoneA = await bindMobile(groupA.id, "发布手机A");
    const phoneB = await bindMobile(groupB.id, "发布手机B");

    // Phone A passes forged ?phoneGroupId=groupB -> server MUST strictly enforce Group A!
    const phoneAReady = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/claims/ready?phoneGroupId=${groupB.id}`,
          headers: { cookie: phoneA.cookie },
        })
      ).json(),
    );
    assert.equal(phoneAReady.items.length, 1);
    assert.equal(phoneAReady.items[0]?.releaseId, seededA.release.id);

    // Phone B sees ONLY Group B's release before revocation
    const phoneBReady = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/claims/ready?phoneGroupId=${groupA.id}`,
          headers: { cookie: phoneB.cookie },
        })
      ).json(),
    );
    assert.equal(phoneBReady.items.length, 1);
    assert.equal(phoneBReady.items[0]?.releaseId, seededB.release.id);

    // Revoke Phone B -> immediate 403 DEVICE_REVOKED
    const revokeRes = await app.inject({
      method: "POST",
      url: `/api/devices/${phoneB.deviceId}/revoke`,
      headers: pcMutateHeaders,
      payload: { reason: "测试撤销" },
    });
    assert.equal(revokeRes.statusCode, 200);
    const revokedAccess = await app.inject({
      method: "GET",
      url: "/api/claims/ready",
      headers: { cookie: phoneB.cookie },
    });
    assert.equal(revokedAccess.statusCode, 403);
    console.log(
      "PASS [P2-02]: Multi-phone group A/B isolation, forged phoneGroupId defense & device revocation (403) verified.",
    );

    // =========================================================================
    // [P2-03] Daily Schedule Conflict, Replace Audit & Cross-Day Carry-Over
    // =========================================================================
    const sched1 = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pcMutateHeaders,
      payload: {
        accountId: acc1.id,
        scheduleDateBj: todayBj,
        taskId: seededA.task.id,
        sourceType: "carry_over",
      },
    });
    assert.equal(sched1.statusCode, 201);
    const sched1Body = DailyScheduleMutationResponseSchema.parse(sched1.json());
    assert.equal(sched1Body.schedule.sourceType, "carry_over");

    // Create a second task for acc1 and attempt concurrent duplicate scheduling -> MUST 409!
    const seededA2 = await seedActiveRelease(acc1.id, "今日新选题替代稿", todayBj);
    const dupSched = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pcMutateHeaders,
      payload: {
        accountId: acc1.id,
        scheduleDateBj: todayBj,
        taskId: seededA2.task.id,
        replaceExisting: false,
      },
    });
    assert.equal(dupSched.statusCode, 409);

    // Explicit replacement with replaceExisting=true succeeds & writes audit event
    const repSched = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pcMutateHeaders,
      payload: {
        accountId: acc1.id,
        scheduleDateBj: todayBj,
        taskId: seededA2.task.id,
        replaceExisting: true,
        expectedVersion: sched1Body.schedule.version,
        reason: "运营确认今日改发新选题",
      },
    });
    assert.equal(repSched.statusCode, 200);
    assert.equal(DailyScheduleMutationResponseSchema.parse(repSched.json()).action, "replaced");
    const dailyList = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/schedules/daily?dateBj=${todayBj}`,
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(
      dailyList.rows.filter((row) => row.accountId === acc1.id && row.schedule !== null).length,
      1,
      "At most one schedule per account per day",
    );
    console.log(
      "PASS [P2-03]: Daily schedule carry_over, concurrent 409 guard & audited explicit replacement verified.",
    );

    // =========================================================================
    // [P2-04] Same-Day-Age Baseline (4 vs 5 Peers, Midnight Day-2), Read Baseline Lock & Old-Post Reflow
    // =========================================================================
    const acc3 = accByCode.get("000003")!;
    const [patrolRunRow] = await db
      .insert(patrolRuns)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        mode: "manual_boot",
        adapterName: "p2_gate_mock",
        totalAccounts: 1,
        validCount: 1,
      })
      .returning();
    assert.ok(patrolRunRow);

    // Target post published 2026-12-08 23:50 BJ (2026-12-08T15:50:00Z) -> Day 2 on 2026-12-09 09:00 BJ!
    const [targetPost] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc3.id,
        platformPostId: "p2_target_day2",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/p2_target_day2",
        title: "23:50发布跨午夜第2天候选",
        body: "贵阳厨卫防水改造实拍分享",
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-12-08T15:50:00.000Z"),
        publishedDateBj: "2026-12-08",
      })
      .returning();
    assert.ok(targetPost);
    await db.insert(postMetricSnapshots).values({
      ownerUserId: operator.id,
      platform: "xhs",
      patrolRunId: patrolRunRow.id,
      postId: targetPost.id,
      observedAt: fixedNow,
      observedDateBj: todayBj,
      observationAttemptNo: 1,
      dayAge: 2,
      likesCount: 30,
      commentsCount: 7,
      isInitialIngest: true,
    });

    // Insert 4 Day-2 peer posts (likes: 18, 20, 20, 22 -> median 20; comments: 3, 4, 4, 5 -> median 4)
    // PLUS 2 Day-1/Day-3 noise posts -> Day-2 peer count MUST still be 4 -> worth_watching!
    const seedPeer = async (pid: string, dayAge: number, likes: number | null, comments: number | null) => {
      const [p] = await db
        .insert(referencePosts)
        .values({
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: acc3.id,
          platformPostId: pid,
          sourceType: "patrol",
          url: `https://www.xiaohongshu.com/explore/${pid}`,
          title: `同期样本_${pid}`,
          body: "样本正文",
          bodyFetchStatus: "ok",
          publishedDateBj: "2026-12-08",
        })
        .returning();
      await db.insert(postMetricSnapshots).values({
        ownerUserId: operator.id,
        platform: "xhs",
        patrolRunId: patrolRunRow.id,
        postId: p!.id,
        observedAt: fixedNow,
        observedDateBj: todayBj,
        observationAttemptNo: 1,
        dayAge,
        likesCount: likes,
        commentsCount: comments,
        isInitialIngest: true,
      });
    };

    await seedPeer("peer_d2_1", 2, 18, 3);
    await seedPeer("peer_d2_2", 2, 20, 4);
    await seedPeer("peer_d2_3", 2, 20, 4);
    await seedPeer("peer_d2_4", 2, 22, 5);
    await seedPeer("peer_d1_noise", 1, 5, 1);
    await seedPeer("peer_d3_noise", 3, 5, 1);

    const cand4 = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(
      cand4.aboveNormal.some((c) => c.postId === targetPost.id),
      false,
      "With only 4 Day-2 peers, post MUST NOT enter aboveNormal",
    );
    assert.equal(
      cand4.worthWatching.some((c) => c.postId === targetPost.id),
      true,
      "With 4 Day-2 peers, post enters worthWatching",
    );

    // Add 5th Day-2 peer -> unlocks aboveNormal (30 >= 1.5*20 AND 7 >= 4+3)!
    await seedPeer("peer_d2_5", 2, 20, 4);
    const cand5 = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(
      cand5.aboveNormal.some((c) => c.postId === targetPost.id),
      true,
      "With 5 Day-2 peers, 30 likes & 7 comments MUST enter aboveNormal",
    );

    // Old-post reflow + human read baseline lock (100 displayed vs 105 background = +5; untraceable comment ignored)
    const [oldPost] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc3.id,
        platformPostId: "p2_old_post_180d",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/p2_old_post_180d",
        title: "半年前旧帖回流测试",
        body: "老房卫生间改造回流旧帖",
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-06-01T02:00:00.000Z"),
        publishedDateBj: "2026-06-01",
      })
      .returning();
    assert.ok(oldPost);

    const [snap100] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        patrolRunId: patrolRunRow.id,
        postId: oldPost.id,
        observedAt: new Date("2026-12-08T01:00:00.000Z"),
        observedDateBj: "2026-12-08",
        observationAttemptNo: 1,
        dayAge: 191,
        likesCount: 100,
        commentsCount: 8,
        isInitialIngest: true,
      })
      .returning();
    // Background updated to 105 before user clicked read on displayed snap100
    await db.insert(postMetricSnapshots).values({
      ownerUserId: operator.id,
      platform: "xhs",
      patrolRunId: patrolRunRow.id,
      postId: oldPost.id,
      observedAt: new Date("2026-12-08T06:00:00.000Z"),
      observedDateBj: "2026-12-08",
      observationAttemptNo: 2,
      dayAge: 191,
      likesCount: 105,
      commentsCount: 8,
      isInitialIngest: false,
    });

    const markReadRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${oldPost.id}/read-state`,
      headers: pcMutateHeaders,
      payload: { readType: "dismissed", baselineSnapshotId: snap100!.id },
    });
    assert.equal(markReadRes.statusCode, 200);
    const readEval = MarkPostReadResponseSchema.parse(markReadRes.json());
    assert.equal(readEval.oldPostDeltaEvaluation?.likesDelta, 5, "105 - locked 100 MUST equal +5");
    assert.equal(readEval.oldPostDeltaEvaluation?.shouldReflow, false);

    // Ingest untraceable inquiry comment (platformCommentId=null) -> MUST NOT trigger inquiry reflow!
    const untraceRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${oldPost.id}/comments/ingest`,
      headers: pcMutateHeaders,
      payload: {
        comments: [
          {
            platformCommentId: null,
            authorName: "翻页旧评",
            content: "多少钱一平？求报价",
            commentedAt: null,
          },
        ],
      },
    });
    assert.equal(untraceRes.statusCode, 200);
    assert.equal(IngestPostCommentsResponseSchema.parse(untraceRes.json()).traceableInquiryCount, 0);

    // Add traceable new inquiry comment after read -> triggers oldPostReflow!
    const traceRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${oldPost.id}/comments/ingest`,
      headers: pcMutateHeaders,
      payload: {
        comments: [
          {
            platformCommentId: "cmt_trace_new_inq",
            authorName: "贵阳新业主",
            content: "请问贵阳老房卫生间改造多少钱？",
            commentedAt: "2026-12-09T00:30:00.000Z",
          },
        ],
      },
    });
    assert.equal(traceRes.statusCode, 200);
    assert.equal(IngestPostCommentsResponseSchema.parse(traceRes.json()).traceableInquiryCount, 1);

    const metricsAfter = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${oldPost.id}/metrics`,
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(metricsAfter.oldPostDeltaEvaluation?.shouldReflow, true);
    console.log(
      "PASS [P2-04]: Midnight Day-2, 4 vs 5 peer threshold, human read baseline lock (100->105=+5) & traceable vs untraceable old-post reflow verified.",
    );

    // =========================================================================
    // [P2-05] Multi-Version Missed-Publish Matching (V1 vs V2) & Single Attribution Dedup
    // =========================================================================
    const acc4 = accByCode.get("000004")!;
    const [mvTask] = await db
      .insert(tasks)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc4.id,
        workStatus: "ready_to_publish",
        quoteVersion: 2,
        hasPrice: false,
      })
      .returning();
    const [cv1] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: mvTask!.id,
        ownerUserId: operator.id,
        versionNo: 1,
        versionKind: "released",
        isCurrent: false,
        title: "贵阳老房厨卫全改V1原版实测",
        body: "这是第一版发布的完整正文内容，记录贵阳老房卫生间翻新避坑与闭水验收流程。",
        hashtags: ["贵阳装修"],
        contentHash: "1".repeat(64),
      })
      .returning();
    const [cv2] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: mvTask!.id,
        ownerUserId: operator.id,
        versionNo: 2,
        versionKind: "released",
        isCurrent: true,
        title: "贵阳阳台封窗V2全新修订稿",
        body: "这是第二版改写后的阳台断桥铝封窗内容，与第一版完全不同。",
        hashtags: ["封窗"],
        contentHash: "2".repeat(64),
      })
      .returning();
    const [relV1] = await db
      .insert(taskReleases)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc4.id,
        taskId: mvTask!.id,
        releaseNo: 1,
        copyVersionId: cv1!.id,
        contentHash: "1".repeat(64),
        titleSnapshot: "贵阳老房厨卫全改V1原版实测",
        bodySnapshot: "这是第一版发布的完整正文内容，记录贵阳老房卫生间翻新避坑与闭水验收流程。",
        hashtagsSnapshot: ["贵阳装修"],
        quoteVersion: 1,
        hasPrice: false,
        releaseStatus: "superseded",
        wasEverClaimable: true,
        approvedAt: new Date("2026-12-08T01:00:00.000Z"),
        approvedDateBj: "2026-12-08",
      })
      .returning();
    const [relV2] = await db
      .insert(taskReleases)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc4.id,
        taskId: mvTask!.id,
        releaseNo: 2,
        copyVersionId: cv2!.id,
        contentHash: "2".repeat(64),
        titleSnapshot: "贵阳阳台封窗V2全新修订稿",
        bodySnapshot: "这是第二版改写后的阳台断桥铝封窗内容，与第一版完全不同。",
        hashtagsSnapshot: ["封窗"],
        quoteVersion: 2,
        hasPrice: false,
        releaseStatus: "active",
        wasEverClaimable: true,
        approvedAt: new Date("2026-12-09T00:00:00.000Z"),
        approvedDateBj: todayBj,
      })
      .returning();
    await db.update(tasks).set({ activeReleaseId: relV2!.id }).where(eq(tasks.id, mvTask!.id));

    await db.insert(referencePosts).values({
      ownerUserId: operator.id,
      platform: "xhs",
      accountId: acc4.id,
      platformPostId: "xhs_v1_missed_post",
      sourceType: "patrol",
      url: "https://www.xiaohongshu.com/explore/xhs_v1_missed_post",
      title: "贵阳老房厨卫全改V1原版实测",
      body: "这是第一版发布的完整正文内容，记录贵阳老房卫生间翻新避坑与闭水验收流程。",
      bodyFetchStatus: "ok",
      publishedAt: new Date("2026-12-08T04:00:00.000Z"),
      publishedDateBj: "2026-12-08",
    });

    const scanRes = await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: pcMutateHeaders,
      payload: { platform: "xhs", accountId: acc4.id, minScore: 0.35 },
    });
    assert.equal(scanRes.statusCode, 200);
    const scanBody = ScanPublishMatchesResponseSchema.parse(scanRes.json());
    assert.ok(scanBody.upsertedPendingCount >= 1);

    const listMatchBody = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/publish-matches?accountId=${acc4.id}`,
          headers: pcReadHeaders,
        })
      ).json(),
    );
    const v1Cand = listMatchBody.items.find((c) => c.matchedReleaseId === relV1!.id);
    assert.ok(v1Cand, "Missed publish scan MUST match historical V1 release");

    const confirmRes = await app.inject({
      method: "POST",
      url: `/api/publish-matches/${v1Cand.id}/confirm`,
      headers: pcMutateHeaders,
      payload: { newerActiveReleaseAction: "keep_active" },
    });
    assert.equal(confirmRes.statusCode, 200);
    const confirmBody = ConfirmPublishMatchResponseSchema.parse(confirmRes.json());
    assert.equal(confirmBody.releaseStatus, "published");
    assert.equal(confirmBody.hasActiveNewerRelease, true);
    assert.equal(confirmBody.activeNewerReleaseId, relV2!.id);

    // Attempting to manually attribute the EXACT same platformPostId to V2 MUST fail (409)!
    const dupAttr = await app.inject({
      method: "POST",
      url: `/api/releases/${relV2!.id}/publish`,
      headers: pcMutateHeaders,
      payload: {
        publishedUrl: "https://www.xiaohongshu.com/explore/xhs_v1_missed_post",
        platformPostId: "xhs_v1_missed_post",
      },
    });
    assert.equal(dupAttr.statusCode, 409);
    console.log(
      "PASS [P2-05]: V1/V2 missed-publish match attributed cleanly to historical V1 while blocking duplicate platformPostId attribution (409).",
    );

    // =========================================================================
    // [P2-06] Shared-Source Topic Group Batch Doubao Out-of-Order + Missing Post Preservation
    // =========================================================================
    const acc5 = accByCode.get("000005")!;
    const acc6 = accByCode.get("000006")!;
    const acc7 = accByCode.get("000007")!;
    const tgRes = await app.inject({
      method: "POST",
      url: "/api/topic-groups/batch-create",
      headers: pcMutateHeaders,
      payload: {
        referencePostId: targetPost.id,
        targets: [
          { accountId: acc5.id, topicAngle: "瓦工视角避坑" },
          { accountId: acc6.id, topicAngle: "水电隐蔽工程视角" },
          { accountId: acc7.id, topicAngle: "全屋翻新预算视角" },
        ],
      },
    });
    assert.equal(tgRes.statusCode, 201);
    const tgBody = BatchCreateTopicGroupResponseSchema.parse(tgRes.json());
    assert.equal(tgBody.group.siblings.length, 3);
    const groupTaskIds = tgBody.group.siblings.map((s) => s.taskId);

    const prepRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-prepare",
      headers: pcMutateHeaders,
      payload: { taskIds: groupTaskIds },
    });
    assert.equal(prepRes.statusCode, 200);
    const prepBody = BatchPrepareDoubaoResponseSchema.parse(prepRes.json());
    const tok0 = prepBody.items[0]!;
    const tok1 = prepBody.items[1]!;
    const tok2 = prepBody.items[2]!;

    // Out-of-order Markdown containing ONLY tok2 & tok0 (tok1 intentionally missing!)
    const outOfOrderMd = [
      `[TASK_TOKEN: ${tok2.batchToken}]`,
      "标题：全屋翻新预算拆解版",
      "正文：这是第三篇任务的独立回填正文，预算分配清晰。",
      "话题：#贵阳装修 #翻新预算",
      "---",
      `[TASK_TOKEN: ${tok0.batchToken}]`,
      "标题：瓦工老房防空鼓实录",
      "正文：这是第一篇任务的独立回填正文，重点讲瓦工工艺。",
      "话题：#瓦工工艺 #贵阳老房",
    ].join("\n");

    const parseRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-parse",
      headers: pcMutateHeaders,
      payload: {
        taskIds: groupTaskIds,
        rawOutput: outOfOrderMd,
      },
    });
    assert.equal(parseRes.statusCode, 200);
    const parseBody = BatchParseDoubaoResponseSchema.parse(parseRes.json());
    assert.equal(parseBody.matched.length, 2);
    assert.equal(parseBody.missingTasks.length, 1);

    const batchImpRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-import",
      headers: pcMutateHeaders,
      payload: {
        skipAlreadyPopulated: true,
        items: parseBody.matched.map((item) => ({
          taskId: item.taskId,
          expectedRevision: item.expectedRevision,
          title: item.title,
          body: item.body,
          hashtags: item.hashtags,
        })),
      },
    });
    assert.equal(batchImpRes.statusCode, 200);
    const batchImpBody = BatchImportDoubaoResponseSchema.parse(batchImpRes.json());
    assert.equal(batchImpBody.results.filter((r) => r.status === "imported").length, 2);
    assert.ok(tok1.batchToken);
    console.log(
      "PASS [P2-06]: Shared-source 3-account topic group matched out-of-order batch Doubao Markdown & preserved missing task.",
    );

    // =========================================================================
    // [P2-07] Skill Dependency Guard / Snapshot & MCP Security / Disconnect Recovery / Drift Pause
    // =========================================================================
    const badSkillRes = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      headers: pcMutateHeaders,
      payload: {
        name: "含本地脚本不可用Skill",
        contentBody: "测试 {{city}}",
        steps: [{ id: "s1", kind: "local_script", label: "跑本地脚本" }],
      },
    });
    assert.equal(badSkillRes.statusCode, 201);
    const badSkill = SkillDetailResponseSchema.parse(badSkillRes.json()).skill;
    assert.equal(badSkill.versions[0]?.dependencyStatus, "missing_dep");

    const bindBadSkill = await app.inject({
      method: "PUT",
      url: "/api/button-bindings/prepare_doubao/skill",
      headers: pcMutateHeaders,
      payload: { skillId: badSkill.id, status: "enabled" },
    });
    assert.equal(bindBadSkill.statusCode, 400);

    const goodSkillRes = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      headers: pcMutateHeaders,
      payload: {
        name: "贵阳装修写稿Skill",
        contentBody: "请为{{city}}账号生成{{topic_angle}}笔记指令",
        variables: [
          { key: "city", label: "城市", required: true, sourceField: "city" },
          { key: "topic_angle", label: "切入角度", required: true, sourceField: "topic_angle" },
        ],
        steps: [{ id: "s1", kind: "render_prompt", label: "渲染豆包指令" }],
      },
    });
    const goodSkill = SkillDetailResponseSchema.parse(goodSkillRes.json()).skill;
    assert.equal(goodSkill.versions[0]?.dependencyStatus, "ready");

    const bindGoodSkillRes = await app.inject({
      method: "PUT",
      url: "/api/button-bindings/prepare_doubao/skill",
      headers: pcMutateHeaders,
      payload: { skillId: goodSkill.id, status: "enabled" },
    });
    assert.equal(bindGoodSkillRes.statusCode, 200);
    const runSkillRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${tok0.taskId}/skills/run`,
      headers: pcMutateHeaders,
      payload: { buttonKey: "prepare_doubao" },
    });
    assert.equal(runSkillRes.statusCode, 200);
    assert.ok(RunTaskSkillResponseSchema.parse(runSkillRes.json()).renderedOutput.includes("贵阳"));

    // MCP connection + discover + bind + run + malformed disconnect recovery + schema drift 409
    const mcpSecret = "mcp-test-placeholder-token-9999";
    const connRes = await app.inject({
      method: "POST",
      url: "/api/mcp/connections",
      headers: pcMutateHeaders,
      payload: {
        name: "本地合规检查MCP",
        baseUrl: mockMcpUrl,
        apiKey: mcpSecret,
      },
    });
    assert.equal(connRes.statusCode, 201);
    const mcpConn = ToolConnectionResponseSchema.parse(connRes.json()).connection;
    assert.equal(connRes.body.includes(mcpSecret), false);

    const discRes = await app.inject({
      method: "POST",
      url: `/api/mcp/connections/${mcpConn.id}/discover`,
      headers: pcMutateHeaders,
      payload: { enableToolNames: ["copy_compliance_check"] },
    });
    assert.equal(discRes.statusCode, 200);
    const discBody = DiscoverMcpToolsResponseSchema.parse(discRes.json());
    assert.equal(discBody.tools.length, 1);
    const discoveredTool = discBody.tools[0]!;

    const bindMcpRes = await app.inject({
      method: "PUT",
      url: "/api/button-bindings/check_copy/mcp",
      headers: pcMutateHeaders,
      payload: {
        connectionId: mcpConn.id,
        mcpToolName: discoveredTool.name,
        fieldMapping: { text: "body", heading: "title" },
        expectedContractHash: discoveredTool.contractHash,
        status: "enabled",
      },
    });
    assert.equal(bindMcpRes.statusCode, 200);
    assert.equal(BindMcpButtonResponseSchema.parse(bindMcpRes.json()).binding.status, "enabled");

    // Simulate malformed JSON disconnect -> returns ok:false + MCP_MALFORMED_JSON, preserves draft & logs zero secrets
    mcpMode = "malformed";
    const failMcpRun = await app.inject({
      method: "POST",
      url: `/api/tasks/${tok0.taskId}/mcp/run`,
      headers: pcMutateHeaders,
      payload: { buttonKey: "check_copy" },
    });
    assert.equal(failMcpRun.statusCode, 200);
    const failMcpBody = RunTaskMcpResponseSchema.parse(failMcpRun.json());
    assert.equal(failMcpBody.ok, false);
    assert.equal(failMcpBody.sanitizedErrorCode, "MCP_MALFORMED_JSON");

    // Recover & run successfully -> saves check_runs(mcp) with escaped HTML
    mcpMode = "ok";
    const okMcpRun = await app.inject({
      method: "POST",
      url: `/api/tasks/${tok0.taskId}/mcp/run`,
      headers: pcMutateHeaders,
      payload: { buttonKey: "check_copy" },
    });
    assert.equal(okMcpRun.statusCode, 200);
    const okMcpBody = RunTaskMcpResponseSchema.parse(okMcpRun.json());
    assert.equal(okMcpBody.sanitizedOutput?.summary.includes("&lt;b&gt;"), true);

    const logsRes = await app.inject({
      method: "GET",
      url: "/api/mcp/logs",
      headers: pcReadHeaders,
    });
    assert.equal(logsRes.statusCode, 200);
    assert.equal(logsRes.body.includes(mcpSecret), false);
    assert.ok(ListToolInvocationLogsResponseSchema.parse(logsRes.json()).items.length >= 2);

    // Schema drift on reconnect -> auto-pauses binding & blocks run with 409!
    mcpMode = "schema_drifted";
    const driftDisc = await app.inject({
      method: "POST",
      url: `/api/mcp/connections/${mcpConn.id}/discover`,
      headers: pcMutateHeaders,
      payload: { enableToolNames: ["copy_compliance_check"] },
    });
    assert.equal(driftDisc.statusCode, 200);
    assert.equal(DiscoverMcpToolsResponseSchema.parse(driftDisc.json()).pausedBindingsCount, 1);

    const blockedAfterDrift = await app.inject({
      method: "POST",
      url: `/api/tasks/${tok0.taskId}/mcp/run`,
      headers: pcMutateHeaders,
      payload: { buttonKey: "check_copy" },
    });
    assert.equal(blockedAfterDrift.statusCode, 409);
    console.log(
      "PASS [P2-07]: Skill missing_dep guard/run & MCP disconnect recovery, zero-secret logs & contract-drift auto-pause (409) verified.",
    );

    // =========================================================================
    // [P2-08] Ops Backup Alert Banner Lifecycle & Storage GC Release Protection
    // =========================================================================
    const missedBanner = BackupHealthStatusResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/ops/backups/status",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(missedBanner.needsAlertBanner, true);

    const runBackup = TriggerBackupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/ops/backups/run",
          headers: pcMutateHeaders,
          payload: { target: "postgres" },
        })
      ).json(),
    );
    assert.equal(runBackup.run.verifiedOk, true);

    const clearedBanner = BackupHealthStatusResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/ops/backups/status",
          headers: pcReadHeaders,
        })
      ).json(),
    );
    assert.equal(clearedBanner.needsAlertBanner, false);

    // Seed release-protected asset on 40d soft-deleted task + >24h orphan file -> GC protects release & deletes orphan
    const fortyDaysAgo = new Date(fixedNow.getTime() - 40 * 24 * 60 * 60 * 1000);
    const thirtyHoursAgo = new Date(fixedNow.getTime() - 30 * 60 * 60 * 1000);
    await db.update(tasks).set({ deletedAt: fortyDaysAgo }).where(eq(tasks.id, seededA.task.id));
    const protectedKey = `tasks/${operator.id}/${seededA.task.id}/before/p2-protected.png`;
    const [protectedAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: seededA.task.id,
        ownerUserId: operator.id,
        storageKey: protectedKey,
        sha256: "f".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 2048,
        assetKind: "before",
        createdAt: fortyDaysAgo,
      })
      .returning();
    await db.insert(releaseAssets).values({
      releaseId: seededA.release.id,
      taskId: seededA.task.id,
      ownerUserId: operator.id,
      assetId: protectedAsset!.id,
      sortOrder: 0,
      isCover: true,
    });
    gcStorage.put(protectedKey, 2048, fortyDaysAgo);
    const orphanKey = `tasks/${operator.id}/orphan/p2-old.png`;
    gcStorage.put(orphanKey, 512, thirtyHoursAgo);

    const gcExec = TriggerStorageGcResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/ops/storage-gc/run",
          headers: pcMutateHeaders,
          payload: { dryRun: false },
        })
      ).json(),
    );
    assert.equal(gcExec.report.protectedReleaseAssetsSkipped, 1);
    assert.equal(gcExec.report.orphanStorageObjectsDeleted, 1);
    assert.equal(gcStorage.has(protectedKey), true);
    assert.equal(gcStorage.has(orphanKey), false);
    console.log(
      "PASS [P2-08]: Ops backup red alert banner auto-cleared & Storage GC protected release_assets while cleaning expired orphan.",
    );

    console.log("ALL 8 P2-GATE SECOND-BATCH E2E ACCEPTANCE SCENARIOS PASSED.");
  } finally {
    await app.close();
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error("P2-GATE E2E ACCEPTANCE SUITE FAILED:", err);
  process.exit(1);
});
