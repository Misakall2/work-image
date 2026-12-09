import { describe, expect, it } from "vitest";
import {
  type CommentForDeltaInput,
  type MetricSnapshotInput,
  computeMedian,
  detectInquiryComment,
  evaluateOldPostDelta,
  evaluateSameDayAgeBaseline,
  selectDeterministicDayAgeMetric,
} from "./patrol-metrics.js";

function snap(overrides: Partial<MetricSnapshotInput> & { id: string; postId: string }): MetricSnapshotInput {
  return {
    observedAt: "2026-12-08T01:00:00.000Z",
    observationAttemptNo: 1,
    dayAge: 2,
    likesCount: 20,
    commentsCount: 4,
    ...overrides,
  };
}

describe("patrol-metrics reproducible baseline & delta engine (P2B-03 Spec §2.6 / §5.1)", () => {
  it("computes exact odd and even medians", () => {
    expect(computeMedian([])).toBeNull();
    expect(computeMedian([30, 10, 20])).toBe(20);
    expect(computeMedian([40, 10, 30, 20])).toBe(25);
    expect(computeMedian([0, 0, 0, 0, 0])).toBe(0);
  });

  it("selects single deterministic sample per post per metric across multiple attempts & ignores NULLs and neighbor dayAges", () => {
    const snapshots: MetricSnapshotInput[] = [
      // Same timestamp, attempt 1 vs attempt 2 (attempt 2 wins)
      snap({ id: "s1", postId: "p1", dayAge: 2, observedAt: "2026-12-08T01:00:00.000Z", observationAttemptNo: 1, likesCount: 15, commentsCount: 2 }),
      snap({ id: "s2", postId: "p1", dayAge: 2, observedAt: "2026-12-08T01:00:00.000Z", observationAttemptNo: 2, likesCount: 25, commentsCount: null }),
      // Neighboring dayAge=3 must NOT interfere with dayAge=2!
      snap({ id: "s3", postId: "p1", dayAge: 3, observedAt: "2026-12-09T01:00:00.000Z", observationAttemptNo: 1, likesCount: 999, commentsCount: 99 }),
    ];

    // Likes picks attempt 2 (25); comments falls back to attempt 1 (2) because attempt 2 had NULL!
    expect(selectDeterministicDayAgeMetric(snapshots, "p1", 2, "likesCount")).toBe(25);
    expect(selectDeterministicDayAgeMetric(snapshots, "p1", 2, "commentsCount")).toBe(2);
    expect(selectDeterministicDayAgeMetric(snapshots, "p1", 1, "likesCount")).toBeNull();
  });

  it("enforces PRD §7.1 4-vs-5 peer sample threshold, 1.5x likes, comments 1.5x + >=3 delta (6 vs 7), 2x tuning, and median=0", () => {
    // 4 peers on day 2 + noise on day 1 and day 3 -> sampleCount MUST stay 4 => worth_watching!
    const fourPeers: MetricSnapshotInput[] = [
      snap({ id: "a1", postId: "peer1", dayAge: 2, likesCount: 10, commentsCount: 2 }),
      snap({ id: "a2", postId: "peer2", dayAge: 2, likesCount: 20, commentsCount: 4 }),
      snap({ id: "a3", postId: "peer3", dayAge: 2, likesCount: 20, commentsCount: 4 }),
      snap({ id: "a4", postId: "peer4", dayAge: 2, likesCount: 30, commentsCount: 6 }),
      // Neighboring days noise
      snap({ id: "n1", postId: "peer5", dayAge: 1, likesCount: 10, commentsCount: 2 }),
      snap({ id: "n2", postId: "peer6", dayAge: 3, likesCount: 10, commentsCount: 2 }),
    ];

    const target30Likes = snap({ id: "t1", postId: "target", dayAge: 2, likesCount: 30, commentsCount: 6 });
    const eval4 = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: target30Likes,
      accountSnapshots: [...fourPeers, target30Likes],
    });
    expect(eval4.likes.peerSampleCount).toBe(4);
    expect(eval4.tier).toBe("worth_watching");

    // Add 5th peer on day 2 -> likes median=20, comments median=4
    const fivePeers: MetricSnapshotInput[] = [
      ...fourPeers,
      snap({ id: "a5", postId: "peer5", dayAge: 2, likesCount: 20, commentsCount: 4 }),
    ];

    // 30 likes triggers (>= 1.5*20=30); 6 comments does NOT trigger (6-4=2 < 3)!
    const evalLikesTrigger = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: target30Likes,
      accountSnapshots: [...fivePeers, target30Likes],
    });
    expect(evalLikesTrigger.likes.peerSampleCount).toBe(5);
    expect(evalLikesTrigger.likes.peerMedian).toBe(20);
    expect(evalLikesTrigger.likes.triggered).toBe(true);
    expect(evalLikesTrigger.comments.peerMedian).toBe(4);
    expect(evalLikesTrigger.comments.triggered).toBe(false);
    expect(evalLikesTrigger.tier).toBe("above_normal");

    // 10 likes (not triggered) + 7 comments (7 >= 6 AND 7-4=3 >= 3) => comments triggers!
    const target7Comments = snap({ id: "t2", postId: "target", dayAge: 2, likesCount: 10, commentsCount: 7 });
    const evalCommentsTrigger = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: target7Comments,
      accountSnapshots: [...fivePeers, target7Comments],
    });
    expect(evalCommentsTrigger.likes.triggered).toBe(false);
    expect(evalCommentsTrigger.comments.triggered).toBe(true);
    expect(evalCommentsTrigger.triggerReasons).toEqual(["comments_above_normal"]);

    // With ratioThreshold=2.0, 30 likes (1.5x of 20) does NOT trigger
    const evalRatio2 = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: target30Likes,
      accountSnapshots: [...fivePeers, target30Likes],
      options: { ratioThreshold: 2.0 },
    });
    expect(evalRatio2.tier).toBe("worth_watching");

    // Median === 0 displays actual value only without triggering
    const zeroPeers = [1, 2, 3, 4, 5].map((i) =>
      snap({ id: `z${i}`, postId: `zp${i}`, dayAge: 2, likesCount: 0, commentsCount: 0 }),
    );
    const targetZeroMedian = snap({ id: "tz", postId: "target", dayAge: 2, likesCount: 5, commentsCount: 5 });
    const evalZero = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: targetZeroMedian,
      accountSnapshots: [...zeroPeers, targetZeroMedian],
    });
    expect(evalZero.likes.peerMedian).toBe(0);
    expect(evalZero.likes.triggered).toBe(false);
    expect(evalZero.comments.triggered).toBe(false);
    expect(evalZero.tier).toBe("worth_watching");
  });

  it("handles missing published date (dayAge=null) and target latest NULL metric honestly", () => {
    const unknownDateSnap = snap({ id: "u1", postId: "target", dayAge: null, likesCount: 100, commentsCount: null });
    const evalUnknown = evaluateSameDayAgeBaseline({
      targetPostId: "target",
      targetLatestSnapshot: unknownDateSnap,
      accountSnapshots: [unknownDateSnap],
    });
    expect(evalUnknown.dayAge).toBeNull();
    expect(evalUnknown.tier).toBe("worth_watching");
    expect(evalUnknown.likes.actualValue).toBe(100);
    expect(evalUnknown.comments.actualValue).toBeNull();
  });

  it("evaluates old-post deltas: initial ingest silence, cumulative +12/+8=20 reflow, human-locked 100 vs 105=+5, and traceable vs untraceable inquiries", () => {
    const firstSnap = snap({
      id: "old_s1",
      postId: "old1",
      observedAt: "2026-12-01T01:00:00.000Z",
      likesCount: 100,
      commentsCount: 8,
    });

    // Initial ingest itself never triggers reflow
    const initialEval = evaluateOldPostDelta({
      baselineType: "initial_ingest",
      baselineSnapshot: firstSnap,
      latestSnapshot: firstSnap,
      comments: [],
    });
    expect(initialEval.shouldReflow).toBe(false);
    expect(initialEval.likesDelta).toBe(0);

    // Week 1: +12 likes, +2 comments -> below threshold (20 / 3)
    const week1Snap = snap({
      id: "old_s2",
      postId: "old1",
      observedAt: "2026-12-08T01:00:00.000Z",
      likesCount: 112,
      commentsCount: 10,
    });
    const week1Eval = evaluateOldPostDelta({
      baselineType: "initial_ingest",
      baselineSnapshot: firstSnap,
      latestSnapshot: week1Snap,
      comments: [],
    });
    expect(week1Eval.shouldReflow).toBe(false);
    expect(week1Eval.likesDelta).toBe(12);
    expect(week1Eval.commentsDelta).toBe(2);

    // Week 2 (still unread): +8 more likes => cumulative +20 -> triggers reflow!
    const week2Snap = snap({
      id: "old_s3",
      postId: "old1",
      observedAt: "2026-12-15T01:00:00.000Z",
      likesCount: 120,
      commentsCount: 10,
    });
    const week2Eval = evaluateOldPostDelta({
      baselineType: "initial_ingest",
      baselineSnapshot: firstSnap,
      latestSnapshot: week2Snap,
      comments: [],
    });
    expect(week2Eval.shouldReflow).toBe(true);
    expect(week2Eval.likesDelta).toBe(20);
    expect(week2Eval.triggerReasons).toEqual(["likes_delta"]);

    // Human clicked "dismissed" when card showed 100 likes while background already refreshed to 105
    const bgSnap105 = snap({
      id: "old_bg105",
      postId: "old1",
      observedAt: "2026-12-01T02:00:00.000Z",
      likesCount: 105,
      commentsCount: 8,
    });
    const lockedEval = evaluateOldPostDelta({
      baselineType: "human_read",
      baselineSnapshot: firstSnap,
      latestSnapshot: bgSnap105,
      comments: [],
    });
    expect(lockedEval.likesDelta).toBe(5);
    expect(lockedEval.shouldReflow).toBe(false);

    // Untraceable inquiry (no platformCommentId) and old-timestamp inquiry (<= baseline) MUST NOT trigger inquiry reflow
    const comments: CommentForDeltaInput[] = [
      {
        id: "c_untraceable",
        platformCommentId: null,
        isTraceable: false,
        authorName: "路人",
        content: "请问贵阳贴砖多少钱一平？",
        commentedAt: "2026-12-08T02:00:00.000Z",
        isInquiryDetected: true,
      },
      {
        id: "c_old_before_baseline",
        platformCommentId: "cmt_old",
        isTraceable: true,
        authorName: "旧业主",
        content: "求联系方式，想报价",
        commentedAt: "2026-11-28T01:00:00.000Z",
        isInquiryDetected: true,
      },
    ];
    const noInquiryTrigger = evaluateOldPostDelta({
      baselineType: "human_read",
      baselineSnapshot: firstSnap,
      latestSnapshot: week1Snap,
      comments,
    });
    expect(noInquiryTrigger.traceableNewInquiryCount).toBe(0);
    expect(noInquiryTrigger.shouldReflow).toBe(false);

    // Adding a traceable new inquiry after baseline triggers immediately!
    const withNewInquiry = evaluateOldPostDelta({
      baselineType: "human_read",
      baselineSnapshot: firstSnap,
      latestSnapshot: week1Snap,
      comments: [
        ...comments,
        {
          id: "c_new_inquiry",
          platformCommentId: "cmt_new_01",
          isTraceable: true,
          authorName: "观山湖业主",
          content: "贵阳观山湖老房卫生间改造接单吗？怎么收费",
          commentedAt: "2026-12-05T08:00:00.000Z",
          isInquiryDetected: true,
        },
      ],
    });
    expect(withNewInquiry.traceableNewInquiryCount).toBe(1);
    expect(withNewInquiry.shouldReflow).toBe(true);
    expect(withNewInquiry.triggerReasons).toContain("new_inquiry_comment");
  });

  it("detects renovation inquiry comments without false positives on casual praise", () => {
    expect(detectInquiryComment("请问贵阳贴砖多少钱一平？")).toBe(true);
    expect(detectInquiryComment("求师傅联系方式，准备装卫生间")).toBe(true);
    expect(detectInquiryComment("可以私信报个价吗")).toBe(true);
    expect(detectInquiryComment("真好看，收藏学习了")).toBe(false);
    expect(detectInquiryComment("工艺很工整，赞一个")).toBe(false);
  });
});
