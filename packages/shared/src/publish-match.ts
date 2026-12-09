/**
 * Multi-version missed-publish matching engine (PRD §3.6 & Tech Spec §2.3).
 * Matches every `was_ever_claimable` historical Release (V1, V2, ...) independently against
 * unbound platform posts on the SAME account using strict post-approval timing + title/body similarity.
 */

export interface PublishMatchReleaseInput {
  id: string;
  taskId: string;
  releaseNo: number;
  titleSnapshot: string;
  bodySnapshot: string;
  approvedAt: string | Date;
  approvedDateBj: string;
}

export interface PublishMatchPostInput {
  id: string;
  platformPostId: string;
  title: string;
  body: string | null;
  publishedAt: string | Date | null;
  publishedDateBj: string | null;
}

export interface PublishMatchScoreOptions {
  /** Minimum combined similarity score (0..1) to emit a pending match candidate. Default 0.40. */
  minScore?: number;
  /** Maximum pre-approval clock skew allowed in ms. Default 5 minutes (300_000ms). */
  clockSkewToleranceMs?: number;
}

export interface PublishMatchScoreResult {
  matched: boolean;
  timeEligible: boolean;
  similarityScore: number;
  titleScore: number;
  bodyScore: number | null;
  reason: "matched" | "published_before_release" | "missing_publish_time" | "below_threshold";
}

const DEFAULT_MIN_SCORE = 0.4;
const DEFAULT_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Normalize Chinese/ASCII post title or body for similarity comparison:
 * strips `#hashtag` tokens, whitespace, and punctuation.
 */
export function normalizeForPublishMatch(text: string): string {
  return text
    .replace(/#[^\s#]+/g, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase()
    .trim();
}

/**
 * Character bigram multiset Dice similarity in [0, 1].
 */
export function computeBigramDiceSimilarity(rawA: string, rawB: string): number {
  const a = normalizeForPublishMatch(rawA);
  const b = normalizeForPublishMatch(rawB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : 0;
  }

  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }

  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const remaining = counts.get(bg) ?? 0;
    if (remaining > 0) {
      overlap += 1;
      counts.set(bg, remaining - 1);
    }
  }

  const totalBigrams = a.length - 1 + (b.length - 1);
  return totalBigrams > 0 ? (2 * overlap) / totalBigrams : 0;
}

function toMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Strictly enforce that the platform post was published AFTER this specific Release was approved
 * (PRD §3.6.6 / §7.1: a post published after V1 but before V2 matches V1, NEVER V2).
 */
export function checkPostPublishedAfterRelease(params: {
  releaseApprovedAt: string | Date;
  releaseApprovedDateBj: string;
  postPublishedAt: string | Date | null;
  postPublishedDateBj: string | null;
  clockSkewToleranceMs?: number;
}): { eligible: boolean; reason: "ok" | "published_before_release" | "missing_publish_time" } {
  const tolerance = params.clockSkewToleranceMs ?? DEFAULT_CLOCK_SKEW_MS;

  if (params.postPublishedAt !== null) {
    const postMs = toMs(params.postPublishedAt);
    const approvedMs = toMs(params.releaseApprovedAt);
    if (Number.isNaN(postMs) || Number.isNaN(approvedMs)) {
      return { eligible: false, reason: "missing_publish_time" };
    }
    if (postMs + tolerance < approvedMs) {
      return { eligible: false, reason: "published_before_release" };
    }
    return { eligible: true, reason: "ok" };
  }

  if (params.postPublishedDateBj !== null) {
    if (params.postPublishedDateBj < params.releaseApprovedDateBj) {
      return { eligible: false, reason: "published_before_release" };
    }
    return { eligible: true, reason: "ok" };
  }

  return { eligible: false, reason: "missing_publish_time" };
}

/**
 * Score how likely `post` is the platform publication of `release`.
 */
export function scorePublishReleaseMatch(
  release: PublishMatchReleaseInput,
  post: PublishMatchPostInput,
  options?: PublishMatchScoreOptions,
): PublishMatchScoreResult {
  const minScore = options?.minScore ?? DEFAULT_MIN_SCORE;
  const timeCheck = checkPostPublishedAfterRelease({
    releaseApprovedAt: release.approvedAt,
    releaseApprovedDateBj: release.approvedDateBj,
    postPublishedAt: post.publishedAt,
    postPublishedDateBj: post.publishedDateBj,
    clockSkewToleranceMs: options?.clockSkewToleranceMs,
  });

  if (!timeCheck.eligible) {
    return {
      matched: false,
      timeEligible: false,
      similarityScore: 0,
      titleScore: 0,
      bodyScore: null,
      reason: timeCheck.reason === "missing_publish_time" ? "missing_publish_time" : "published_before_release",
    };
  }

  const normRelTitle = normalizeForPublishMatch(release.titleSnapshot);
  const normPostTitle = normalizeForPublishMatch(post.title);
  let titleScore = computeBigramDiceSimilarity(normRelTitle, normPostTitle);
  if (normRelTitle.length >= 6 && normPostTitle.length >= 6) {
    if (normRelTitle.includes(normPostTitle) || normPostTitle.includes(normRelTitle)) {
      titleScore = Math.max(titleScore, 0.85);
    }
  }
  titleScore = Number(titleScore.toFixed(4));

  const normRelBody = normalizeForPublishMatch(release.bodySnapshot);
  const normPostBody = post.body ? normalizeForPublishMatch(post.body) : "";
  const hasComparableBody = normRelBody.length >= 10 && normPostBody.length >= 10;

  let bodyScore: number | null = null;
  let similarityScore: number;

  if (hasComparableBody) {
    bodyScore = Number(computeBigramDiceSimilarity(normRelBody, normPostBody).toFixed(4));
    similarityScore = Number((0.45 * titleScore + 0.55 * bodyScore).toFixed(4));
  } else {
    // Missing-body fallback: rely on title similarity with slightly stricter floor (>= 0.45)
    similarityScore = Number(Math.min(0.95, titleScore).toFixed(4));
    const effectiveMin = Math.max(minScore, 0.45);
    return {
      matched: similarityScore >= effectiveMin,
      timeEligible: true,
      similarityScore,
      titleScore,
      bodyScore: null,
      reason: similarityScore >= effectiveMin ? "matched" : "below_threshold",
    };
  }

  const matched = similarityScore >= minScore;
  return {
    matched,
    timeEligible: true,
    similarityScore,
    titleScore,
    bodyScore,
    reason: matched ? "matched" : "below_threshold",
  };
}
