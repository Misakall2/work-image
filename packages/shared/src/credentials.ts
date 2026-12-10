import type * as NodeCrypto from "node:crypto";

type NodeCryptoModule = typeof NodeCrypto;

function getNodeCrypto(): NodeCryptoModule {
  const proc = globalThis.process as
    | (typeof process & { getBuiltinModule?: (id: string) => unknown })
    | undefined;
  const mod = proc?.getBuiltinModule?.("node:crypto") as NodeCryptoModule | undefined;
  if (!mod) {
    throw new Error("AES-256-GCM credential crypto requires Node.js runtime (node:crypto)");
  }
  return mod;
}

const FORMAT_VERSION = 0x01;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEADER_BYTES = 1 + 2 + NONCE_BYTES + AUTH_TAG_BYTES;
const KEY_BYTES = 32;

export interface SharedCredentialAadContext {
  ownerUserId: string;
  connectionId: string;
}

export interface SharedCredentialKeyRing {
  activeVersion: number;
  keys: Map<number, Buffer>;
}

export interface SharedEncryptedCredentialEnvelope {
  keyVersion: number;
  encryptedCredentials: Buffer;
}

/**
 * Parse `CREDENTIAL_MASTER_KEYS` (`"1:<base64_32B>,2:<base64_32B>"`) per Tech Spec §2.8.
 */
export function parseSharedCredentialMasterKeys(
  rawKeys: string,
  activeVersion: number,
): SharedCredentialKeyRing {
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

function buildAad(ctx: SharedCredentialAadContext, keyVersion: number): Buffer {
  return Buffer.from(`${ctx.ownerUserId}:${ctx.connectionId}:${keyVersion}`, "utf8");
}

/**
 * AES-256-GCM binary envelope per Tech Spec §2.8:
 * `[1B format_ver=0x01] || [2B key_version uint16 BE] || [12B nonce] || [16B GCM auth_tag] || [N bytes ciphertext]`
 */
export function encryptSharedCredentials(
  plaintext: Record<string, unknown>,
  ctx: SharedCredentialAadContext,
  keyRing: SharedCredentialKeyRing,
  keyVersionOverride?: number,
): SharedEncryptedCredentialEnvelope {
  const keyVersion = keyVersionOverride ?? keyRing.activeVersion;
  const masterKey = keyRing.keys.get(keyVersion);
  if (!masterKey) {
    throw new Error(`Master key version ${keyVersion} is not available`);
  }

  const { createCipheriv, randomBytes } = getNodeCrypto();
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", masterKey, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(buildAad(ctx, keyVersion));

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

export function decryptSharedCredentials(
  envelope: Buffer,
  expectedKeyVersion: number,
  ctx: SharedCredentialAadContext,
  keyRing: SharedCredentialKeyRing,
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

  const { createDecipheriv } = getNodeCrypto();
  const decipher = createDecipheriv("aes-256-gcm", masterKey, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAAD(buildAad(ctx, embeddedKeyVersion));
  decipher.setAuthTag(authTag);

  const plaintextBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const parsed: unknown = JSON.parse(plaintextBuf.toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted credentials payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}
