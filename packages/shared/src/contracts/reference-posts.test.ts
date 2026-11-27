import { describe, expect, it } from "vitest";
import {
  CreateReferencePostRequestSchema,
  CreateReferencePostRevisionRequestSchema,
  ListReferencePostsQuerySchema,
} from "./reference-posts.js";

const SAMPLE_ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

describe("reference post contracts (P1B-02)", () => {
  it("normalizes blank optional body, url, platformPostId, and publishedAt on manual creation", () => {
    const parsed = CreateReferencePostRequestSchema.parse({
      accountId: SAMPLE_ACCOUNT_ID,
      platformPostId: "   ",
      url: "",
      title: "  贵阳老房卫生间改造避坑实录  ",
      body: "   ",
      publishedAt: "",
    });

    expect(parsed.accountId).toBe(SAMPLE_ACCOUNT_ID);
    expect(parsed.platformPostId).toBeNull();
    expect(parsed.url).toBeNull();
    expect(parsed.title).toBe("贵阳老房卫生间改造避坑实录");
    expect(parsed.body).toBeNull();
    expect(parsed.publishedAt).toBeNull();
  });

  it("accepts ISO datetime with Beijing +08:00 offset and preserves explicit platformPostId text", () => {
    const parsed = CreateReferencePostRequestSchema.parse({
      accountId: SAMPLE_ACCOUNT_ID,
      platformPostId: " 00067a8b9c ",
      url: "https://www.xiaohongshu.com/explore/00067a8b9c",
      title: "瓦工贴砖空鼓自查",
      body: "今天在观山湖工地验收卫生间墙砖...",
      publishedAt: "2026-11-27T01:30:00+08:00",
    });

    expect(parsed.platformPostId).toBe("00067a8b9c");
    expect(parsed.body).toBe("今天在观山湖工地验收卫生间墙砖...");
    expect(parsed.publishedAt).toBe("2026-11-27T01:30:00+08:00");
  });

  it("rejects empty body on revision creation and invalid url/title on post creation", () => {
    expect(
      CreateReferencePostRevisionRequestSchema.safeParse({
        body: "   ",
      }).success,
    ).toBe(false);

    expect(
      CreateReferencePostRequestSchema.safeParse({
        accountId: SAMPLE_ACCOUNT_ID,
        title: "  ",
      }).success,
    ).toBe(false);

    expect(
      CreateReferencePostRequestSchema.safeParse({
        accountId: SAMPLE_ACCOUNT_ID,
        title: "有效标题",
        url: "not-a-valid-url",
      }).success,
    ).toBe(false);
  });

  it("coerces list filters cleanly", () => {
    const query = ListReferencePostsQuerySchema.parse({
      page: "2",
      pageSize: "30",
      platform: "xhs",
      accountId: SAMPLE_ACCOUNT_ID,
      bodyFetchStatus: "missing",
      sourceType: "manual",
      q: "贴砖",
    });

    expect(query).toEqual({
      page: 2,
      pageSize: 30,
      platform: "xhs",
      accountId: SAMPLE_ACCOUNT_ID,
      bodyFetchStatus: "missing",
      sourceType: "manual",
      q: "贴砖",
    });
  });
});
