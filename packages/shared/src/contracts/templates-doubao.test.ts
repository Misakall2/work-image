import { describe, expect, it } from "vitest";
import {
  BatchParseDoubaoRequestSchema,
  BatchPrepareDoubaoRequestSchema,
  ImportDoubaoCopyRequestSchema,
} from "./doubao.js";
import {
  CreateTemplateRequestSchema,
  DEFAULT_WRITING_TEMPLATE_BODY,
  ListTemplatesQuerySchema,
} from "./templates.js";

const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";

describe("templates & Doubao handoff contracts (P1B-04)", () => {
  it("applies defaults on CreateTemplateRequest and includes PRD starter placeholders", () => {
    const parsed = CreateTemplateRequestSchema.parse({
      name: "  贵阳工长标准写稿模板  ",
      contentBody: DEFAULT_WRITING_TEMPLATE_BODY,
    });
    expect(parsed.kind).toBe("writing");
    expect(parsed.isGlobal).toBe(true);
    expect(parsed.dependencyStatus).toBe("ready");
    expect(parsed.name).toBe("贵阳工长标准写稿模板");
    expect(parsed.contentBody).toContain("{{city}}");
    expect(parsed.contentBody).toContain("{{reference_body}}");
  });

  it("validates ListTemplatesQuery and rejects empty import fields", () => {
    const query = ListTemplatesQuerySchema.parse({
      kind: "writing",
      accountId: SAMPLE_UUID,
      q: "工长",
    });
    expect(query.kind).toBe("writing");
    expect(query.accountId).toBe(SAMPLE_UUID);

    expect(
      ImportDoubaoCopyRequestSchema.safeParse({
        expectedRevision: 1,
        title: "   ",
        body: "有效正文",
      }).success,
    ).toBe(false);

    expect(
      BatchPrepareDoubaoRequestSchema.safeParse({
        taskIds: [],
      }).success,
    ).toBe(false);

    expect(
      BatchParseDoubaoRequestSchema.safeParse({
        taskIds: [SAMPLE_UUID],
        rawOutput: "   ",
      }).success,
    ).toBe(false);
  });
});
