import type { PatrolPostItem } from "@work-image/shared";
import { describe, expect, it } from "vitest";
import { evaluatePatrolAccountOutcome, parsePatrolPublishedAt } from "./coverage.js";

function makePost(overrides: Partial<PatrolPostItem> = {}): PatrolPostItem {
  return {
    platformPostId: "post_001",
    url: "https://www.xiaohongshu.com/explore/post_001",
    title: { status: "ok", value: "老房卫生间改造" },
    body: { status: "ok", value: "完整正文内容" },
    publishedAt: { status: "ok", value: "2026-12-07T15:50:00.000Z" },
    observedAt: "2026-12-08T01:00:00.000Z",
    likesCount: { status: "ok", value: 12 },
    commentsCount: { status: "ok", value: 0 },
    ...overrides,
  };
}

describe("patrol coverage evaluator (P2B-01 Spec §2.1)", () => {
  it("marks completed account with measured 0 likes + null_unknown comments & missing body as VALID (body decoupled)", () => {
    const outcome = evaluatePatrolAccountOutcome({
      fetchStatus: "completed",
      isEmptyVerified: false,
      posts: [
        makePost({
          body: { status: "null_unknown" },
          likesCount: { status: "ok", value: 0 },
          commentsCount: { status: "null_unknown" },
        }),
      ],
    });

    expect(outcome.status).toBe("valid");
    expect(outcome.missingFields).toEqual([]);
    expect(outcome.bodyAvailableCount).toBe(0);
    expect(outcome.bodyMissingCount).toBe(1);
  });

  it("treats verified empty list (isEmptyVerified=true) as VALID, and unverified empty list as PARTIAL", () => {
    const verifiedEmpty = evaluatePatrolAccountOutcome({
      fetchStatus: "completed",
      isEmptyVerified: true,
      posts: [],
    });
    expect(verifiedEmpty.status).toBe("valid");
    expect(verifiedEmpty.isEmptyVerified).toBe(true);

    const unverifiedEmpty = evaluatePatrolAccountOutcome({
      fetchStatus: "completed",
      isEmptyVerified: false,
      posts: [],
    });
    expect(unverifiedEmpty.status).toBe("partial");
    expect(unverifiedEmpty.missingFields).toContain("empty_list_unverified");
  });

  it("marks partial_pages, missing platformPostId, missing publishedAt, or both metrics unknown as PARTIAL with missingFields", () => {
    const partialPages = evaluatePatrolAccountOutcome({
      fetchStatus: "partial_pages",
      isEmptyVerified: false,
      posts: [makePost()],
    });
    expect(partialPages.status).toBe("partial");
    expect(partialPages.missingFields).toContain("partial_pages");

    const missingFieldsCase = evaluatePatrolAccountOutcome({
      fetchStatus: "completed",
      isEmptyVerified: false,
      posts: [
        makePost({
          platformPostId: null,
          publishedAt: { status: "null_unknown" },
          likesCount: { status: "null_unknown" },
          commentsCount: { status: "error", code: "PARSE_ERR" },
        }),
      ],
    });
    expect(missingFieldsCase.status).toBe("partial");
    expect(missingFieldsCase.missingFields).toEqual(
      expect.arrayContaining(["platform_post_id", "published_at", "metrics_both_missing"]),
    );
  });

  it("marks failed fetch cleanly as FAILED with errorCode", () => {
    const failed = evaluatePatrolAccountOutcome({
      fetchStatus: "failed",
      isEmptyVerified: false,
      posts: [],
      errorCode: "UPSTREAM_RATE_LIMITED",
    });
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("UPSTREAM_RATE_LIMITED");
  });

  it("parses both full ISO timestamps (converting to Asia/Shanghai date) and YYYY-MM-DD dates", () => {
    // 2026-12-07T15:50:00Z = 2026-12-07 23:50 Beijing time
    const isoParsed = parsePatrolPublishedAt("2026-12-07T15:50:00.000Z");
    expect(isoParsed.valid).toBe(true);
    expect(isoParsed.publishedDateBj).toBe("2026-12-07");
    expect(isoParsed.publishedAt).toBeInstanceOf(Date);

    // 2026-12-07T16:10:00Z = 2026-12-08 00:10 Beijing time
    const nextDayIso = parsePatrolPublishedAt("2026-12-07T16:10:00.000Z");
    expect(nextDayIso.publishedDateBj).toBe("2026-12-08");

    const dateOnly = parsePatrolPublishedAt("2026-12-07");
    expect(dateOnly.valid).toBe(true);
    expect(dateOnly.publishedDateBj).toBe("2026-12-07");
    expect(dateOnly.publishedAt).toBeNull();
  });
});
