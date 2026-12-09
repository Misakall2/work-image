import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  accounts,
  createDb,
  createDbPool,
  dailySchedules,
  phoneGroups,
  publishMatchCandidates,
  publishRecords,
  referencePosts,
  resetDatabaseSchema,
  runMigrations,
  taskCopyVersions,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import {
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ConfirmPublishMatchResponseSchema,
  CreateDeviceBindTokenResponseSchema,
  DismissPublishMatchResponseSchema,
  ListPublishMatchesResponseSchema,
  PhoneGroupResponseSchema,
  ScanPublishMatchesResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";

function sha256(val: string): string {
  return createHash("sha256").update(val, "utf8").digest("hex");
}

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

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for publish matches API integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  // Pin clock to Beijing 2026-12-08 10:00 (+08:00) => 2026-12-08T02:00:00.000Z
  const fixedNow = new Date("2026-12-08T02:00:00.000Z");

  const app = buildApp({
    logLevel: "silent",
    db,
    now: () => fixedNow,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey: resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
      allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
  });

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    const [ownerA] = await db
      .insert(users)
      .values([
        { username: "match_api_a", passwordHash: pwHash },
        { username: "match_api_b", passwordHash: pwHash },
      ])
      .returning();
    assert.ok(ownerA);

    const loginDesktop = async (username: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const parsed = AuthSessionResponseSchema.parse(res.json());
      return {
        cookie,
        deviceId: parsed.device.id,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": parsed.csrfToken,
        },
        readHeaders: { cookie: `wi_session=${cookie}` },
      };
    };

    const sessA = await loginDesktop("match_api_a");
    const sessB = await loginDesktop("match_api_b");

    // Create 2 phone groups & bind Mobile 1 to Group 1
    const group1 = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/phone-groups",
          headers: sessA.headers,
          payload: { name: "手机1组" },
        })
      ).json(),
    ).phoneGroup;
    const [group2] = await db
      .insert(phoneGroups)
      .values({ ownerUserId: ownerA.id, name: "手机2组" })
      .returning();
    assert.ok(group2);

    const bindToken = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${group1.id}/bind-tokens`,
          headers: sessA.headers,
        })
      ).json(),
    ).bindCode;

    const bindRes = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      headers: { origin: "http://localhost:3000" },
      payload: {
        username: "match_api_a",
        password: "OperatorPass!2026",
        bindCode: bindToken,
        deviceName: "iPhone-Group1",
      },
    });
    assert.equal(bindRes.statusCode, 200);
    const mobile1Cookie = extractCookieValue(bindRes.headers["set-cookie"], "wi_session");
    const mobile1Csrf = AuthSessionResponseSchema.parse(bindRes.json()).csrfToken;
    const mobile1 = {
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobile1Cookie}`,
        "x-csrf-token": mobile1Csrf,
      },
      readHeaders: { cookie: `wi_session=${mobile1Cookie}` },
    };

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/publish-matches" });
    assert.equal(unauth.statusCode, 401);

    const noCsrfScan = await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { platform: "xhs" },
    });
    assert.equal(noCsrfScan.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfScan.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/publish-matches* enforces 401 & 403 CSRF.");

    // Seed Account A (Group 1) & Account B (Group 2)
    const [accA, accB] = await db
      .insert(accounts)
      .values([
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          platformAccountCode: "005101",
          nickname: "贵阳工长A（1组）",
          phoneGroupId: group1.id,
          profileUrl: "https://www.xiaohongshu.com/user/profile/005101",
          profileBindStatus: "bound",
        },
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          platformAccountCode: "005102",
          nickname: "贵阳工长B（2组）",
          phoneGroupId: group2.id,
          profileUrl: "https://www.xiaohongshu.com/user/profile/005102",
          profileBindStatus: "bound",
        },
      ])
      .returning();
    assert.ok(accA && accB);

    // Helper to create task + releases
    const seedTaskWithReleases = async (params: {
      accountId: string;
      releases: Array<{
        releaseNo: number;
        title: string;
        body: string;
        status: "active" | "suspended" | "superseded";
        approvedAt: Date;
        approvedDateBj: string;
      }>;
    }) => {
      const [task] = await db
        .insert(tasks)
        .values({
          ownerUserId: ownerA.id,
          platform: "xhs",
          accountId: params.accountId,
          workStatus: "ready_to_publish",
          imageMode: "before_after",
          quoteVersion: params.releases.length,
          hasPrice: true,
        })
        .returning();
      assert.ok(task);

      const createdReleases = [];
      let activeRelId: string | null = null;
      for (const r of params.releases) {
        const [cv] = await db
          .insert(taskCopyVersions)
          .values({
            ownerUserId: ownerA.id,
            taskId: task.id,
            versionNo: r.releaseNo,
            versionKind: "released",
            isCurrent: r.status === "active",
            title: r.title,
            body: r.body,
            hashtags: ["贵阳装修"],
            contentHash: sha256(`${task.id}-${r.releaseNo}-${r.title}`),
          })
          .returning();
        const [rel] = await db
          .insert(taskReleases)
          .values({
            ownerUserId: ownerA.id,
            platform: "xhs",
            accountId: params.accountId,
            taskId: task.id,
            releaseNo: r.releaseNo,
            copyVersionId: cv!.id,
            contentHash: cv!.contentHash,
            titleSnapshot: r.title,
            bodySnapshot: r.body,
            hashtagsSnapshot: ["贵阳装修"],
            quoteVersion: r.releaseNo,
            hasPrice: true,
            releaseStatus: r.status,
            wasEverClaimable: true,
            approvedAt: r.approvedAt,
            approvedDateBj: r.approvedDateBj,
          })
          .returning();
        createdReleases.push(rel!);
        if (r.status === "active") activeRelId = rel!.id;
      }
      await db.update(tasks).set({ activeReleaseId: activeRelId }).where(eq(tasks.id, task.id));
      return { task, releases: createdReleases };
    };

    // 2 & 3. PRD §7.1: Account A has V1 (superseded, 2026-12-07 10:00, 880元) & V2 (active, 2026-12-07 14:00, 980元);
    //        Account B (Group 2) has same V1 topic but NEVER published it.
    //        Patrol finds post on Account A published 2026-12-07 11:30 (between V1 and V2)!
    const taskV1V2 = await seedTaskWithReleases({
      accountId: accA.id,
      releases: [
        {
          releaseNo: 1,
          title: "贵阳90平毛坯全包880一平真实清单",
          body: "贵阳观山湖90平毛坯房全包880元一平明细，水电走顶卫生间陶粒回填全部按合同验收。",
          status: "superseded",
          approvedAt: new Date("2026-12-07T02:00:00.000Z"),
          approvedDateBj: "2026-12-07",
        },
        {
          releaseNo: 2,
          title: "贵阳90平毛坯全包980一平升级清单",
          body: "贵阳观山湖90平毛坯房全包980元一平升级明细，升级一线品牌管材和瓷砖胶。",
          status: "active",
          approvedAt: new Date("2026-12-07T06:00:00.000Z"),
          approvedDateBj: "2026-12-07",
        },
      ],
    });
    const relV1 = taskV1V2.releases[0]!;
    const relV2 = taskV1V2.releases[1]!;

    const taskB = await seedTaskWithReleases({
      accountId: accB.id,
      releases: [
        {
          releaseNo: 1,
          title: "贵阳90平毛坯全包880一平真实清单",
          body: "贵阳观山湖90平毛坯房全包880元一平明细，水电走顶卫生间陶粒回填全部按合同验收。",
          status: "active",
          approvedAt: new Date("2026-12-07T02:00:00.000Z"),
          approvedDateBj: "2026-12-07",
        },
      ],
    });

    // Also create a TODAY (2026-12-08) planned schedule on Account A for taskV1V2 (carry-over)
    // Confirming yesterday's (2026-12-07) missed publish MUST NOT mark today's 2026-12-08 schedule published!
    const [todaySched] = await db
      .insert(dailySchedules)
      .values({
        ownerUserId: ownerA.id,
        accountId: accA.id,
        platform: "xhs",
        scheduleDate: "2026-12-08",
        taskId: taskV1V2.task.id,
        sourceType: "carry_over",
        status: "planned",
        version: 1,
        updatedByDeviceId: sessA.deviceId,
      })
      .returning();
    assert.ok(todaySched);

    const [postA_V1] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        accountId: accA.id,
        platformPostId: "6753f0010000000011223344",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/6753f0010000000011223344",
        title: "贵阳90平毛坯全包880一平真实清单 #贵阳装修",
        body: "贵阳观山湖90平毛坯房全包880元一平明细，水电走顶卫生间陶粒回填全部按合同验收。",
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-12-07T03:30:00.000Z"), // 2026-12-07 11:30 BJ
        publishedDateBj: "2026-12-07",
      })
      .returning();
    assert.ok(postA_V1);

    const scan1 = ScanPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/publish-matches/scan",
          headers: sessA.headers,
          payload: { platform: "xhs" },
        })
      ).json(),
    );
    assert.equal(scan1.upsertedPendingCount, 1);

    const list1 = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/publish-matches?status=pending",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(list1.items.length, 1);
    const candV1 = list1.items[0]!;
    assert.equal(candV1.accountId, accA.id);
    assert.equal(candV1.matchedReleaseId, relV1.id);
    assert.equal(candV1.matchedReleaseNo, 1);
    assert.equal(candV1.hasNewerActiveRelease, true);
    assert.equal(candV1.activeNewerReleaseId, relV2.id);

    // Before clicking "确认是这篇", taskA & taskB remain ready_to_publish
    const [taskABefore] = await db.select().from(tasks).where(eq(tasks.id, taskV1V2.task.id));
    const [taskBBefore] = await db.select().from(tasks).where(eq(tasks.id, taskB.task.id));
    assert.equal(taskABefore?.workStatus, "ready_to_publish");
    assert.equal(taskBBefore?.workStatus, "ready_to_publish");
    console.log(
      "PASS [2/7]: Missed-publish scan isolated Account A (found V1 only, ignored V2) & left Account B untouched.",
    );

    // Confirm V1 match while keeping newer active V2 ready_to_publish!
    const confirmV1 = ConfirmPublishMatchResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/publish-matches/${candV1.id}/confirm`,
          headers: sessA.headers,
          payload: { newerActiveReleaseAction: "keep_active" },
        })
      ).json(),
    );
    assert.equal(confirmV1.status, "confirmed");
    assert.equal(confirmV1.record.releaseId, relV1.id);
    assert.equal(confirmV1.record.releaseNo, 1);
    assert.equal(confirmV1.record.confirmMethod, "patrol_match");
    assert.equal(confirmV1.record.platformPostId, postA_V1.platformPostId);
    assert.equal(confirmV1.record.effectivePublishDateBj, "2026-12-07");
    assert.equal(confirmV1.hasActiveNewerRelease, true);
    assert.equal(confirmV1.activeNewerReleaseId, relV2.id);
    assert.equal(confirmV1.workStatus, "ready_to_publish");
    console.log(
      "PASS [3/7]: Confirming V1 match attributed strictly to V1 (patrol_match) while preserving newer active V2.",
    );

    // 4. Verify yesterday's (2026-12-07) missed publish did NOT flip today's (2026-12-08) schedule to published!
    const [schedAfterV1] = await db
      .select()
      .from(dailySchedules)
      .where(eq(dailySchedules.id, todaySched.id));
    assert.equal(schedAfterV1?.status, "planned");
    console.log(
      "PASS [4/7]: Yesterday's missed publish confirmation (2026-12-07) preserved today's (2026-12-08) planned schedule count.",
    );

    // 5. Same-account competing tasks (Task C1 & Task C2 both similar to Post X on Account B / Group 2)
    //    Also test mobile phone-group isolation: Mobile 1 (Group 1) MUST NOT see or confirm Group 2 candidates!
    const taskC1 = await seedTaskWithReleases({
      accountId: accB.id,
      releases: [
        {
          releaseNo: 1,
          title: "卫生间沉箱陶粒回填四个验收重点",
          body: "卫生间沉箱做轻质陶粒回填，先刷两遍柔性防水再做架空找平，防止后期下沉积水发臭。",
          status: "active",
          approvedAt: new Date("2026-12-08T00:00:00.000Z"),
          approvedDateBj: "2026-12-08",
        },
      ],
    });
    const taskC2 = await seedTaskWithReleases({
      accountId: accB.id,
      releases: [
        {
          releaseNo: 1,
          title: "卫生间沉箱陶粒回填4个验收重点详解",
          body: "卫生间沉箱做轻质陶粒回填，先刷两遍柔性防水再做架空找平，防止后期下沉积水发臭。",
          status: "active",
          approvedAt: new Date("2026-12-08T00:10:00.000Z"),
          approvedDateBj: "2026-12-08",
        },
      ],
    });

    const [postCompeting] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        accountId: accB.id,
        platformPostId: "6753f0020000000055667788",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/6753f0020000000055667788",
        title: "卫生间沉箱陶粒回填四个验收重点",
        body: "卫生间沉箱做轻质陶粒回填，先刷两遍柔性防水再做架空找平，防止后期下沉积水发臭。",
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-12-08T01:00:00.000Z"),
        publishedDateBj: "2026-12-08",
      })
      .returning();
    assert.ok(postCompeting);

    await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: sessA.headers,
      payload: { platform: "xhs", accountId: accB.id },
    });

    // Desktop sees BOTH competing candidates with competingCandidateCount === 2
    const listCompeting = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/publish-matches?status=pending&matchedPostId=${postCompeting.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(listCompeting.items.length, 2);
    assert.equal(listCompeting.items[0]?.competingCandidateCount, 2);
    assert.equal(listCompeting.items[1]?.competingCandidateCount, 2);

    // Mobile 1 (Group 1) sees ZERO candidates from Group 2 and gets 403 when attempting to confirm!
    const mobileList = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/publish-matches?status=pending",
          headers: mobile1.readHeaders,
        })
      ).json(),
    );
    assert.equal(mobileList.enforcedPhoneGroupId, group1.id);
    assert.equal(mobileList.items.length, 0);

    const mobileForbidden = await app.inject({
      method: "POST",
      url: `/api/publish-matches/${listCompeting.items[0]!.id}/confirm`,
      headers: mobile1.headers,
      payload: {},
    });
    assert.equal(mobileForbidden.statusCode, 403);

    // Desktop confirms C1 -> C2's competing candidate is immediately auto-dismissed!
    const candC1 = listCompeting.items.find((c) => c.taskId === taskC1.task.id)!;
    const candC2 = listCompeting.items.find((c) => c.taskId === taskC2.task.id)!;

    const confirmC1 = ConfirmPublishMatchResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/publish-matches/${candC1.id}/confirm`,
          headers: sessA.headers,
          payload: {},
        })
      ).json(),
    );
    assert.equal(confirmC1.workStatus, "completed");
    assert.equal(confirmC1.dismissedCompetingCount, 1);

    // Confirming the now-dismissed competing candidate C2 MUST fail with 409; Task C2 stays ready_to_publish!
    const confirmC2Res = await app.inject({
      method: "POST",
      url: `/api/publish-matches/${candC2.id}/confirm`,
      headers: sessA.headers,
      payload: {},
    });
    assert.equal(confirmC2Res.statusCode, 409);
    const [taskC2After] = await db.select().from(tasks).where(eq(tasks.id, taskC2.task.id));
    assert.equal(taskC2After?.workStatus, "ready_to_publish");
    console.log(
      "PASS [5/7]: Competing same-account candidates (count=2), mobile group isolation (403), and single-post auto-dismiss verified.",
    );

    // 6. Dismiss ("不是这篇") keeps task ready_to_publish & survives re-scan
    const [postUnrelated] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        accountId: accB.id,
        platformPostId: "6753f0030000000099887766",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/6753f0030000000099887766",
        title: "卫生间沉箱陶粒回填4个验收重点详解（工地二号）",
        body: "卫生间沉箱做轻质陶粒回填，先刷两遍柔性防水再做架空找平，防止后期下沉积水发臭。",
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-12-08T01:30:00.000Z"),
        publishedDateBj: "2026-12-08",
      })
      .returning();
    assert.ok(postUnrelated);

    await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: sessA.headers,
      payload: { platform: "xhs", accountId: accB.id },
    });

    const pendingBeforeDismiss = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/publish-matches?status=pending&taskId=${taskC2.task.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(pendingBeforeDismiss.items.length, 1);
    const toDismiss = pendingBeforeDismiss.items[0]!;

    const dismissed = DismissPublishMatchResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/publish-matches/${toDismiss.id}/dismiss`,
          headers: sessA.headers,
        })
      ).json(),
    );
    assert.equal(dismissed.status, "dismissed");

    // Re-scan MUST NOT resurrect dismissed candidate!
    await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: sessA.headers,
      payload: { platform: "xhs", accountId: accB.id },
    });
    const pendingAfterRescan = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/publish-matches?status=pending&taskId=${taskC2.task.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(pendingAfterRescan.items.length, 0);
    const allPubsForC2 = await db
      .select()
      .from(publishRecords)
      .where(eq(publishRecords.taskId, taskC2.task.id));
    assert.equal(allPubsForC2.length, 0);
    console.log("PASS [6/7]: Dismiss ('不是这篇') preserved ready_to_publish and survived re-scan.");

    // 7. Cross-user isolation (404 & empty list)
    const listB = ListPublishMatchesResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/publish-matches?status=confirmed",
          headers: sessB.readHeaders,
        })
      ).json(),
    );
    assert.equal(listB.items.length, 0);

    const crossConfirm = await app.inject({
      method: "POST",
      url: `/api/publish-matches/${toDismiss.id}/confirm`,
      headers: sessB.headers,
      payload: {},
    });
    assert.equal(crossConfirm.statusCode, 404);

    const crossDismiss = await app.inject({
      method: "POST",
      url: `/api/publish-matches/${toDismiss.id}/dismiss`,
      headers: sessB.headers,
    });
    assert.equal(crossDismiss.statusCode, 404);

    const crossScan = await app.inject({
      method: "POST",
      url: "/api/publish-matches/scan",
      headers: sessB.headers,
      payload: { platform: "xhs", accountId: accA.id },
    });
    assert.equal(crossScan.statusCode, 404);

    // Sanity check total publish_match_candidates rows persisted
    const totalCandidates = await db.select().from(publishMatchCandidates);
    assert.ok(totalCandidates.length >= 4);
    console.log("PASS [7/7]: Cross-user isolation enforced (404) on scan, list, confirm & dismiss.");
    console.log("ALL 7 PG 16 MULTI-VERSION PUBLISH MATCH API CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 publish matches API integration test failed:", error);
  process.exitCode = 1;
});
