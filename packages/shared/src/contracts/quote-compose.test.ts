import { describe, expect, it } from "vitest";
import {
  ConfirmFullImageRequestSchema,
  ImageComposeJobPayloadSchema,
  QuoteCardRenderConfigSchema,
  QuoteEditRegionSchema,
  SubmitQuoteEditRequestSchema,
} from "./quote-compose.js";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

describe("quote-compose contracts (P1C-05)", () => {
  it("validates QuoteEditRegion normalized bounds and rejects overflow > 1.0", () => {
    const valid = QuoteEditRegionSchema.safeParse({
      id: "row-1",
      label: "地砖铺贴单价",
      x: 0.1,
      y: 0.25,
      width: 0.8,
      height: 0.1,
      originalText: "85 元/㎡",
      targetText: "68 元/㎡",
      quoteItemId: UUID_A,
    });
    expect(valid.success).toBe(true);

    const overflow = QuoteEditRegionSchema.safeParse({
      id: "row-bad",
      label: "超界区域",
      x: 0.7,
      y: 0.2,
      width: 0.4,
      height: 0.1,
      targetText: "99 元/㎡",
    });
    expect(overflow.success).toBe(false);
  });

  it("enforces double confirmation checkboxes on ConfirmFullImageRequestSchema", () => {
    const ok = ConfirmFullImageRequestSchema.safeParse({
      assetId: UUID_A,
      expectedQuoteVersion: 3,
      confirmCheckedTargetRows: true,
      confirmCheckedOtherRowsAndLayout: true,
    });
    expect(ok.success).toBe(true);

    const incomplete = ConfirmFullImageRequestSchema.safeParse({
      assetId: UUID_A,
      expectedQuoteVersion: 3,
      confirmCheckedTargetRows: true,
      confirmCheckedOtherRowsAndLayout: false,
    });
    expect(incomplete.success).toBe(false);
  });

  it("parses discriminated ImageComposeJobPayloadSchema variants and SubmitQuoteEditRequestSchema", () => {
    const cardPayload = ImageComposeJobPayloadSchema.parse({
      kind: "quote_card",
      ownerUserId: UUID_A,
      taskId: UUID_B,
      slotId: UUID_C,
      expectedQuoteVersion: 2,
      config: QuoteCardRenderConfigSchema.parse({ title: "贵阳厨卫局改报价" }),
    });
    expect(cardPayload.kind).toBe("quote_card");
    if (cardPayload.kind === "quote_card") {
      expect(cardPayload.config.width).toBe(1080);
      expect(cardPayload.config.height).toBe(1440);
    }

    const editReq = SubmitQuoteEditRequestSchema.parse({
      sourceAssetId: UUID_A,
      modelName: "gpt-image-1",
      regions: [
        {
          id: "r1",
          label: "水电改造",
          x: 0.05,
          y: 0.3,
          width: 0.9,
          height: 0.08,
          targetText: "48 元/米",
        },
      ],
    });
    expect(editReq.forceNewAttempt).toBe(false);
    expect(editReq.regions).toHaveLength(1);
  });
});
