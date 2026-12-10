import { describe, expect, it } from "vitest";
import { CreateQuoteItemRequestSchema, UpdateQuoteItemRequestSchema } from "./quotes.js";

describe("quote & quote-version contracts (P1C-02)", () => {
  it("defaults missing or blank amount to null and formats valid non-negative decimals", () => {
    const emptyAmount = CreateQuoteItemRequestSchema.parse({
      itemName: "卫生间贴砖",
      unit: "元/平",
      amount: "",
      scopeNote: "  不含主材  ",
    });
    expect(emptyAmount.amount).toBeNull();
    expect(emptyAmount.scopeNote).toBe("不含主材");

    const numericAmount = CreateQuoteItemRequestSchema.parse({
      itemName: "防水涂刷",
      unit: "元/平",
      amount: 68.5,
    });
    expect(numericAmount.amount).toBe("68.5");

    const strAmount = UpdateQuoteItemRequestSchema.parse({
      amount: "120.00",
    });
    expect(strAmount.amount).toBe("120.00");
  });

  it("rejects negative amounts, >2 decimal places, and non-numeric strings", () => {
    expect(
      CreateQuoteItemRequestSchema.safeParse({
        itemName: "贴砖",
        unit: "元/平",
        amount: -10,
      }).success,
    ).toBe(false);

    expect(
      CreateQuoteItemRequestSchema.safeParse({
        itemName: "贴砖",
        unit: "元/平",
        amount: "12.345",
      }).success,
    ).toBe(false);

    expect(
      CreateQuoteItemRequestSchema.safeParse({
        itemName: "贴砖",
        unit: "元/平",
        amount: "大约两百",
      }).success,
    ).toBe(false);
  });
});
