import { describe, expect, it } from "vitest";
import {
  CreateImageSlotRequestSchema,
  SubmitImageAttemptRequestSchema,
} from "./image-slots.js";

const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";

describe("image slot & attempt contracts (P1C-04)", () => {
  it("requires refAssetId when endpointType is edits", () => {
    expect(
      SubmitImageAttemptRequestSchema.safeParse({
        endpointType: "edits",
        modelName: "gpt-image-1",
      }).success,
    ).toBe(false);

    const valid = SubmitImageAttemptRequestSchema.parse({
      endpointType: "edits",
      modelName: "gpt-image-1",
      refAssetId: SAMPLE_UUID,
    });
    expect(valid.forceNewAttempt).toBe(false);
    expect(valid.refAssetId).toBe(SAMPLE_UUID);
  });

  it("normalizes optional blank strings on CreateImageSlotRequest", () => {
    const parsed = CreateImageSlotRequestSchema.parse({
      slotType: "before",
      visualDesc: "  老房卫生间墙砖空鼓实拍  ",
      cameraShot: "   ",
    });
    expect(parsed.isCover).toBe(false);
    expect(parsed.visualDesc).toBe("老房卫生间墙砖空鼓实拍");
    expect(parsed.cameraShot).toBeNull();
  });
});
