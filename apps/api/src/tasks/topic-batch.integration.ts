import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  BatchCreateTopicGroupResponseSchema,
  BatchImportDoubaoResponseSchema,
  BatchParseDoubaoResponseSchema,
  BatchPrepareDoubaoResponseSchema,
  ReferencePostDetailResponseSchema,
  TaskDetailResponseSchema,
  TaskReleaseActionResponseSchema,
  TopicGroupDetailResponseSchema,
  TopicGroupListResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";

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
    throw new Error("DATABASE_URL is required for topic batch integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const app = buildApp({
    logLevel: "silent",
    db,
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
    await db.insert(users).values([
      { username: "batch_op_a", passwordHash: pwHash },
      { username: "batch_op_b", passwordHash: pwHash },
    ]);

    const login = async (username: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const csrf = AuthSessionResponseSchema.parse(res.json()).csrfToken;
      return {
        cookie,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": csrf,
        },
        readHeaders: { cookie: `wi_session=${cookie}` },
      };
    };

    const sessA = await login("batch_op_a");
    const sessB = await login("batch_op_b");

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/topic-groups" });
    assert.equal(unauth.statusCode, 401);

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/topic-groups/batch-create",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: {
        referencePostId: "00000000-0000-4000-8000-000000000001",
        targets: [{ accountId: "00000000-0000-4000-8000-000000000002" }],
      },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/topic-groups* enforces 401 & 403 CSRF.");

    // Seed 3 accounts: 2 same-trade 瓦工 + 1 cross-trade 水电工长, and 1 reference post
    const createAccount = async (payload: Record<string, unknown>) =>
      AccountResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/accounts",
            headers: sessA.headers,
            payload,
          })
        ).json(),
      ).account;

    const accTiler1 = await createAccount({
      platform: "xhs",
      platformAccountCode: "003101",
      nickname: "贵阳瓦工老周",
      city: "贵阳",
      tradeRole: "瓦工",
    });
    const accTiler2 = await createAccount({
      platform: "xhs",
      platformAccountCode: "003102",
      nickname: "贵阳瓦工小陈",
      city: "贵阳",
      tradeRole: "瓦工",
    });
    const accPlumber = await createAccount({
      platform: "xhs",
      platformAccountCode: "003103",
      nickname: "成都水电王工长",
      city: "成都",
      tradeRole: "水电工长",
    });

    const refPost = ReferencePostDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/reference-posts",
          headers: sessA.headers,
          payload: {
            accountId: accTiler1.id,
            platformPostId: "ref_bath_001",
            title: "卫生间沉箱回填与水电预埋实拍",
            body: "卫生间沉箱改造先做水电走顶和二次排水，再涂两遍柔性防水并做陶粒回填找平。",
          },
        })
      ).json(),
    ).post;

    // 2. Batch create 3 isolated tasks sharing one topicGroupId + verify same-trade angle warning
    const batchRes = await app.inject({
      method: "POST",
      url: "/api/topic-groups/batch-create",
      headers: sessA.headers,
      payload: {
        referencePostId: refPost.id,
        targets: [
          {
            accountId: accTiler1.id,
            tradeFocus: "瓦工",
            openingHook: "卫生间沉箱别再直接倒建渣了",
            mainSellingPoint: "轻质陶粒回填不压坏水管",
            selectedComments: ["业主：陶粒回填多少钱一平？"],
          },
          {
            accountId: accTiler2.id,
            tradeFocus: "瓦工",
            // Intentionally very similar to accTiler1 -> should trigger same_trade_similar_angle warning!
            openingHook: "卫生间沉箱千万别再直接倒建渣了",
            mainSellingPoint: "轻质陶粒回填不会压坏水管",
            selectedComments: ["业主：陶粒回填多少钱一平？"],
          },
          {
            accountId: accPlumber.id,
            tradeFocus: "水电工长",
            openingHook: "贴砖前没留二次排水，防水白刷",
            mainSellingPoint: "水电定位与二次排水坡度验收",
          },
        ],
      },
    });
    assert.equal(batchRes.statusCode, 201);
    const createdGroup = BatchCreateTopicGroupResponseSchema.parse(batchRes.json()).group;
    assert.equal(createdGroup.siblings.length, 3);
    assert.ok(
      createdGroup.siblingWarnings.some((w) => w.kind === "same_trade_similar_angle"),
      "Expected same_trade_similar_angle warning for the two 瓦工 accounts",
    );

    const listGroups = TopicGroupListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/topic-groups",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(listGroups.items.length, 1);
    assert.equal(listGroups.items[0]?.totalTasks, 3);
    assert.equal(listGroups.items[0]?.statusCounts.pendingCopy, 3);
    console.log(
      "PASS [2/7]: Batch-created 3 isolated sibling tasks sharing topicGroupId & flagged same-trade similar angle.",
    );

    const [s1, s2, s3] = createdGroup.siblings;
    assert.ok(s1 && s2 && s3);

    // 3. Batch prepare Doubao instructions with unique batch_token per task
    const prepRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-prepare",
      headers: sessA.headers,
      payload: { taskIds: [s1.taskId, s2.taskId, s3.taskId] },
    });
    assert.equal(prepRes.statusCode, 200);
    const prepared = BatchPrepareDoubaoResponseSchema.parse(prepRes.json());
    assert.equal(prepared.items.length, 3);
    const token1 = prepared.items.find((i) => i.taskId === s1.taskId)!.batchToken;
    const token2 = prepared.items.find((i) => i.taskId === s2.taskId)!.batchToken;
    const token3 = prepared.items.find((i) => i.taskId === s3.taskId)!.batchToken;
    assert.equal(new Set([token1, token2, token3]).size, 3);
    assert.ok(prepared.combinedPrompt.includes(token1));
    assert.ok(prepared.combinedPrompt.includes(token3));
    console.log("PASS [3/7]: Batch-prepared Doubao prompt with 3 unique TASK_TOKENs.");

    // 4. Out-of-order + Markdown-wrapped tokens + 1 missing (s2) + 1 unmarked ambiguous block -> parse by token!
    const messyDoubaoOutput = [
      `### **[TASK_TOKEN: ${token3}]**`,
      "标题：成都水电验收：二次排水没留好后面准反味",
      "正文：成都老房改造卫生间，水电阶段一定要在最低点预留二次排水口，给管槽刷堵漏王后再交给瓦工回填。",
      "话题：#成都水电 #二次排水",
      "",
      "---",
      "标题：一段漏写标识的草稿输出",
      "正文：这段忘记带 TASK_TOKEN，应保留在人工配对区等待运营者指定任务。",
      "",
      `[TASK_TOKEN: ${token1}]`,
      "标题：贵阳老周现场：陶粒回填防沉降三步法",
      "正文：贵阳潮湿气候下卫生间千万别倒建筑垃圾，先做十字架空保护排污管，再铺陶粒挂钢丝网找平。",
      "话题：#贵阳瓦工 #陶粒回填",
    ].join("\n");

    const parseRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-parse",
      headers: sessA.headers,
      payload: {
        taskIds: [s1.taskId, s2.taskId, s3.taskId],
        rawOutput: messyDoubaoOutput,
      },
    });
    assert.equal(parseRes.statusCode, 200);
    const parsed = BatchParseDoubaoResponseSchema.parse(parseRes.json());
    assert.equal(parsed.matched.length, 2);
    // Out-of-order matching verified: block 0 matched s3, block 2 matched s1!
    assert.equal(parsed.matched[0]?.taskId, s3.taskId);
    assert.equal(parsed.matched[1]?.taskId, s1.taskId);
    // Missing task s2 preserved in missingTasks!
    assert.equal(parsed.missingTasks.length, 1);
    assert.equal(parsed.missingTasks[0]?.taskId, s2.taskId);
    assert.equal(parsed.missingTasks[0]?.alreadyPopulated, false);
    // Unmarked block preserved for manual pairing!
    assert.equal(parsed.ambiguousBlocks.length, 1);
    assert.equal(parsed.ambiguousBlocks[0]?.reason, "missing_token");
    console.log(
      "PASS [4/7]: Batch parse matched out-of-order Markdown tokens (s3, s1), kept missing s2 & unmarked ambiguous block.",
    );

    // 5. Duplicate taskId guard (400), partial batch commit (keeps missing s2 pending_copy),
    //    then gap-fill commit with skipAlreadyPopulated=true protects already-imported s1!
    const dupTargetRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-import",
      headers: sessA.headers,
      payload: {
        items: [
          {
            taskId: s1.taskId,
            expectedRevision: parsed.matched[1]!.expectedRevision,
            title: "A",
            body: "Body A",
            hashtags: [],
          },
          {
            taskId: s1.taskId,
            expectedRevision: parsed.matched[1]!.expectedRevision,
            title: "B",
            body: "Body B",
            hashtags: [],
          },
        ],
      },
    });
    assert.equal(dupTargetRes.statusCode, 400);

    const importRound1 = BatchImportDoubaoResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks/doubao/batch-import",
          headers: sessA.headers,
          payload: {
            items: parsed.matched.map((m) => ({
              taskId: m.taskId,
              expectedRevision: m.expectedRevision,
              title: m.title,
              body: m.body,
              hashtags: m.hashtags,
            })),
          },
        })
      ).json(),
    );
    assert.equal(importRound1.results.length, 2);
    assert.ok(importRound1.results.every((r) => r.status === "imported"));

    // Verify missing task s2 is STILL pending_copy with empty draft!
    const s2DetailMid = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${s2.taskId}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(s2DetailMid.workStatus, "pending_copy");
    assert.equal(s2DetailMid.draft.body, "");

    // Round 2 gap-fill: import missing s2 while also passing s1 with skipAlreadyPopulated=true -> s1 MUST NOT be overwritten!
    const importRound2 = BatchImportDoubaoResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks/doubao/batch-import",
          headers: sessA.headers,
          payload: {
            skipAlreadyPopulated: true,
            items: [
              {
                taskId: s1.taskId,
                expectedRevision: 2,
                title: "试图覆盖已成功回填的旧稿",
                body: "不应覆盖",
                hashtags: [],
              },
              {
                taskId: s2.taskId,
                expectedRevision: s2DetailMid.draft.revision,
                title: "贵阳小陈贴砖：回填层平整度怎么用靠尺查",
                body: "我是贵阳瓦工小陈，今天换个角度讲回填找平后的2米靠尺平整度抽检标准和坡度预留。",
                hashtags: ["贵阳贴砖", "靠尺验收"],
              },
            ],
          },
        })
      ).json(),
    );
    assert.equal(
      importRound2.results.find((r) => r.taskId === s1.taskId)?.status,
      "skipped_already_populated",
    );
    assert.equal(importRound2.results.find((r) => r.taskId === s2.taskId)?.status, "imported");

    const s1AfterGapFill = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${s1.taskId}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(s1AfterGapFill.draft.title, "贵阳老周现场：陶粒回填防沉降三步法");
    console.log(
      "PASS [5/7]: Partial commit kept missing s2 pending, gap-fill imported s2 & skipped already-populated s1 without overwrite.",
    );

    // 6. Single-sibling rejection isolation: submit all 3 to review, reject ONLY s2 -> s1 & s3 remain pending_review!
    for (const sid of [s1.taskId, s2.taskId, s3.taskId]) {
      const subRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${sid}/review/submit`,
        headers: sessA.headers,
        payload: {},
      });
      assert.equal(subRes.statusCode, 200);
    }

    const rejectS2 = TaskReleaseActionResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${s2.taskId}/review/reject`,
          headers: sessA.headers,
          payload: { reason: "同工种开头与主卖点仍较接近，请按瓦工靠尺实测角度单独重写" },
        })
      ).json(),
    );
    assert.equal(rejectS2.workStatus, "editing");

    const groupAfterReject = TopicGroupDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/topic-groups/${createdGroup.topicGroupId}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).group;
    const statusById = new Map(groupAfterReject.siblings.map((s) => [s.taskId, s.workStatus]));
    assert.equal(statusById.get(s1.taskId), "pending_review");
    assert.equal(statusById.get(s2.taskId), "editing");
    assert.equal(statusById.get(s3.taskId), "pending_review");
    console.log(
      "PASS [6/7]: Single-sibling rejection returned ONLY s2 to editing while s1 & s3 remained pending_review.",
    );

    // 7. Cross-user isolation (404)
    const crossGroup = await app.inject({
      method: "GET",
      url: `/api/topic-groups/${createdGroup.topicGroupId}`,
      headers: sessB.readHeaders,
    });
    assert.equal(crossGroup.statusCode, 404);

    const crossBatchCreate = await app.inject({
      method: "POST",
      url: "/api/topic-groups/batch-create",
      headers: sessB.headers,
      payload: {
        referencePostId: refPost.id,
        targets: [{ accountId: accTiler1.id }],
      },
    });
    assert.equal(crossBatchCreate.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation enforced (404) on topic groups & batch create.");
    console.log("ALL 7 PG 16 TOPIC-GROUP BATCH & DOUBAO HANDOFF CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 topic batch integration test failed:", error);
  process.exitCode = 1;
});
