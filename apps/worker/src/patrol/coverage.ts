import { type PatrolAccountStatus, type PatrolPostItem, formatBeijingDate } from "@work-image/shared";
import type { FetchAccountPostsResult } from "./adapter.js";

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ParsedPublishedDate {
  publishedAt: Date | null;
  publishedDateBj: string | null;
  valid: boolean;
}

export function parsePatrolPublishedAt(raw: string): ParsedPublishedDate {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { publishedAt: null, publishedDateBj: null, valid: false };
  }
  if (ISO_DATE_ONLY_RE.test(trimmed)) {
    const probe = new Date(`${trimmed}T00:00:00+08:00`);
    if (Number.isNaN(probe.getTime()) || formatBeijingDate(probe) !== trimmed) {
      return { publishedAt: null, publishedDateBj: null, valid: false };
    }
    return {
      publishedAt: null,
      publishedDateBj: trimmed,
      valid: true,
    };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { publishedAt: null, publishedDateBj: null, valid: false };
  }
  return {
    publishedAt: parsed,
    publishedDateBj: formatBeijingDate(parsed),
    valid: true,
  };
}

export interface EvaluatedPatrolAccountOutcome {
  status: Exclude<PatrolAccountStatus, "pending_profile">;
  isEmptyVerified: boolean;
  postsSeen: number;
  missingFields: string[];
  errorCode: string | null;
  bodyAvailableCount: number;
  bodyMissingCount: number;
}

function isValidObservedAt(observedAt: string | null | undefined): boolean {
  if (!observedAt || !observedAt.trim()) return false;
  const d = new Date(observedAt);
  return !Number.isNaN(d.getTime());
}

/**
 * Pure coverage classification strictly implementing Tech Spec §2.1 Table B:
 * - `failed`: fetchStatus === "failed"
 * - `valid`: fetchStatus === "completed" AND either:
 *     (a) posts.length === 0 && isEmptyVerified === true, OR
 *     (b) every post has non-empty platformPostId, valid publishedAt (status="ok"),
 *         valid observedAt, and at least one metric (likesCount.status="ok" || commentsCount.status="ok";
 *         measured 0 is valid!).
 *   NOTE: body.status !== "ok" does NOT demote the account from valid to partial;
 *   body readability is decoupled and tracked separately.
 * - `partial`: partial_pages, unverified empty list, or any post missing required fields.
 */
export function evaluatePatrolAccountOutcome(
  result: FetchAccountPostsResult,
): EvaluatedPatrolAccountOutcome {
  if (result.fetchStatus === "failed") {
    return {
      status: "failed",
      isEmptyVerified: false,
      postsSeen: 0,
      missingFields: [],
      errorCode: result.errorCode ?? "PATROL_FETCH_FAILED",
      bodyAvailableCount: 0,
      bodyMissingCount: 0,
    };
  }

  const missingSet = new Set<string>();
  if (result.fetchStatus === "partial_pages") {
    missingSet.add("partial_pages");
  }

  if (result.posts.length === 0) {
    if (result.fetchStatus === "completed" && result.isEmptyVerified) {
      return {
        status: "valid",
        isEmptyVerified: true,
        postsSeen: 0,
        missingFields: [],
        errorCode: null,
        bodyAvailableCount: 0,
        bodyMissingCount: 0,
      };
    }

    missingSet.add("empty_list_unverified");
    return {
      status: "partial",
      isEmptyVerified: false,
      postsSeen: 0,
      missingFields: Array.from(missingSet),
      errorCode: result.errorCode ?? null,
      bodyAvailableCount: 0,
      bodyMissingCount: 0,
    };
  }

  let bodyAvailableCount = 0;
  let bodyMissingCount = 0;

  for (const post of result.posts) {
    inspectPostRequiredFields(post, missingSet);
    if (post.body.status === "ok" && post.body.value.trim().length > 0) {
      bodyAvailableCount += 1;
    } else {
      bodyMissingCount += 1;
    }
  }

  const missingFields = Array.from(missingSet);
  const status: "valid" | "partial" =
    result.fetchStatus === "completed" && missingFields.length === 0 ? "valid" : "partial";

  return {
    status,
    isEmptyVerified: false,
    postsSeen: result.posts.length,
    missingFields,
    errorCode: result.errorCode ?? null,
    bodyAvailableCount,
    bodyMissingCount,
  };
}

function inspectPostRequiredFields(post: PatrolPostItem, missingSet: Set<string>): void {
  if (!post.platformPostId || post.platformPostId.trim().length === 0) {
    missingSet.add("platform_post_id");
  }
  if (post.publishedAt.status !== "ok" || !parsePatrolPublishedAt(post.publishedAt.value).valid) {
    missingSet.add("published_at");
  }
  if (!isValidObservedAt(post.observedAt)) {
    missingSet.add("observed_at");
  }
  const hasLikes = post.likesCount.status === "ok";
  const hasComments = post.commentsCount.status === "ok";
  if (!hasLikes && !hasComments) {
    missingSet.add("metrics_both_missing");
  }
}
