import { describe, expect, it } from "vitest";
import {
  CreateRiskWordRuleVersionRequestSchema,
  RunBuiltinCheckRequestSchema,
  UpdateCheckOverridesRequestSchema,
} from "./checks.js";

describe("copy check & risk-word rule contracts (P1C-01)", () => {
  it("allows empty initial risk-word rule list and rejects case-insensitive duplicate words", () => {
    const empty = CreateRiskWordRuleVersionRequestSchema.parse({ items: [] });
    expect(empty.items).toEqual([]);

    const valid = CreateRiskWordRuleVersionRequestSchema.parse({
      items: [
        { word: " 全贵阳最低价 ", severity: "must_fix", reason: "绝对化价格承诺" },
        { word: "漏水", severity: "context_warn", reason: "需结合上下文核对", suggestion: "" },
      ],
    });
    expect(valid.items[0]?.word).toBe("全贵阳最低价");
    expect(valid.items[1]?.suggestion).toBeUndefined();

    const dup = CreateRiskWordRuleVersionRequestSchema.safeParse({
      items: [
        { word: "Top1", severity: "must_fix", reason: "绝对化" },
        { word: "top1", severity: "context_warn", reason: "重复" },
      ],
    });
    expect(dup.success).toBe(false);
  });

  it("applies default 900 char limit and rejects empty overrides", () => {
    expect(RunBuiltinCheckRequestSchema.parse({}).charLimit).toBe(900);
    expect(UpdateCheckOverridesRequestSchema.safeParse({ overrides: {} }).success).toBe(false);
  });
});
