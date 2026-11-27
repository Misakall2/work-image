import { describe, expect, it } from "vitest";
import {
  CreateTaskRequestSchema,
  ListTasksQuerySchema,
  SaveTaskDraftRequestSchema,
} from "./tasks.js";

const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_UUID_2 = "22222222-2222-4222-8222-222222222222";

describe("task & draft contracts (P1B-03)", () => {
  it("applies defaults and rejects referencePostRevisionId without referencePostId", () => {
    const valid = CreateTaskRequestSchema.parse({
      accountId: SAMPLE_UUID,
      topicAngle: "  老房卫生间砸墙贴砖  ",
      openingHook: "",
    });
    expect(valid.imageMode).toBe("before_after");
    expect(valid.topicAngle).toBe("老房卫生间砸墙贴砖");
    expect(valid.openingHook).toBeNull();
    expect(valid.confirmedFacts).toEqual([]);

    const invalid = CreateTaskRequestSchema.safeParse({
      accountId: SAMPLE_UUID,
      referencePostRevisionId: SAMPLE_UUID_2,
    });
    expect(invalid.success).toBe(false);
  });

  it("validates SaveTaskDraftRequest expectedRevision and trims hashtags", () => {
    const parsed = SaveTaskDraftRequestSchema.parse({
      expectedRevision: 2,
      title: "贵阳瓦工卫生间改造日记",
      body: "今天进场先测原始墙面空鼓...",
      hashtags: [" 贵阳装修 ", "老房改造"],
    });
    expect(parsed.expectedRevision).toBe(2);
    expect(parsed.hashtags).toEqual(["贵阳装修", "老房改造"]);

    expect(
      SaveTaskDraftRequestSchema.safeParse({
        expectedRevision: 0,
        title: "标题",
        body: "正文",
      }).success,
    ).toBe(false);
  });

  it("coerces ListTasksQuery filters cleanly", () => {
    const query = ListTasksQuerySchema.parse({
      page: "1",
      pageSize: "25",
      platform: "douyin",
      workStatus: "editing",
      referencePostId: SAMPLE_UUID,
      q: "卫生间",
    });
    expect(query).toEqual({
      page: 1,
      pageSize: 25,
      platform: "douyin",
      workStatus: "editing",
      referencePostId: SAMPLE_UUID,
      q: "卫生间",
    });
  });
});
