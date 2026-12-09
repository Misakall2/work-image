import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSharedCredentials,
  encryptSharedCredentials,
  parseSharedCredentialMasterKeys,
} from "./credentials.js";
import {
  buildMinimalMcpArguments,
  computeMcpToolContractHash,
  validateAndSanitizeMcpOutput,
} from "./mcp.js";

describe("MCP security primitives (Tech Spec §2.7)", () => {
  it("computes deterministic canonical SHA-256 contract hashes regardless of JSON key order", () => {
    const h1 = computeMcpToolContractHash({
      type: "object",
      properties: { b: { type: "string" }, a: { type: "number" } },
      required: ["a"],
    });
    const h2 = computeMcpToolContractHash({
      required: ["a"],
      properties: { a: { type: "number" }, b: { type: "string" } },
      type: "object",
    });
    const h3 = computeMcpToolContractHash({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
      required: ["a"],
    });
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(h3);

    const expectedNodeDigest = createHash("sha256")
      .update(
        JSON.stringify({
          properties: { a: { type: "number" }, b: { type: "string" } },
          required: ["a"],
          type: "object",
        }),
        "utf8",
      )
      .digest("hex");
    expect(h1).toBe(expectedNodeDigest);

    const utf8Schema = { description: "装修合规检测", type: "object" };
    expect(computeMcpToolContractHash(utf8Schema)).toBe(
      createHash("sha256").update(JSON.stringify(utf8Schema), "utf8").digest("hex"),
    );
  });

  it("encrypts and decrypts shared credentials with AES-256-GCM and AAD binding", () => {
    const masterKey = Buffer.alloc(32, 0x3b).toString("base64");
    const ring = parseSharedCredentialMasterKeys(`1:${masterKey}`, 1);
    const ctx = { ownerUserId: "user-1", connectionId: "conn-1" };
    const env = encryptSharedCredentials({ apiKey: "sk-mcp-secret" }, ctx, ring);
    expect(env.keyVersion).toBe(1);
    expect(env.encryptedCredentials.toString("utf8")).not.toContain("sk-mcp-secret");
    expect(decryptSharedCredentials(env.encryptedCredentials, env.keyVersion, ctx, ring)).toEqual({
      apiKey: "sk-mcp-secret",
    });
    expect(() =>
      decryptSharedCredentials(
        env.encryptedCredentials,
        env.keyVersion,
        { ownerUserId: "user-2", connectionId: "conn-1" },
        ring,
      ),
    ).toThrow();
  });

  it("enforces minimal input field projection and hard-blocks sensitive/unallowed fields", () => {
    const ok = buildMinimalMcpArguments(
      { text: "body", heading: "title" },
      { title: "标题", body: "正文", phone: "13800000000" },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.args).toEqual({ text: "正文", heading: "标题" });
      expect("phone" in ok.args).toBe(false);
    }

    const blockedPhone = buildMinimalMcpArguments(
      { leak: "phone" },
      { body: "正文", phone: "13800000000" },
    );
    expect(blockedPhone).toEqual({ ok: false, blockedField: "phone" });

    const blockedQuote = buildMinimalMcpArguments({ price: "quoteItems" }, {});
    expect(blockedQuote).toEqual({ ok: false, blockedField: "quoteItems" });
  });

  it("validates MCP output Zod schema and escapes HTML & control chars", () => {
    const valid = validateAndSanitizeMcpOutput({
      status: "warn",
      summary: "发现 <script>alert(1)</script> 风险\u0000提示",
      suggestions: [
        {
          excerpt: '全城"最低价"',
          reason: "疑似夸大承诺",
          suggestion: "改为透明报价",
          severity: "must_fix",
        },
      ],
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.summary).toBe("发现 &lt;script&gt;alert(1)&lt;/script&gt; 风险提示");
      expect(valid.data.suggestions[0]?.excerpt).toBe("全城&quot;最低价&quot;");
    }

    const invalid = validateAndSanitizeMcpOutput({ status: "unknown_status", summary: 123 });
    expect(invalid.ok).toBe(false);
  });
});
