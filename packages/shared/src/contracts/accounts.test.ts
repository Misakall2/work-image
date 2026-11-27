import { describe, expect, it } from "vitest";
import { CreateAccountRequestSchema, ListAccountsQuerySchema, QuotePresetSchema } from "./accounts.js";

describe("account contracts (P1B-01)", () => {
  it("preserves leading zeros in platformAccountCode as exact text and normalizes blank optional fields", () => {
    const parsed = CreateAccountRequestSchema.parse({
      platform: "xhs",
      platformAccountCode: " 0095271234 ",
      nickname: "贵阳老王瓦工",
      profileUrl: "",
      city: "贵阳",
      tradeRole: "瓦工",
      defaultQuotePresets: [{ itemName: "卫生间贴砖", unit: "元/平" }],
    });

    expect(parsed.platformAccountCode).toBe("0095271234");
    expect(parsed.profileUrl).toBeNull();
    expect(parsed.isMyPostingAccount).toBe(false);
    expect(parsed.teamAdvantages).toEqual([]);
  });

  it("rejects empty platformAccountCode, empty nickname, and invalid profileUrl", () => {
    expect(
      CreateAccountRequestSchema.safeParse({
        platform: "xhs",
        platformAccountCode: "   ",
        nickname: "老王",
      }).success,
    ).toBe(false);

    expect(
      CreateAccountRequestSchema.safeParse({
        platform: "xhs",
        platformAccountCode: "123456",
        nickname: "老王",
        profileUrl: "not-a-url",
      }).success,
    ).toBe(false);
  });

  it("strips unknown amount fields on QuotePreset and coerces list query filters", () => {
    const preset = QuotePresetSchema.parse({
      itemName: "防水涂刷",
      unit: "元/平",
      amount: 999,
    } as unknown);
    expect(preset).toEqual({ itemName: "防水涂刷", unit: "元/平" });

    const query = ListAccountsQuerySchema.parse({
      page: "1",
      pageSize: "25",
      platform: "xhs",
      isMyPostingAccount: "true",
      q: "老王",
    });
    expect(query).toEqual({
      page: 1,
      pageSize: 25,
      platform: "xhs",
      isMyPostingAccount: true,
      q: "老王",
    });
  });
});
