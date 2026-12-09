/**
 * Reproducible recommendation & old-post reflow baseline engine (Tech Spec §2.6 & PRD §3.3 / §7.1).
 * Pure functions with zero I/O so both API, Worker, and unit tests share exact deterministic behavior.
 */

export interface MetricSnapshotInput {
  id: string;
  postId: string;
  observedAt: string | Date;
  observationAttemptNo: number;
  dayAge: number | null;
  likesCount: number | null;
  commentsCount: number | null;
}

export interface CommentForDeltaInput {
  id: string;
  platformCommentId: string | null;
  isTraceable: boolean;
  authorName: string | null;
  content: string;
  commentedAt: string | Date | null;
  isInquiryDetected: boolean;
}

export interface SameDayAgeBaselineOptions {
  minPeerSamples?: number;
  ratioThreshold?: number;
  minCommentAbsoluteDelta?: number;
}

export interface MetricComparisonDetail {
  actualValue: number | null;
  peerSampleCount: number;
  peerMedian: number | null;
  ratioToMedian: number | null;
  deltaFromMedian: number | null;
  triggered: boolean;
}

export type RecentCandidateTier = "above_normal" | "worth_watching";

export interface SameDayAgeEvaluation {
  dayAge: number | null;
  tier: RecentCandidateTier;
  ratioThreshold: number;
  minPeerSamples: number;
  likes: MetricComparisonDetail;
  comments: MetricComparisonDetail;
  triggerReasons: Array<"likes_above_normal" | "comments_above_normal">;
}

export interface OldPostReflowThresholds {
  minLikesDelta?: number;
  minCommentsDelta?: number;
  minTraceableNewInquiries?: number;
}

export type OldPostReflowReason = "likes_delta" | "comments_delta" | "new_inquiry_comment";

export interface OldPostDeltaEvaluation {
  baselineType: "human_read" | "initial_ingest";
  baselineSnapshotId: string;
  baselineObservedAt: string;
  latestSnapshotId: string;
  latestObservedAt: string;
  elapsedHoursSinceBaseline: number;
  baselineLikes: number | null;
  latestLikes: number | null;
  likesDelta: number | null;
  baselineComments: number | null;
  latestComments: number | null;
  commentsDelta: number | null;
  traceableNewInquiryCount: number;
  traceableNewInquiryIds: string[];
  shouldReflow: boolean;
  triggerReasons: OldPostReflowReason[];
}

const INQUIRY_PATTERNS: RegExp[] = [
  /多少钱/,
  /怎么收费/,
  /怎么算/,
  /报价/,
  /报个价/,
  /工价/,
  /一平(?:米|方)?多少/,
  /私信/,
  /怎么联系/,
  /联系方式/,
  /求联系/,
  /留个联系/,
  /能做吗/,
  /接不接/,
  /接单吗/,
  /接单/,
  /上门量房/,
  /量房/,
  /约师傅/,
  /求师傅/,
  /预算多少/,
  /发我(?:一下)?价格/,
  /想找你(?:装|做|贴)/,
  /可以做吗/,
];

/**
 * Detect explicit renovation inquiry / order intent from a public comment.
 */
