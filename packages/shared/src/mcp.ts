import {
  type McpCopyCheckOutput,
  McpCopyCheckOutputSchema,
} from "./contracts/mcp.js";

// Pure-JS FIPS 180-4 SHA-256 so @work-image/shared remains isomorphic & Next.js webpack-safe.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Allowed task fields that may be projected into an external MCP tool via explicit `fieldMapping` (§2.7).
 * Credentials, cookies, phone numbers, and unmapped private quote details are strictly excluded.
 */
export const ALLOWED_MCP_SOURCE_FIELDS = new Set([
  "title",
  "body",
  "hashtags",
  "city",
  "trade_role",
  "topic_angle",
  "opening_hook",
  "main_selling_point",
]);

const FORBIDDEN_FIELD_RE =
  /(api[_-]?key|secret|token|cookie|auth|password|phone|mobile|quote|credential|session)/i;

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Deterministic SHA-256 contract hash of an MCP tool's inputSchema (Tech Spec §2.7).
 */
export function computeMcpToolContractHash(inputSchema: Record<string, unknown>): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(inputSchema));
  return sha256HexUtf8(canonicalJson);
}

/**
 * Parse comma-separated `MCP_ALLOWED_HOSTS` into a normalized lowercase Set.
 */
export function parseMcpAllowedHosts(raw: string | undefined): Set<string> {
  const hosts = new Set<string>();
  if (!raw) return hosts;
  for (const part of raw.split(",")) {
    const cleaned = part.trim().toLowerCase();
    if (cleaned) hosts.add(cleaned);
  }
  return hosts;
}

/**
 * Escape HTML special characters and strip unsafe ASCII control characters from external MCP text (§2.7).
 */
export function sanitizeMcpOutputText(raw: string): string {
  // Remove C0 control chars except \t (0x09), \n (0x0A), \r (0x0D) and DEL (0x7F)
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const isUnsafeControl =
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f;
    if (!isUnsafeControl) {
      cleaned += raw[i]!;
    }
  }
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Validate raw MCP tool output against strict Zod schema and escape HTML/control chars in every string field.
 */
export function validateAndSanitizeMcpOutput(
  rawPayload: unknown,
): { ok: true; data: McpCopyCheckOutput } | { ok: false; message: string } {
  const parsed = McpCopyCheckOutputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      message: firstIssue
        ? `MCP 输出不符合契约 Schema (${firstIssue.path.join(".") || "root"}: ${firstIssue.message})`
        : "MCP 输出不符合契约 Schema",
    };
  }

  return {
    ok: true,
    data: {
      status: parsed.data.status,
      summary: sanitizeMcpOutputText(parsed.data.summary),
      suggestions: parsed.data.suggestions.map((s) => ({
        excerpt: s.excerpt !== undefined ? sanitizeMcpOutputText(s.excerpt) : undefined,
        reason: sanitizeMcpOutputText(s.reason),
        suggestion: s.suggestion !== undefined ? sanitizeMcpOutputText(s.suggestion) : undefined,
        severity: s.severity,
      })),
    },
  };
}

/**
 * Minimal field projection per Tech Spec §2.7:
 * Only keys explicitly mapped in `fieldMapping` AND present in `ALLOWED_MCP_SOURCE_FIELDS` may be transmitted.
 */
export function buildMinimalMcpArguments(
  fieldMapping: Record<string, string>,
  taskFields: Record<string, string | string[]>,
): { ok: true; args: Record<string, unknown>; sentFields: string[] } | { ok: false; blockedField: string } {
  const args: Record<string, unknown> = {};
  const sentFields: string[] = [];

  for (const [mcpParam, sourceField] of Object.entries(fieldMapping)) {
    if (FORBIDDEN_FIELD_RE.test(sourceField) || !ALLOWED_MCP_SOURCE_FIELDS.has(sourceField)) {
      return { ok: false, blockedField: sourceField };
    }
    const val = taskFields[sourceField];
    args[mcpParam] = val ?? "";
    sentFields.push(`${mcpParam}<-${sourceField}`);
  }

  return { ok: true, args, sentFields };
}

/**
 * Build strictly sanitized audit summary for `tool_invocation_logs`:
 * NEVER stores API keys, cookies, Authorization headers, or raw sensitive copy body (§2.7).
 */
export function buildSanitizedMcpRequestSummary(params: {
  mcpToolName: string;
  sentFields: string[];
  payloadBytes: number;
}): Record<string, unknown> {
  return {
    toolName: params.mcpToolName,
    mappedFields: params.sentFields,
    payloadBytes: params.payloadBytes,
  };
}

export function buildSanitizedMcpResponseSummary(params: {
  responseBytes: number;
  status?: string;
  suggestionCount?: number;
  toolsDiscovered?: number;
}): Record<string, unknown> {
  return {
    responseBytes: params.responseBytes,
    ...(params.status !== undefined ? { status: params.status } : {}),
    ...(params.suggestionCount !== undefined ? { suggestionCount: params.suggestionCount } : {}),
    ...(params.toolsDiscovered !== undefined ? { toolsDiscovered: params.toolsDiscovered } : {}),
  };
}
