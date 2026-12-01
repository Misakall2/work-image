import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const FORMAT_VERSION = 0x01;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEADER_BYTES = 1 + 2 + NONCE_BYTES + AUTH_TAG_BYTES;
const KEY_BYTES = 32;

export interface CredentialAadContext {
  ownerUserId: string;
  connectionId: string;
}

export interface CredentialKeyRing {
  activeVersion: number;
  keys: Map<number, Buffer>;
}

export interface EncryptedCredentialEnvelope {
  keyVersion: number;
  encryptedCredentials: Buffer;
}

/**
 * Parse `CREDENTIAL_MASTER_KEYS` in format `"1:<base64_32B>,2:<base64_32B>"`
 * per technical spec §2.8.
 */
export function parseCredentialMasterKeys(
  rawKeys: string,
  activeVersion: number,
): CredentialKeyRing {
  const keys = new Map<number, Buffer>();
  for (const rawEntry of rawKeys.split(",")) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(":");
    if (colonIdx <= 0) {
      throw new Error("Invalid CREDENTIAL_MASTER_KEYS entry format; expected '<version>:<base64>'");
    }
    const versionNum = Number(entry.slice(0, colonIdx).trim());
    if (!Number.isInteger(versionNum) || versionNum < 1 || versionNum > 65535) {
      throw new Error(`Invalid credential key version: ${entry.slice(0, colonIdx)}`);
    }
    const rawBase64 = entry.slice(colonIdx + 1).trim();
    const keyBuf = Buffer.from(rawBase64, "base64");
    if (keyBuf.length !== KEY_BYTES) {
      throw new Error(
        `Master key version ${versionNum} must decode to exactly ${KEY_BYTES} bytes (got ${keyBuf.length})`,
      );
    }
    keys.set(versionNum, keyBuf);
  }

  if (!keys.has(activeVersion)) {
    throw new Error(`Active credential key version ${activeVersion} not found in master key ring`);
  }

  return { activeVersion, keys };
}

function buildAadBuffer(ctx: CredentialAadContext, keyVersion: number): Buffer {
  return Buffer.from(`${ctx.ownerUserId}:${ctx.connectionId}:${keyVersion}`, "utf8");
}

/**
 * Encrypt sensitive third-party credentials using AES-256-GCM with fresh 12B random nonce and AAD.
 * Binary layout (§2.8):
 * `[1B format_ver=0x01] || [2B key_version uint16 BE] || [12B nonce] || [16B GCM auth_tag] || [N bytes ciphertext]`
 */
export function encryptCredentials(
  plaintext: Record<string, unknown>,
  ctx: CredentialAadContext,
  keyRing: CredentialKeyRing,
  keyVersionOverride?: number,
): EncryptedCredentialEnvelope {
  const keyVersion = keyVersionOverride ?? keyRing.activeVersion;
  const masterKey = keyRing.keys.get(keyVersion);
  if (!masterKey) {
    throw new Error(`Master key version ${keyVersion} is not available`);
  }

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", masterKey, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(buildAadBuffer(ctx, keyVersion));

  const payloadBuf = Buffer.from(JSON.stringify(plaintext), "utf8");
  const ciphertext = Buffer.concat([cipher.update(payloadBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const header = Buffer.alloc(3);
  header.writeUInt8(FORMAT_VERSION, 0);
  header.writeUInt16BE(keyVersion, 1);

  return {
    keyVersion,
    encryptedCredentials: Buffer.concat([header, nonce, authTag, ciphertext]),
  };
}

/**
 * Decrypt and authenticate binary credential envelope, verifying format version,
 * key version consistency, AAD binding, and GCM auth tag.
 */
export function decryptCredentials(
  envelope: Buffer,
  expectedKeyVersion: number,
  ctx: CredentialAadContext,
  keyRing: CredentialKeyRing,
): Record<string, unknown> {
  if (envelope.length < HEADER_BYTES) {
    throw new Error("Encrypted credential envelope is truncated");
  }

  const formatVer = envelope.readUInt8(0);
  if (formatVer !== FORMAT_VERSION) {
    throw new Error(`Unsupported credential envelope format version: ${formatVer}`);
  }

  const embeddedKeyVersion = envelope.readUInt16BE(1);
  if (embeddedKeyVersion !== expectedKeyVersion) {
    throw new Error(
      `Credential key version mismatch: DB column=${expectedKeyVersion}, envelope=${embeddedKeyVersion}`,
    );
  }

  const masterKey = keyRing.keys.get(embeddedKeyVersion);
  if (!masterKey) {
    throw new Error(`Master key version ${embeddedKeyVersion} is not loaded in key ring`);
  }

  const nonce = envelope.subarray(3, 3 + NONCE_BYTES);
  const authTag = envelope.subarray(3 + NONCE_BYTES, HEADER_BYTES);
  const ciphertext = envelope.subarray(HEADER_BYTES);

  const decipher = createDecipheriv("aes-256-gcm", masterKey, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAAD(buildAadBuffer(ctx, embeddedKeyVersion));
  decipher.setAuthTag(authTag);

  const plaintextBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const parsed: unknown = JSON.parse(plaintextBuf.toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted credentials payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Re-encrypt an existing credential envelope from an older key version to the active key version
 * using a fresh random 12-byte nonce (zero-downtime key rotation per §2.8).
 */
export function rotateEncryptedCredentials(
  envelope: Buffer,
  currentKeyVersion: number,
  ctx: CredentialAadContext,
  keyRing: CredentialKeyRing,
): EncryptedCredentialEnvelope {
  const plaintext = decryptCredentials(envelope, currentKeyVersion, ctx, keyRing);
  return encryptCredentials(plaintext, ctx, keyRing, keyRing.activeVersion);
}
