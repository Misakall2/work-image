import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptCredentials,
  encryptCredentials,
  parseCredentialMasterKeys,
  rotateEncryptedCredentials,
} from "./credentials.js";

describe("AES-256-GCM credential envelope & key rotation (§2.8)", () => {
  const keyV1 = randomBytes(32).toString("base64");
  const keyV2 = randomBytes(32).toString("base64");
  const ringV1 = parseCredentialMasterKeys(`1:${keyV1}`, 1);
  const ringV2 = parseCredentialMasterKeys(`1:${keyV1},2:${keyV2}`, 2);

  const ctx = {
    ownerUserId: "11111111-1111-4111-8111-111111111111",
    connectionId: "22222222-2222-4222-8222-222222222222",
  };

  it("encrypts with exact binary layout, unique 12B nonces, and decrypts cleanly", () => {
    const enc1 = encryptCredentials({ apiKey: "relay-secret-demo-1" }, ctx, ringV1);
    const enc2 = encryptCredentials({ apiKey: "relay-secret-demo-1" }, ctx, ringV1);

    expect(enc1.keyVersion).toBe(1);
    expect(enc1.encryptedCredentials.readUInt8(0)).toBe(0x01);
    expect(enc1.encryptedCredentials.readUInt16BE(1)).toBe(1);
    // Fresh 12B random nonces must differ
    expect(enc1.encryptedCredentials.subarray(3, 15).equals(enc2.encryptedCredentials.subarray(3, 15))).toBe(false);

    const dec = decryptCredentials(enc1.encryptedCredentials, 1, ctx, ringV1);
    expect(dec).toEqual({ apiKey: "relay-secret-demo-1" });
  });

  it("rejects cross-user/cross-connection AAD substitution and tampered ciphertext", () => {
    const enc = encryptCredentials({ apiKey: "relay-secret-demo-2" }, ctx, ringV1);

    expect(() =>
      decryptCredentials(
        enc.encryptedCredentials,
        1,
        { ...ctx, ownerUserId: "99999999-9999-4999-8999-999999999999" },
        ringV1,
      ),
    ).toThrow();

    const tampered = Buffer.from(enc.encryptedCredentials);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(() => decryptCredentials(tampered, 1, ctx, ringV1)).toThrow();
  });

  it("supports zero-downtime key rotation from v1 to v2", () => {
    const encV1 = encryptCredentials({ apiKey: "rotate-me" }, ctx, ringV1);
    const encV2 = rotateEncryptedCredentials(encV1.encryptedCredentials, 1, ctx, ringV2);

    expect(encV2.keyVersion).toBe(2);
    expect(encV2.encryptedCredentials.readUInt16BE(1)).toBe(2);

    const decV2 = decryptCredentials(encV2.encryptedCredentials, 2, ctx, ringV2);
    expect(decV2).toEqual({ apiKey: "rotate-me" });
  });
});
