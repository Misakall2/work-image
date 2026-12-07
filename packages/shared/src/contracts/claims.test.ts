import { describe, expect, it } from "vitest";
import {
  ConfirmDailyPriceRequestSchema,
  ReleaseClaimCheckResponseSchema,
} from "./claims.js";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

describe("claims contracts (P1D-02)", () => {
  it("enforces confirmPriceStillValid: true on ConfirmDailyPriceRequestSchema", () => {
    expect(
      ConfirmDailyPriceRequestSchema.safeParse({
        expectedQuoteVersion: 2,
        confirmPriceStillValid: true,
      }).success,
    ).toBe(true);

    expect(
      ConfirmDailyPriceRequestSchema.safeParse({
        expectedQuoteVersion: 2,
        confirmPriceStillValid: false,
      }).success,
    ).toBe(false);
  });

  it("parses ReleaseClaimCheckResponseSchema with dailyPriceConfirmation", () => {
    const parsed = ReleaseClaimCheckResponseSchema.parse({
      requestId: "req-1",
      claimable: true,
      todayDateBj: "2026-12-06",
      releaseId: UUID_A,
      taskId: UUID_B,
      releaseNo: 1,
      approvedDateBj: "2026-12-05",
      hasPrice: true,
      quoteVersion: 3,
      accountNickname: "贵阳工长老周",
      accountPlatformCode: "xhs_gy_01",
      platform: "xhs",
      dailyPriceConfirmation: {
        id: UUID_C,
        releaseId: UUID_A,
        confirmDateBj: "2026-12-06",
        confirmedByDeviceId: UUID_B,
        confirmedAt: "2026-12-06T01:00:00.000Z",
      },
    });
    expect(parsed.claimable).toBe(true);
    expect(parsed.dailyPriceConfirmation?.confirmDateBj).toBe("2026-12-06");
  });
});
