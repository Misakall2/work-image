import { describe, expect, it } from "vitest";
import {
  IMAGE_SECURITY_LIMITS,
  RelayEditInputSchema,
  ValidatedImageMetadataSchema,
} from "./image-relay.js";

describe("image relay & media security contracts (P1C-03)", () => {
  it("enforces hard size and dimension ceilings on validated image metadata", () => {
    const valid = ValidatedImageMetadataSchema.parse({
      mimeType: "image/png",
      width: 1024,
      height: 1024,
      fileSize: 2048,
      sha256: "a".repeat(64),
    });
    expect(valid.mimeType).toBe("image/png");

    expect(
      ValidatedImageMetadataSchema.safeParse({
        mimeType: "image/svg+xml",
        width: 500,
        height: 500,
        fileSize: 1000,
        sha256: "a".repeat(64),
      }).success,
    ).toBe(false);

    expect(
      ValidatedImageMetadataSchema.safeParse({
        mimeType: "image/png",
        width: IMAGE_SECURITY_LIMITS.maxDimensionPx + 1,
        height: 100,
        fileSize: 1000,
        sha256: "a".repeat(64),
      }).success,
    ).toBe(false);
  });

  it("requires refStorageKey on RelayEditInput (never arbitrary external URL)", () => {
    expect(
      RelayEditInputSchema.safeParse({
        prompt: "保持瓷砖格局替换暖光",
        model: "gpt-image-1",
        refStorageKey: "tasks/u1/t1/before/abc.png",
      }).success,
    ).toBe(true);

    expect(
      RelayEditInputSchema.safeParse({
        prompt: "保持瓷砖格局",
        model: "gpt-image-1",
        refStorageKey: "   ",
      }).success,
    ).toBe(false);
  });
});
