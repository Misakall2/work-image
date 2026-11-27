import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Decode SERVER_CSRF_HMAC_KEY into a 32-byte key buffer.
 * Supports Base64-encoded 32-byte keys and falls back to SHA-256 key stretching for dev placeholders.
 */
export function resolveCsrfHmacKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 32 && decoded.toString("base64").replace(/=+$/, "") === trimmed.replace(/=+$/, "")) {
    return decoded;
  }
  return createHash("sha256").update(trimmed, "utf8").digest();
}

/**
 * Derive Synchronizer CSRF token: HMAC-SHA256(SERVER_CSRF_HMAC_KEY, `${sessionId}:${csrfEpoch}`) as Base64URL (32 bytes).
 */
export function deriveCsrfToken(hmacKey: Buffer, sessionId: string, csrfEpoch: number): string {
  return createHmac("sha256", hmacKey)
    .update(`${sessionId}:${csrfEpoch}`, "utf8")
    .digest("base64url");
}

/**
 * Constant-time comparison between sha256(providedToken) and stored csrf_token_hash (64-char hex).
 */
export function verifyCsrfTokenHash(providedToken: string, expectedSha256Hex: string): boolean {
  if (!providedToken || expectedSha256Hex.length !== 64) {
    return false;
  }
  const actualBuf = Buffer.from(sha256Hex(providedToken), "utf8");
  const expectedBuf = Buffer.from(expectedSha256Hex.toLowerCase(), "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function parseAllowedOrigins(rawOrigins: string): Set<string> {
  const allowed = new Set<string>();
  for (const part of rawOrigins.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed entry
    }
  }
  return allowed;
}

/**
 * Strict Origin / Referer check against same-origin allowlist (Spec §2.2).
 */
export function isRequestOriginAllowed(
  originHeader: string | undefined,
  refererHeader: string | undefined,
  allowedOrigins: Set<string>,
): boolean {
  if (allowedOrigins.size === 0) {
    return false;
  }

  if (typeof originHeader === "string" && originHeader.trim() !== "") {
    try {
      return allowedOrigins.has(new URL(originHeader).origin);
    } catch {
      return false;
    }
  }

  if (typeof refererHeader === "string" && refererHeader.trim() !== "") {
    try {
      return allowedOrigins.has(new URL(refererHeader).origin);
    } catch {
      return false;
    }
  }

  return false;
}
