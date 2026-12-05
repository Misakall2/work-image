import { describe, expect, it } from "vitest";
import {
  ApproveReviewRequestSchema,
  RejectReviewRequestSchema,
  ReviewBlockerSchema,
} from "./review-releases.js";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const HASH_A = "a".repeat(64);

describe("review-releases contracts (P1D-01)", () => {
  it("requires all three explicit review confirmation booleans and at least one selected image", () => {
    const valid = ApproveReviewRequestSchema.safeParse({
      expectedDraftRevision: 3,
      expectedContentHash: HASH_A,
      expectedQuoteVersion: 2,
      expectedSlotAssetOrder: [{ slotId: UUID_A, assetId: UUID_B, isCover: true }],
      confirmFactsAndMustKeep: true,
      confirmImageCopyAlignment: true,
      confirmFinalQuotesAndOrder: true,
      confirmWarningsReviewed: false,
    });
    expect(valid.success).toBe(true);

    const missingConfirm = ApproveReviewRequestSchema.safeParse({
      expectedDraftRevision: 3,
      expectedContentHash: HASH_A,
      expectedQuoteVersion: 2,
      expectedSlotAssetOrder: [{ slotId: UUID_A, assetId: UUID_B, isCover: true }],
      confirmFactsAndMustKeep: false,
      confirmImageCopyAlignment: true,
      confirmFinalQuotesAndOrder: true,
    });
    expect(missingConfirm.success).toBe(false);

    const emptySlots = ApproveReviewRequestSchema.safeParse({
      expectedDraftRevision: 3,
      expectedContentHash: HASH_A,
      expectedQuoteVersion: 2,
      expectedSlotAssetOrder: [],
      confirmFactsAndMustKeep: true,
      confirmImageCopyAlignment: true,
      confirmFinalQuotesAndOrder: true,
    });
    expect(emptySlots.success).toBe(false);
  });

  it("validates RejectReviewRequestSchema and ReviewBlockerSchema", () => {
    expect(RejectReviewRequestSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(RejectReviewRequestSchema.safeParse({ reason: "开头与参考文过于相似，请换工长角度" }).success).toBe(true);

    const blocker = ReviewBlockerSchema.parse({
      code: "QUOTE_IMAGE_STALE",
      message: "报价清单图绑定版本已过期，请重渲并完成整图确认",
      section: "images",
      targetId: UUID_A,
    });
    expect(blocker.code).toBe("QUOTE_IMAGE_STALE");
  });
});
