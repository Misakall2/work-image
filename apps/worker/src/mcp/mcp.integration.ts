import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  accounts,
  buttonBindings,
  checkRuns,
  createDb,
  createDbPool,
  resetDatabaseSchema,
  runMigrations,
  taskCopyDrafts,
  tasks,
  toolConnections,
  toolInvocationLogs,
  users,
} from "@work-image/db";
import {
  MCP_INVOKE_QUEUE_NAME,
  type McpInvokeJobPayload,
  computeMcpToolContractHash,
  encryptSharedCredentials,
  parseSharedCredentialMasterKeys,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import { McpSecurityGateway } from "./gateway.js";
import { type ProcessMcpInvokeOutcome, registerMcpInvokeWorker } from "./queue.js";

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fn();
    if (res !== null) return res;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for pg-boss mcp-invoke job`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for worker MCP integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const boss = new PgBoss({ connectionString: databaseUrl });

  const masterKeyB64 = randomBytes(32).toString("base64");
  const keyRing = parseSharedCredentialMasterKeys(`1:${masterKeyB64}`, 1);
  const secretApiKey = "MCP_SECRET_KEY_NEVER_LOG_ME_998877";

  let serverMode: "ok" | "malformed" = "ok";
  let seenAuthHeader: string | undefined;
  let seenArgs: Record<string, unknown> | undefined;

  const mockServer: Server = createServer((req, res) => {
    seenAuthHeader = req.headers.authorization;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (serverMode === "malformed") {
        res.statusCode = 200;
        res.end("<<<broken json>>>");
        return;
      }
      const reqBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        params?: { arguments?: Record<string, unknown> };
      };
      seenArgs = reqBody.params?.arguments;
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "1",
          result: {
            structuredContent: {
              status: "warn",
              summary: "检测发现 <script>x</script> 夸大表述",
              suggestions: [
                {
                  excerpt: "全网最低",
                  reason: "夸大承诺风险",
                  suggestion: "改为透明报价",
                  severity: "must_fix",
                },
              ],
            },
          },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = mockServer.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}/mcp`;

  try {
    await boss.start();

    const [owner] = await db
      .insert(users)
      .values({ username: "worker_mcp_op", passwordHash: "unused" })
      .returning();
    assert.ok(owner);

    const [acc] = await db
      .insert(accounts)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        platformAccountCode: "002101",
        nickname: "贵阳工长MCP测试号",
        city: "贵阳",
        tradeRole: "工长",
      })
      .returning();
    assert.ok(acc);

    const [task] = await db
      .insert(tasks)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        accountId: acc.id,
        workStatus: "editing",
        imageMode: "before_after",
      })
      .returning();
    assert.ok(task);

    const draftBody = "贵阳90平毛坯全包全网最低880元一平，闭水试验48小时。";
    const draftHash = createHash("sha256").update(draftBody, "utf8").digest("hex");
    await db.insert(taskCopyDrafts).values({
      taskId: task.id,
      ownerUserId: owner.id,
      title: "贵阳毛坯全包避坑",
      body: draftBody,
      hashtags: ["贵阳装修"],
      contentHash: draftHash,
      revision: 1,
    });

    const inputSchema = { type: "object", properties: { text: { type: "string" } } };
    const contractHash = computeMcpToolContractHash(inputSchema);

    // Insert encrypted tool_connection (using placeholder connectionId first -> update with real AAD)
    const [connSeed] = await db
      .insert(toolConnections)
      .values({
        ownerUserId: owner.id,
        kind: "remote_mcp",
        name: "本地Mock合规MCP",
        baseUrl,
        credentialKeyVersion: 1,
        encryptedCredentials: Buffer.from("init"),
        allowedTools: ["copy_compliance_check"],
        capabilities: {
          discoveredTools: [
            {
              name: "copy_compliance_check",
              description: "合规审稿",
              inputSchema,
              contractHash,
              idempotentReadOnly: false,
            },
          ],
        },
        status: "active",
      })
      .returning();
    assert.ok(connSeed);

    const enc = encryptSharedCredentials(
      { authHeaderName: "Authorization", apiKey: secretApiKey },
      { ownerUserId: owner.id, connectionId: connSeed.id },
      keyRing,
    );
    await db
      .update(toolConnections)
      .set({
        credentialKeyVersion: enc.keyVersion,
        encryptedCredentials: enc.encryptedCredentials,
      })
      .where(eq(toolConnections.id, connSeed.id));

    await db.insert(buttonBindings).values({
      ownerUserId: owner.id,
      buttonKey: "check_copy",
      targetType: "mcp",
      targetTemplateId: null,
      targetConnectionId: connSeed.id,
      mcpToolName: "copy_compliance_check",
      contractHash,
      fieldMapping: { text: "body", heading: "title" },
      status: "enabled",
    });

    const gateway = new McpSecurityGateway({
      allowedHosts: "127.0.0.1",
      allowUnsafeLocalHttpForTests: true,
      timeoutMs: 3000,
    });

    const outcomes: ProcessMcpInvokeOutcome[] = [];
    await registerMcpInvokeWorker({
      boss,
      db,
      gateway,
      keyRing,
      pollingIntervalSeconds: 0.5,
      onProcessed: (o) => outcomes.push(o),
    });

    // 1. Valid invocation via real pg-boss -> writes check_runs(mcp) with escaped HTML + sanitized log (ZERO secret leak!)
    await boss.send(MCP_INVOKE_QUEUE_NAME, {
      ownerUserId: owner.id,
      taskId: task.id,
      buttonKey: "check_copy",
    } satisfies McpInvokeJobPayload);

    await waitFor(async () => (outcomes.length >= 1 ? outcomes[0]! : null));
    assert.equal(outcomes[0]?.ok, true);
    assert.ok(outcomes[0]?.checkRunId);
    assert.equal(seenAuthHeader, `Bearer ${secretApiKey}`);
    assert.deepEqual(seenArgs, { text: draftBody, heading: "贵阳毛坯全包避坑" });

    const [createdCheck] = await db
      .select()
      .from(checkRuns)
      .where(eq(checkRuns.id, outcomes[0]!.checkRunId!));
    assert.equal(createdCheck?.checkType, "mcp");
    assert.equal(createdCheck?.status, "warn");
    assert.equal(createdCheck?.contentHash.trim(), draftHash);
    assert.match(String(createdCheck?.sanitizedResult.summary), /&lt;script&gt;/);

    const [log1] = await db
      .select()
      .from(toolInvocationLogs)
      .where(eq(toolInvocationLogs.id, outcomes[0]!.logId));
    const log1Json = JSON.stringify(log1);
    assert.ok(!log1Json.includes(secretApiKey), "Secret API key MUST NEVER appear in audit log!");
    assert.ok(!log1Json.includes(draftBody), "Raw sensitive copy body MUST NOT appear in audit log!");
    console.log(
      "PASS [1/3]: Real pg-boss mcp-invoke decrypted AES-256-GCM key, escaped HTML into check_runs, and wrote zero-secret log.",
    );

    // 2. Malformed JSON failure -> logs MCP_MALFORMED_JSON & preserves draft body intact!
    serverMode = "malformed";
    await boss.send(MCP_INVOKE_QUEUE_NAME, {
      ownerUserId: owner.id,
      taskId: task.id,
      buttonKey: "check_copy",
    } satisfies McpInvokeJobPayload);

    await waitFor(async () => (outcomes.length >= 2 ? outcomes[1]! : null));
    assert.equal(outcomes[1]?.ok, false);
    assert.equal(outcomes[1]?.sanitizedErrorCode, "MCP_MALFORMED_JSON");

    const [draftAfterErr] = await db
      .select()
      .from(taskCopyDrafts)
      .where(eq(taskCopyDrafts.taskId, task.id));
    assert.equal(draftAfterErr?.body, draftBody);
    console.log("PASS [2/3]: Malformed MCP JSON logged MCP_MALFORMED_JSON and preserved task draft.");

    // 3. Contract hash drift -> auto-pauses binding to paused_contract_changed!
    const driftedHash = computeMcpToolContractHash({ type: "object", properties: { v2: { type: "number" } } });
    await db
      .update(toolConnections)
      .set({
        capabilities: {
          discoveredTools: [
            {
              name: "copy_compliance_check",
              description: "changed",
              inputSchema: { type: "object", properties: { v2: { type: "number" } } },
              contractHash: driftedHash,
              idempotentReadOnly: false,
            },
          ],
        },
      })
      .where(eq(toolConnections.id, connSeed.id));

    await boss.send(MCP_INVOKE_QUEUE_NAME, {
      ownerUserId: owner.id,
      taskId: task.id,
      buttonKey: "check_copy",
    } satisfies McpInvokeJobPayload);

    await waitFor(async () => (outcomes.length >= 3 ? outcomes[2]! : null));
    assert.equal(outcomes[2]?.ok, false);
    assert.equal(outcomes[2]?.sanitizedErrorCode, "MCP_CONTRACT_CHANGED");

    const [pausedBinding] = await db.select().from(buttonBindings);
    assert.equal(pausedBinding?.status, "paused_contract_changed");
    console.log(
      "PASS [3/3]: Contract schema drift automatically transitioned button_binding to paused_contract_changed.",
    );
    console.log("ALL 3 PG 16 + PG-BOSS MCP WORKER GATEWAY CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: false });
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 worker MCP integration test failed:", error);
  process.exitCode = 1;
});
