import { describe, expect, it } from "vitest";
import {
  ConfirmPublishRequestSchema,
  UpdatePublishRecordRequestSchema,
} from "./publish-records.js";

describe("publish-records contracts (P1D-04)", () => {
  it("normalizes empty strings to null and validates URL/ISO datetime on ConfirmPublishRequestSchema", () => {
    const minimal = ConfirmPublishRequestSchema.parse({
      platformPostUrl: "",
      platformPostId: "   ",
      platformPublishedAt: "",
    });
    expect(minimal.platformPostUrl).toBeNull();
    expect(minimal.platformPostId).toBeNull();
    expect(minimal.platformPublishedAt).toBeNull();
    expect(minimal.newerActiveReleaseAction).toBe("keep_active");

    const invalidUrl = ConfirmPublishRequestSchema.safeParse({
      platformPostUrl: "not-a-url",
    });
    expect(invalidUrl.success).toBe(false);

    const validFull = ConfirmPublishRequestSchema.parse({
      platformPostUrl: "https://www.xiaohongshu.com/explore/67890abcdef1234567890abc",
      platformPublishedAt: "2026-12-06T09:15:00+08:00",
      newerActiveReleaseAction: "supersede_and_complete",
    });
    expect(validFull.newerActiveReleaseAction).toBe("supersede_and_complete");
  });

  it("validates UpdatePublishRecordRequestSchema backfill fields", () => {
    const ok = UpdatePublishRecordRequestSchema.safeParse({
      platformPostUrl: "https://www.xiaohongshu.com/discovery/item/66aabbcc1122334455667788",
      platformPostId: "66aabbcc1122334455667788",
    });
    expect(ok.success).toBe(true);

    const badDate = UpdatePublishRecordRequestSchema.safeParse({
      platformPublishedAt: "not-a-date",
    });
    expect(badDate.success).toBe(false);
  });
});
