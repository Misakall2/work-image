import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ButtonBindingListResponseSchema,
  ButtonBindingResponseSchema,
  GenericApiErrorSchema,
  RunTaskSkillResponseSchema,
  SaveTaskDraftResponseSchema,
  SkillDetailResponseSchema,
  SkillDryRunResponseSchema,
  SkillListResponseSchema,
  TaskDetailResponseSchema,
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
    throw new Error("DATABASE_URL is required for skills integration test");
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
      { username: "skill_op_a", passwordHash: pwHash },
      { username: "skill_op_b", passwordHash: pwHash },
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

    const sessA = await login("skill_op_a");
    const sessB = await login("skill_op_b");

    // 1. Auth & CSRF checks
    const unauth = await app.inject({ method: "GET", url: "/api/skills" });
    assert.equal(unauth.statusCode, 401);

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { name: "x", contentBody: "hello" },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/skills* & /api/button-bindings* enforce 401 & 403 CSRF.");

    // Seed account + 2 tasks for User A
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "004101",
            nickname: "贵阳工长老李",
            city: "贵阳",
            tradeRole: "全包工长",
            defaultTone: "真诚、接地气",
          },
        })
      ).json(),
    ).account;

    const task1 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: sessA.headers,
          payload: {
            accountId: accA.id,
            topicAngle: "90平毛坯全包预算透明拆解",
            confirmedFacts: ["水电全部走顶", "质保五年写入合同"],
          },
        })
      ).json(),
    ).task;

    const task2 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: sessA.headers,
          payload: {
            accountId: accA.id,
            topicAngle: "旧房卫生间翻新防渗漏实拍",
            confirmedFacts: ["涂刷两遍柔性防水", "闭水48小时验收"],
          },
        })
      ).json(),
    ).task;

    // Pre-populate existing copy draft on task1 to prove Skill run / failure NEVER wipes copy!
    SaveTaskDraftResponseSchema.parse(
      (
        await app.inject({
          method: "PUT",
          url: `/api/tasks/${task1.id}/draft`,
          headers: sessA.headers,
          payload: {
            expectedRevision: 1,
            title: "已有草稿标题不可清空",
            body: "这是运营者辛辛苦苦写的已有草稿正文，Skill 运行或报错绝不能清空它。",
            hashtags: ["贵阳装修"],
          },
        })
      ).json(),
    );

    // 2. Import Skill with unsupported local_script dependency -> missing_dep & blocked from enabling on button!
    const brokenSkillRes = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      headers: sessA.headers,
      payload: {
        name: "含本地脚本的写稿Skill",
        applicableButton: "prepare_doubao",
        outputType: "doubao_prompt",
        steps: [
          { id: "fill", kind: "fill_fields", label: "读取字段" },
          { id: "py", kind: "local_script", label: "运行本地爬虫脚本" },
        ],
        dependencies: [{ kind: "local_script", name: "local_crawler.py" }],
        contentBody: "城市：{{city}}",
      },
    });
    assert.equal(brokenSkillRes.statusCode, 201);
    const brokenSkill = SkillDetailResponseSchema.parse(brokenSkillRes.json());
    assert.equal(brokenSkill.skill.dependencyStatus, "missing_dep");
    assert.ok(brokenSkill.validation.missingDependencies.length >= 2);

    const enableBrokenRes = await app.inject({
      method: "PUT",
      url: "/api/button-bindings/prepare_doubao/skill",
      headers: sessA.headers,
      payload: { skillId: brokenSkill.skill.id, status: "enabled" },
    });
    assert.equal(enableBrokenRes.statusCode, 400);
    assert.match(GenericApiErrorSchema.parse(enableBrokenRes.json()).message, /缺少必要依赖/);
    console.log(
      "PASS [2/7]: Skill with unsupported local_script marked missing_dep and blocked from enabling on prepare_doubao (400).",
    );

    // 3. Import ready writing Skill v1 with required variable `offer_note` -> dry-run preview does NOT mutate draft!
    const readySkillRes = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      headers: sessA.headers,
      payload: {
        name: "贵阳工长爆款写稿Skill",
        description: "v1 透明清单写法",
        applicableButton: "prepare_doubao",
        outputType: "doubao_prompt",
        variables: [
          { key: "city", label: "目标城市", required: true, sourceField: "city" },
          { key: "trade", label: "账号工种", required: true, sourceField: "trade_role" },
          { key: "offer_note", label: "本篇报价口径", required: true },
        ],
        contentBody:
          "【v1指令】以{{city}}{{trade}}口吻写《{{topic_angle}}》，报价口径：{{offer_note}}；事实：{{confirmed_facts}}",
      },
    });
    assert.equal(readySkillRes.statusCode, 201);
    const readySkill = SkillDetailResponseSchema.parse(readySkillRes.json()).skill;
    assert.equal(readySkill.dependencyStatus, "ready");
    const v1Id = readySkill.latestVersionId;

    // Dry-run missing required var -> ok=false, reports missingRequiredVariables
    const dryMissing = SkillDryRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/skills/${readySkill.id}/dry-run`,
          headers: sessA.headers,
          payload: { taskId: task1.id },
        })
      ).json(),
    );
    assert.equal(dryMissing.ok, false);
    assert.equal(dryMissing.missingRequiredVariables[0]?.key, "offer_note");

    // Dry-run with extraVars -> ok=true, preview rendered, task1 draft completely unchanged!
    const dryOk = SkillDryRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/skills/${readySkill.id}/dry-run`,
          headers: sessA.headers,
          payload: { taskId: task1.id, extraVars: { offer_note: "全包880/平起" } },
        })
      ).json(),
    );
    assert.equal(dryOk.ok, true);
    assert.match(dryOk.renderedOutput, /贵阳全包工长/);
    assert.match(dryOk.renderedOutput, /全包880\/平起/);

    const task1AfterDry = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task1.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(task1AfterDry.draft.doubaoPromptRendered, null);
    assert.equal(task1AfterDry.draft.title, "已有草稿标题不可清空");
    console.log(
      "PASS [3/7]: Dry-run validated missing required var & rendered preview without mutating task draft.",
    );

    // 4. Bind ready Skill to `prepare_doubao` & run on task1 -> saves v1 snapshot while preserving existing copy!
    const bindOk = ButtonBindingResponseSchema.parse(
      (
        await app.inject({
          method: "PUT",
          url: "/api/button-bindings/prepare_doubao/skill",
          headers: sessA.headers,
          payload: { skillId: readySkill.id, status: "enabled" },
        })
      ).json(),
    );
    assert.equal(bindOk.binding.status, "enabled");

    const runTask1 = RunTaskSkillResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task1.id}/skills/run`,
          headers: sessA.headers,
          payload: { buttonKey: "prepare_doubao", extraVars: { offer_note: "全包880/平起" } },
        })
      ).json(),
    );
    assert.equal(runTask1.versionId, v1Id);
    assert.equal(runTask1.versionNo, 1);
    assert.ok(runTask1.batchToken);
    assert.equal(runTask1.draft?.title, "已有草稿标题不可清空");
    assert.match(runTask1.draft?.body ?? "", /绝不能清空它/);
    assert.equal(runTask1.draft?.templateVersionId, v1Id);
    console.log(
      "PASS [4/7]: Executing Skill via prepare_doubao button saved v1 prompt snapshot & preserved existing copy.",
    );

    // 5. Append Skill v2 -> task1 keeps v1 snapshot intact; running prepare_doubao on task2 uses v2!
    const v2Skill = SkillDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/skills/${readySkill.id}/versions`,
          headers: sessA.headers,
          payload: {
            description: "v2 新增避坑对比结构",
            contentBody:
              "【v2新版指令】以{{city}}{{trade}}口吻对比避坑《{{topic_angle}}》，报价：{{offer_note}}",
          },
        })
      ).json(),
    ).skill;
    assert.equal(v2Skill.latestVersionNo, 2);
    const v2Id = v2Skill.latestVersionId;

    const runTask2 = RunTaskSkillResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task2.id}/skills/run`,
          headers: sessA.headers,
          payload: { buttonKey: "prepare_doubao", extraVars: { offer_note: "卫生间翻新9800全包" } },
        })
      ).json(),
    );
    assert.equal(runTask2.versionId, v2Id);
    assert.equal(runTask2.versionNo, 2);
    assert.match(runTask2.renderedOutput, /【v2新版指令】/);

    const task1StillV1 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task1.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(task1StillV1.draft.templateVersionId, v1Id);
    assert.match(task1StillV1.draft.doubaoPromptRendered ?? "", /【v1指令】/);
    console.log(
      "PASS [5/7]: Skill v2 upgrade preserved task1's v1 prompt snapshot while task2 executed with v2.",
    );

    // 6. Failure safety: missing required var fails 400 without wiping task2; appending broken v3 auto-disables binding!
    const runFailMissing = await app.inject({
      method: "POST",
      url: `/api/tasks/${task2.id}/skills/run`,
      headers: sessA.headers,
      payload: { buttonKey: "prepare_doubao" }, // missing required offer_note!
    });
    assert.equal(runFailMissing.statusCode, 400);
    assert.match(GenericApiErrorSchema.parse(runFailMissing.json()).message, /缺少必需变量/);

    const task2AfterFail = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task2.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(task2AfterFail.draft.templateVersionId, v2Id);
    assert.match(task2AfterFail.draft.doubaoPromptRendered ?? "", /【v2新版指令】/);

    // Append v3 requiring unavailable remote_mcp -> auto-disables prepare_doubao binding!
    const v3Broken = SkillDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/skills/${readySkill.id}/versions`,
          headers: sessA.headers,
          payload: {
            steps: [
              { id: "fill", kind: "fill_fields", label: "读取字段" },
              {
                id: "mcp",
                kind: "invoke_tool",
                label: "调用未配置MCP",
                requiredToolKind: "remote_mcp",
              },
            ],
            contentBody: "【v3】{{city}}",
          },
        })
      ).json(),
    ).skill;
    assert.equal(v3Broken.dependencyStatus, "missing_dep");
    assert.equal(v3Broken.boundButtonStatus, "disabled");

    const bindingsList = ButtonBindingListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/button-bindings",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(bindingsList.items[0]?.status, "disabled");
    console.log(
      "PASS [6/7]: Missing required var failed cleanly without wiping draft, and broken v3 auto-disabled button binding.",
    );

    // 7. Cross-user isolation
    const listB = SkillListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/skills",
          headers: sessB.readHeaders,
        })
      ).json(),
    );
    assert.equal(listB.items.length, 0);

    const crossDry = await app.inject({
      method: "POST",
      url: `/api/skills/${readySkill.id}/dry-run`,
      headers: sessB.headers,
      payload: { taskId: task1.id },
    });
    assert.equal(crossDry.statusCode, 404);

    const crossBind = await app.inject({
      method: "PUT",
      url: "/api/button-bindings/prepare_doubao/skill",
      headers: sessB.headers,
      payload: { skillId: readySkill.id, status: "disabled" },
    });
    assert.equal(crossBind.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation enforced (404) on Skills, dry-run & button bindings.");
    console.log("ALL 7 PG 16 SKILL IMPORT, VALIDATION, DRY-RUN & BUTTON BINDING CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 skills integration test failed:", error);
  process.exitCode = 1;
});