export function detectInquiryComment(content: string): boolean {
  const normalized = content.trim();
  if (!normalized) return false;
  return INQUIRY_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface NormalizedPatrolComment {
  platformCommentId: string | null;
  authorName: string | null;
  content: string;
  commentedAt: Date | null;
  isTraceable: boolean;
  isInquiryDetected: boolean;
}

/**
 * Normalize an incoming comment item for storage and deduplication.
 * `isTraceable` is true ONLY when both `platformCommentId` and a valid `commentedAt` exist (Tech Spec §2.6).
 */
export function normalizePatrolComment(input: {
  platformCommentId: string | null;
  authorName: string | null;
  content: string;
  commentedAt: string | Date | null;
}): NormalizedPatrolComment {
  const platformCommentId =
    typeof input.platformCommentId === "string" && input.platformCommentId.trim().length > 0
      ? input.platformCommentId.trim()
      : null;
  const authorName =
    typeof input.authorName === "string" && input.authorName.trim().length > 0
      ? input.authorName.trim()
      : null;
  const content = input.content.trim();
  let commentedAt: Date | null = null;
  if (input.commentedAt !== null && input.commentedAt !== undefined) {
    const parsed = input.commentedAt instanceof Date ? input.commentedAt : new Date(input.commentedAt);
    if (!Number.isNaN(parsed.getTime())) {
      commentedAt = parsed;
    }
  }
  const isTraceable = Boolean(platformCommentId && commentedAt);
  const isInquiryDetected = detectInquiryComment(content);

  return {
    platformCommentId,
    authorName,
    content,
    commentedAt,
    isTraceable,
    isInquiryDetected,
  };
}

/**
 * Stable deduplication key for untraceable comments (where platform_comment_id IS NULL).
 */
export function buildUntraceableCommentKey(authorName: string | null, content: string): string {
  return `${authorName ?? ""}\u0000${content}`;
}

function toTimestampMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Deterministic ordering per Tech Spec §2.6:
 * `ORDER BY observed_at DESC, observation_attempt_no DESC, id DESC`
 */
export function compareSnapshotsNewestFirst(
  a: Pick<MetricSnapshotInput, "observedAt" | "observationAttemptNo" | "id">,
  b: Pick<MetricSnapshotInput, "observedAt" | "observationAttemptNo" | "id">,
): number {
  const timeDiff = toTimestampMs(b.observedAt) - toTimestampMs(a.observedAt);
  if (timeDiff !== 0) return timeDiff;
  const attemptDiff = b.observationAttemptNo - a.observationAttemptNo;
  if (attemptDiff !== 0) return attemptDiff;
  if (b.id > a.id) return 1;
  if (b.id < a.id) return -1;
  return 0;
}

/**
 * Select the single deterministic non-NULL observation for `(postId, dayAge, metric)`.
 * Strictly ignores neighboring dayAges and NULL values (preserving measured 0!).
 */
export function selectDeterministicDayAgeMetric(
  snapshots: MetricSnapshotInput[],
  postId: string,
  dayAge: number,
  metric: "likesCount" | "commentsCount",
): number | null {
  const matching = snapshots.filter(
    (s) => s.postId === postId && s.dayAge === dayAge && s[metric] !== null,
  );
  if (matching.length === 0) return null;
  matching.sort(compareSnapshotsNewestFirst);
  return matching[0]![metric];
}

/**
 * Exact statistical median supporting both odd and even sample counts.
 */
export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Evaluate a post against same-account peer posts at the EXACT same Beijing natural day age.
 * - Each peer post contributes at most 1 non-NULL sample per metric (likes & comments independent).
 * - Sample count < 5 => "worth_watching".
 * - Median === 0 => display actual value only, do NOT trigger ratio comparison.
 * - Likes >= ratio * M (default 1.5x) OR Comments >= ratio * M AND (Comments - M) >= 3 => "above_normal".
 */
export function evaluateSameDayAgeBaseline(params: {
  targetPostId: string;
  targetLatestSnapshot: MetricSnapshotInput | null;
  accountSnapshots: MetricSnapshotInput[];
  options?: SameDayAgeBaselineOptions;
}): SameDayAgeEvaluation {
  const minPeerSamples = params.options?.minPeerSamples ?? 5;
  const ratioThreshold = params.options?.ratioThreshold ?? 1.5;
  const minCommentAbsoluteDelta = params.options?.minCommentAbsoluteDelta ?? 3;

  const targetSnap = params.targetLatestSnapshot;
  const dayAge = targetSnap?.dayAge ?? null;

  // On the target card itself, if latest retry snapshot is NULL, honestly display null ("未知")!
  const targetLikes = targetSnap ? targetSnap.likesCount : null;
  const targetComments = targetSnap ? targetSnap.commentsCount : null;

  if (dayAge === null) {
    return {
      dayAge: null,
      tier: "worth_watching",
      ratioThreshold,
      minPeerSamples,
      likes: {
        actualValue: targetLikes,
        peerSampleCount: 0,
        peerMedian: null,
        ratioToMedian: null,
        deltaFromMedian: null,
        triggered: false,
      },
      comments: {
        actualValue: targetComments,
        peerSampleCount: 0,
        peerMedian: null,
        ratioToMedian: null,
        deltaFromMedian: null,
        triggered: false,
      },
      triggerReasons: [],
    };
  }

  const peerPostIds = Array.from(
    new Set(
      params.accountSnapshots
        .filter((s) => s.postId !== params.targetPostId && s.dayAge === dayAge)
        .map((s) => s.postId),
    ),
  );

  const peerLikesValues: number[] = [];
  const peerCommentsValues: number[] = [];

  for (const peerPostId of peerPostIds) {
    const likesVal = selectDeterministicDayAgeMetric(
      params.accountSnapshots,
      peerPostId,
      dayAge,
      "likesCount",
    );
    if (likesVal !== null) {
      peerLikesValues.push(likesVal);
    }

    const commentsVal = selectDeterministicDayAgeMetric(
      params.accountSnapshots,
      peerPostId,
      dayAge,
      "commentsCount",
    );
    if (commentsVal !== null) {
      peerCommentsValues.push(commentsVal);
    }
  }

  const likesMedian = peerLikesValues.length >= minPeerSamples ? computeMedian(peerLikesValues) : null;
  const commentsMedian =
    peerCommentsValues.length >= minPeerSamples ? computeMedian(peerCommentsValues) : null;

  const likesRatio =
    targetLikes !== null && likesMedian !== null && likesMedian > 0
      ? Number((targetLikes / likesMedian).toFixed(4))
      : null;
  const likesDelta =
    targetLikes !== null && likesMedian !== null
      ? Number((targetLikes - likesMedian).toFixed(4))
      : null;
  const likesTriggered =
    targetLikes !== null &&
    likesMedian !== null &&
    likesMedian > 0 &&
    targetLikes >= ratioThreshold * likesMedian;

  const commentsRatio =
    targetComments !== null && commentsMedian !== null && commentsMedian > 0
      ? Number((targetComments / commentsMedian).toFixed(4))
      : null;
  const commentsDelta =
    targetComments !== null && commentsMedian !== null
      ? Number((targetComments - commentsMedian).toFixed(4))
      : null;
  const commentsTriggered =
    targetComments !== null &&
    commentsMedian !== null &&
    commentsMedian > 0 &&
    targetComments >= ratioThreshold * commentsMedian &&
    targetComments - commentsMedian >= minCommentAbsoluteDelta;

  const triggerReasons: Array<"likes_above_normal" | "comments_above_normal"> = [];
  if (likesTriggered) triggerReasons.push("likes_above_normal");
  if (commentsTriggered) triggerReasons.push("comments_above_normal");

  return {
    dayAge,
    tier: triggerReasons.length > 0 ? "above_normal" : "worth_watching",
    ratioThreshold,
    minPeerSamples,
    likes: {
      actualValue: targetLikes,
      peerSampleCount: peerLikesValues.length,
      peerMedian: likesMedian,
      ratioToMedian: likesRatio,
      deltaFromMedian: likesDelta,
      triggered: likesTriggered,
    },
    comments: {
      actualValue: targetComments,
      peerSampleCount: peerCommentsValues.length,
      peerMedian: commentsMedian,
      ratioToMedian: commentsRatio,
      deltaFromMedian: commentsDelta,
      triggered: commentsTriggered,
    },
    triggerReasons,
  };
}

/**
 * Evaluate incremental growth of a post since its active baseline snapshot:
 * - If operator has viewed/dismissed the post: baseline = locked snapshot rendered at human read time.
 * - If never opened by operator: baseline = first_snapshot (initial ingest itself never triggers reflow).
 * - Either side NULL => delta is NULL (never treated as 0).
 * - Inquiry comments count ONLY when `isTraceable === true && platformCommentId !== null && commentedAt > baselineObservedAt`.
 */
export function evaluateOldPostDelta(params: {
  baselineType: "human_read" | "initial_ingest";
  baselineSnapshot: MetricSnapshotInput;
  latestSnapshot: MetricSnapshotInput;
  comments: CommentForDeltaInput[];
  thresholds?: OldPostReflowThresholds;
}): OldPostDeltaEvaluation {
  const minLikesDelta = params.thresholds?.minLikesDelta ?? 20;
  const minCommentsDelta = params.thresholds?.minCommentsDelta ?? 3;
  const minTraceableNewInquiries = params.thresholds?.minTraceableNewInquiries ?? 1;

  const baselineMs = toTimestampMs(params.baselineSnapshot.observedAt);
  const latestMs = toTimestampMs(params.latestSnapshot.observedAt);
  const elapsedHoursSinceBaseline = Math.max(0, Number(((latestMs - baselineMs) / 3_600_000).toFixed(2)));

  const isSameSnapshot = params.baselineSnapshot.id === params.latestSnapshot.id;

  const likesDelta = isSameSnapshot
    ? 0
    : params.latestSnapshot.likesCount !== null && params.baselineSnapshot.likesCount !== null
      ? params.latestSnapshot.likesCount - params.baselineSnapshot.likesCount
      : null;

  const commentsDelta = isSameSnapshot
    ? 0
    : params.latestSnapshot.commentsCount !== null && params.baselineSnapshot.commentsCount !== null
      ? params.latestSnapshot.commentsCount - params.baselineSnapshot.commentsCount
      : null;

  // First ingest itself NEVER produces new inquiry alerts or reflow triggers (PRD §3.3 / §7.1)
  const traceableNewInquiries = isSameSnapshot
    ? []
    : params.comments.filter((c) => {
        if (!c.isTraceable || !c.platformCommentId || !c.commentedAt || !c.isInquiryDetected) {
          return false;
        }
        return toTimestampMs(c.commentedAt) > baselineMs;
      });

  const triggerReasons: OldPostReflowReason[] = [];
  if (!isSameSnapshot) {
    if (likesDelta !== null && likesDelta >= minLikesDelta) {
      triggerReasons.push("likes_delta");
    }
    if (commentsDelta !== null && commentsDelta >= minCommentsDelta) {
      triggerReasons.push("comments_delta");
    }
    if (traceableNewInquiries.length >= minTraceableNewInquiries) {
      triggerReasons.push("new_inquiry_comment");
    }
  }

  return {
    baselineType: params.baselineType,
    baselineSnapshotId: params.baselineSnapshot.id,
    baselineObservedAt: new Date(baselineMs).toISOString(),
    latestSnapshotId: params.latestSnapshot.id,
    latestObservedAt: new Date(latestMs).toISOString(),
    elapsedHoursSinceBaseline,
    baselineLikes: params.baselineSnapshot.likesCount,
    latestLikes: params.latestSnapshot.likesCount,
    likesDelta,
    baselineComments: params.baselineSnapshot.commentsCount,
    latestComments: params.latestSnapshot.commentsCount,
    commentsDelta,
    traceableNewInquiryCount: traceableNewInquiries.length,
    traceableNewInquiryIds: traceableNewInquiries.map((c) => c.id),
    shouldReflow: triggerReasons.length > 0,
    triggerReasons,
  };
}
