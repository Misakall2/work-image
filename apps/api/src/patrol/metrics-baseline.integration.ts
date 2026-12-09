import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  patrolRuns,
  postComments,
  postMetricSnapshots,
  referencePosts,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  IngestPostCommentsResponseSchema,
  MarkPostReadResponseSchema,
  PostMetricsDetailResponseSchema,
  calculateBeijingDayAge,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const entry of list) {
    const firstPart = entry.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie header`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for patrol metrics baseline integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const app = buildApp({
    logLevel: "silent",
    db,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey: resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
      allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
  });

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    const [ownerA] = await db
      .insert(users)
      .values([
        { username: "metrics_api_a", passwordHash: pwHash },
        { username: "metrics_api_b", passwordHash: pwHash },
      ])
      .returning();
    assert.ok(ownerA);

    const login = async (username: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const csrf = AuthSessionResponseSchema.parse(res.json()).csrfToken;
      return {
        cookie,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": csrf,
        },
        readHeaders: { cookie: `wi_session=${cookie}` },
      };
    };

    const sessA = await login("metrics_api_a");
    const sessB = await login("metrics_api_b");

    // Seed account & patrol runs for User A
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "009001",
            nickname: "全包基准测试号",
            profileUrl: "https://www.xiaohongshu.com/user/profile/009001",
          },
        })
      ).json(),
    ).account;

    const accZero = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "009002",
            nickname: "零中位数测试号",
            profileUrl: "https://www.xiaohongshu.com/user/profile/009002",
          },
        })
      ).json(),
    ).account;

    const [run1, run2, run3, run4] = await db
      .insert(patrolRuns)
      .values([
        { ownerUserId: ownerA.id, platform: "xhs", mode: "scheduled_0900", adapterName: "mock_patrol_adapter" },
        { ownerUserId: ownerA.id, platform: "xhs", mode: "manual_boot", adapterName: "mock_patrol_adapter" },
        { ownerUserId: ownerA.id, platform: "xhs", mode: "manual_boot", adapterName: "mock_patrol_adapter" },
        { ownerUserId: ownerA.id, platform: "xhs", mode: "manual_boot", adapterName: "mock_patrol_adapter" },
      ])
      .returning();
    assert.ok(run1 && run2 && run3 && run4);

    // Helper to seed a reference post + initial snapshot
    const createPostWithSnap = async (params: {
      accountId: string;
      platformPostId: string;
      publishedAt: Date;
      publishedDateBj: string;
      patrolRunId: string;
      observedAt: Date;
      observedDateBj: string;
      likesCount: number | null;
      commentsCount: number | null;
      attemptNo?: number;
    }) => {
      const [post] = await db
        .insert(referencePosts)
        .values({
          ownerUserId: ownerA.id,
          platform: "xhs",
          accountId: params.accountId,
          platformPostId: params.platformPostId,
          sourceType: "patrol",
          title: `作品-${params.platformPostId}`,
          body: "正文内容",
          bodyFetchStatus: "ok",
          publishedAt: params.publishedAt,
          publishedDateBj: params.publishedDateBj,
        })
        .returning();
      assert.ok(post);

      const dayAge = calculateBeijingDayAge(params.publishedDateBj, params.observedDateBj);
      const [snap] = await db
        .insert(postMetricSnapshots)
        .values({
          ownerUserId: ownerA.id,
          platform: "xhs",
          postId: post.id,
          patrolRunId: params.patrolRunId,
          observationAttemptNo: params.attemptNo ?? 1,
          observedAt: params.observedAt,
          observedDateBj: params.observedDateBj,
          dayAge,
          likesCount: params.likesCount,
          commentsCount: params.commentsCount,
          isInitialIngest: true,
        })
        .returning();
      assert.ok(snap);

      await db
        .update(referencePosts)
        .set({ firstSnapshotId: snap.id, latestSnapshotId: snap.id })
        .where(eq(referencePosts.id, post.id));

      return { post, snap };
    };

    const dummyPost = await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "target_recent",
      // Beijing 2026-12-07 23:50 -> observed Beijing 2026-12-08 09:00 => dayAge = 2
      publishedAt: new Date("2026-12-07T15:50:00.000Z"),
      publishedDateBj: "2026-12-07",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 0,
      commentsCount: 6,
    });

    // 1. Auth & CSRF checks
    const unauth = await app.inject({
      method: "GET",
      url: `/api/reference-posts/${dummyPost.post.id}/metrics`,
    });
    assert.equal(unauth.statusCode, 401);

    const noCsrfComments = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${dummyPost.post.id}/comments/ingest`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: {
        comments: [{ platformCommentId: "c0", authorName: "u", content: "hi", commentedAt: null }],
      },
    });
    assert.equal(noCsrfComments.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfComments.json()).code, "CSRF_INVALID");

    const noCsrfRead = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${dummyPost.post.id}/read-state`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { readType: "detail_viewed", baselineSnapshotId: dummyPost.snap.id },
    });
    assert.equal(noCsrfRead.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfRead.json()).code, "CSRF_INVALID");
    console.log("PASS [1/8]: /api/reference-posts/:postId/metrics, comments/ingest & read-state enforce 401 & 403 CSRF.");

    // 2. Verify Beijing 23:50 -> 09:00 dayAge=2, measured 0 preserved, and deterministic multi-attempt peer selection
    const peer1 = await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "peer_1",
      publishedAt: new Date("2026-12-01T15:50:00.000Z"),
      publishedDateBj: "2026-12-01",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-02T01:00:00.000Z"),
      observedDateBj: "2026-12-02",
      likesCount: 10,
      commentsCount: 2,
      attemptNo: 1,
    });
    // Attempt 2 on peer1 has NULL likes (failed field) and comments=2 -> deterministic selector must keep likes=10 from attempt 1!
    await db.insert(postMetricSnapshots).values({
      ownerUserId: ownerA.id,
      platform: "xhs",
      postId: peer1.post.id,
      patrolRunId: run1.id,
      observationAttemptNo: 2,
      observedAt: new Date("2026-12-02T02:00:00.000Z"),
      observedDateBj: "2026-12-02",
      dayAge: 2,
      likesCount: null,
      commentsCount: 2,
      isInitialIngest: false,
    });
    await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "peer_2",
      publishedAt: new Date("2026-12-02T02:00:00.000Z"),
      publishedDateBj: "2026-12-02",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-03T01:00:00.000Z"),
      observedDateBj: "2026-12-03",
      likesCount: 18,
      commentsCount: 3,
    });
    await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "peer_3",
      publishedAt: new Date("2026-12-03T02:00:00.000Z"),
      publishedDateBj: "2026-12-03",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-04T01:00:00.000Z"),
      observedDateBj: "2026-12-04",
      likesCount: 20,
      commentsCount: 4,
    });
    await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "peer_4",
      publishedAt: new Date("2026-12-04T02:00:00.000Z"),
      publishedDateBj: "2026-12-04",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-05T01:00:00.000Z"),
      observedDateBj: "2026-12-05",
      likesCount: 22,
      commentsCount: 5,
    });

    // Only 4 peers so far -> must stay worth_watching even if target has high likes, and preserve measured 0!
    const metrics4Peers = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${dummyPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(metrics4Peers.sameDayAgeEvaluation?.dayAge, 2);
    assert.equal(metrics4Peers.sameDayAgeEvaluation?.likes.actualValue, 0);
    assert.equal(metrics4Peers.sameDayAgeEvaluation?.likes.peerSampleCount, 4);
    assert.equal(metrics4Peers.sameDayAgeEvaluation?.likes.peerMedian, null);
    assert.equal(metrics4Peers.sameDayAgeEvaluation?.tier, "worth_watching");
    console.log(
      "PASS [2/8]: Beijing 23:50->09:00 dayAge=2, measured 0 preserved, deterministic attempt selection, and <5 peer guard verified.",
    );

    // 3. Add 5th peer (likes median=20, comments median=4) & verify PRD §7.1 thresholds + ratioThreshold + median=0
    await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "peer_5",
      publishedAt: new Date("2026-12-05T02:00:00.000Z"),
      publishedDateBj: "2026-12-05",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-06T01:00:00.000Z"),
      observedDateBj: "2026-12-06",
      likesCount: 30,
      commentsCount: 6,
    });

    // Update target latest snapshot to likes=29, comments=6 (6 >= 1.5*4, but 6-4=2 < 3) => worth_watching
    const [tSnap29] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: dummyPost.post.id,
        patrolRunId: run2.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T02:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 2,
        likesCount: 29,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: tSnap29!.id })
      .where(eq(referencePosts.id, dummyPost.post.id));

    const eval29 = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${dummyPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).sameDayAgeEvaluation!;
    assert.equal(eval29.likes.peerSampleCount, 5);
    assert.equal(eval29.likes.peerMedian, 20);
    assert.equal(eval29.comments.peerMedian, 4);
    assert.equal(eval29.tier, "worth_watching");

    // Likes=30 (>= 1.5*20) => above_normal; with ?ratioThreshold=2.0 => worth_watching
    const [tSnap30] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: dummyPost.post.id,
        patrolRunId: run3.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T03:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 2,
        likesCount: 30,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: tSnap30!.id })
      .where(eq(referencePosts.id, dummyPost.post.id));

    const eval30 = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${dummyPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).sameDayAgeEvaluation!;
    assert.equal(eval30.tier, "above_normal");
    assert.deepEqual(eval30.triggerReasons, ["likes_above_normal"]);

    const eval30Ratio2 = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${dummyPost.post.id}/metrics?ratioThreshold=2.0`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).sameDayAgeEvaluation!;
    assert.equal(eval30Ratio2.tier, "worth_watching");

    // Comments=7 (>= 1.5*4 and 7-4>=3) with likes=25 => above_normal via comments
    const [tSnapC7] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: dummyPost.post.id,
        patrolRunId: run4.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T04:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 2,
        likesCount: 25,
        commentsCount: 7,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: tSnapC7!.id })
      .where(eq(referencePosts.id, dummyPost.post.id));

    const evalC7 = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${dummyPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).sameDayAgeEvaluation!;
    assert.equal(evalC7.tier, "above_normal");
    assert.deepEqual(evalC7.triggerReasons, ["comments_above_normal"]);

    // All-zero median account -> median=0 must NEVER trigger ratio comparison
    const zeroTarget = await createPostWithSnap({
      accountId: accZero.id,
      platformPostId: "zero_target",
      publishedAt: new Date("2026-12-07T02:00:00.000Z"),
      publishedDateBj: "2026-12-07",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 15,
      commentsCount: 5,
    });
    for (let i = 1; i <= 5; i++) {
      await createPostWithSnap({
        accountId: accZero.id,
        platformPostId: `zero_peer_${i}`,
        publishedAt: new Date("2026-12-07T02:00:00.000Z"),
        publishedDateBj: "2026-12-07",
        patrolRunId: run1.id,
        observedAt: new Date("2026-12-08T01:00:00.000Z"),
        observedDateBj: "2026-12-08",
        likesCount: 0,
        commentsCount: 0,
      });
    }
    const zeroEval = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${zeroTarget.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).sameDayAgeEvaluation!;
    assert.equal(zeroEval.likes.peerMedian, 0);
    assert.equal(zeroEval.likes.ratioToMedian, null);
    assert.equal(zeroEval.tier, "worth_watching");
    console.log(
      "PASS [3/8]: PRD §7.1 5-peer median (20->30 likes, 4->6/7 comments), configurable ratioThreshold, and median=0 guard verified.",
    );

    // 4. Comment idempotent dedup & traceable vs untraceable inquiry
    const commentBatch = [
      {
        platformCommentId: "cmt_inq_001",
        authorName: "业主张先生",
        content: "全包多少钱一平？可以上门量房吗",
        commentedAt: "2026-12-08T02:30:00.000Z",
      },
      {
        platformCommentId: null,
        authorName: "匿名网友",
        content: "怎么收费能接单吗",
        commentedAt: null,
      },
      {
        platformCommentId: "cmt_norm_001",
        authorName: "路人甲",
        content: "客厅配色很好看",
        commentedAt: "2026-12-08T02:35:00.000Z",
      },
    ];
    const ingest1 = IngestPostCommentsResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${dummyPost.post.id}/comments/ingest`,
          headers: sessA.headers,
          payload: { comments: commentBatch },
        })
      ).json(),
    );
    assert.equal(ingest1.receivedCount, 3);
    assert.equal(ingest1.insertedCount, 3);
    assert.equal(ingest1.deduplicatedCount, 0);
    assert.equal(ingest1.traceableInquiryCount, 1);

    // Repeat exact same batch -> 0 inserted, 3 deduplicated (PG partial unique index + untraceable dedup)
    const ingest2 = IngestPostCommentsResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${dummyPost.post.id}/comments/ingest`,
          headers: sessA.headers,
          payload: { comments: commentBatch },
        })
      ).json(),
    );
    assert.equal(ingest2.insertedCount, 0);
    assert.equal(ingest2.deduplicatedCount, 3);
    assert.equal(ingest2.traceableInquiryCount, 0);

    const dbComments = await db
      .select()
      .from(postComments)
      .where(eq(postComments.postId, dummyPost.post.id));
    assert.equal(dbComments.length, 3);
    console.log(
      "PASS [4/8]: Comment ingestion deduplicated traceable (PG partial unique index) & untraceable comments idempotently.",
    );

    // 5. Unread old post: initial ingest silence + cumulative +12 -> +20 reflow
    const oldPost = await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "old_post_unread",
      publishedAt: new Date("2026-11-20T02:00:00.000Z"),
      publishedDateBj: "2026-11-20",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 50,
      commentsCount: 5,
    });

    const oldInit = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${oldPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(oldInit.readState, null);
    assert.equal(oldInit.oldPostDeltaEvaluation?.baselineType, "initial_ingest");
    assert.equal(oldInit.oldPostDeltaEvaluation?.likesDelta, 0);
    assert.equal(oldInit.oldPostDeltaEvaluation?.shouldReflow, false);

    // Second patrol: +12 likes (still below +20)
    const [oldSnap2] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: oldPost.post.id,
        patrolRunId: run2.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-09T01:00:00.000Z"),
        observedDateBj: "2026-12-09",
        dayAge: 20,
        likesCount: 62,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: oldSnap2!.id })
      .where(eq(referencePosts.id, oldPost.post.id));

    const oldMid = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${oldPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(oldMid.oldPostDeltaEvaluation?.likesDelta, 12);
    assert.equal(oldMid.oldPostDeltaEvaluation?.shouldReflow, false);

    // Third patrol: +8 more => cumulative +20 since firstSnapshotId => shouldReflow = true!
    const [oldSnap3] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: oldPost.post.id,
        patrolRunId: run3.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-10T01:00:00.000Z"),
        observedDateBj: "2026-12-10",
        dayAge: 21,
        likesCount: 70,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: oldSnap3!.id })
      .where(eq(referencePosts.id, oldPost.post.id));

    const oldTrigger = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${oldPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(oldTrigger.oldPostDeltaEvaluation?.baselineType, "initial_ingest");
    assert.equal(oldTrigger.oldPostDeltaEvaluation?.likesDelta, 20);
    assert.equal(oldTrigger.oldPostDeltaEvaluation?.shouldReflow, true);
    assert.deepEqual(oldTrigger.oldPostDeltaEvaluation?.triggerReasons, ["likes_delta"]);
    console.log(
      "PASS [5/8]: Unread old post initial ingest silent, then cumulative +12 -> +20 likes triggered reflow.",
    );

    // 6. Human-read baseline locks exact rendered snapshotId even when newer background snapshot exists!
    const lockedPost = await createPostWithSnap({
      accountId: accA.id,
      platformPostId: "old_post_human_locked",
      publishedAt: new Date("2026-11-15T02:00:00.000Z"),
      publishedDateBj: "2026-11-15",
      patrolRunId: run1.id,
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 100,
      commentsCount: 6,
    });
    // Background patrol writes newer snapB (likes=105) BEFORE operator clicks detail_viewed on snapA (likes=100)
    const [snapB] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: lockedPost.post.id,
        patrolRunId: run2.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T01:05:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 24,
        likesCount: 105,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: snapB!.id })
      .where(eq(referencePosts.id, lockedPost.post.id));

    // Reject foreign snapshotId belonging to another post
    const wrongSnapRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${lockedPost.post.id}/read-state`,
      headers: sessA.headers,
      payload: { readType: "detail_viewed", baselineSnapshotId: oldPost.snap.id },
    });
    assert.equal(wrongSnapRes.statusCode, 404);

    // Operator locks snapA (likes=100)
    const readRes = MarkPostReadResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${lockedPost.post.id}/read-state`,
          headers: sessA.headers,
          payload: { readType: "detail_viewed", baselineSnapshotId: lockedPost.snap.id },
        })
      ).json(),
    );
    assert.equal(readRes.readState.lastReadType, "detail_viewed");
    assert.equal(readRes.readState.baselineSnapshotId, lockedPost.snap.id);
    assert.equal(readRes.oldPostDeltaEvaluation?.baselineType, "human_read");
    assert.equal(readRes.oldPostDeltaEvaluation?.baselineLikes, 100);
    assert.equal(readRes.oldPostDeltaEvaluation?.latestLikes, 105);
    assert.equal(readRes.oldPostDeltaEvaluation?.likesDelta, 5);
    assert.equal(readRes.oldPostDeltaEvaluation?.shouldReflow, false);

    // Next patrol writes snapC (likes=120) => +20 relative to locked 100 => shouldReflow = true!
    const [snapC] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: lockedPost.post.id,
        patrolRunId: run3.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T06:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 24,
        likesCount: 120,
        commentsCount: 6,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: snapC!.id })
      .where(eq(referencePosts.id, lockedPost.post.id));

    const afterSnapC = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${lockedPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(afterSnapC.oldPostDeltaEvaluation?.likesDelta, 20);
    assert.equal(afterSnapC.oldPostDeltaEvaluation?.shouldReflow, true);

    // Operator dismisses at snapC (06:00Z) -> delta resets to 0
    const dismissRes = MarkPostReadResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${lockedPost.post.id}/read-state`,
          headers: sessA.headers,
          payload: { readType: "dismissed", baselineSnapshotId: snapC!.id },
        })
      ).json(),
    );
    assert.equal(dismissRes.readState.lastReadType, "dismissed");
    assert.equal(dismissRes.oldPostDeltaEvaluation?.likesDelta, 0);
    assert.equal(dismissRes.oldPostDeltaEvaluation?.shouldReflow, false);
    console.log(
      "PASS [6/8]: Human-locked baselineSnapshotId (100 vs bg 105 -> +5 -> 120 reflow) & dismissed reset verified.",
    );

    // 7. Traceable new inquiry (> baselineObservedAt 06:00Z) vs old/untraceable inquiry
    const [snapD] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: lockedPost.post.id,
        patrolRunId: run4.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T07:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 24,
        likesCount: 121,
        commentsCount: 7,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: snapD!.id })
      .where(eq(referencePosts.id, lockedPost.post.id));

    // Historical inquiry (05:55Z <= 06:00Z) + untraceable inquiry -> MUST NOT trigger reflow
    await app.inject({
      method: "POST",
      url: `/api/reference-posts/${lockedPost.post.id}/comments/ingest`,
      headers: sessA.headers,
      payload: {
        comments: [
          {
            platformCommentId: "old_inq_001",
            authorName: "历史客户",
            content: "请问全包报价多少",
            commentedAt: "2026-12-08T05:55:00.000Z",
          },
          {
            platformCommentId: null,
            authorName: "不可追踪客户",
            content: "私信联系方式接单吗",
            commentedAt: null,
          },
        ],
      },
    });
    const beforeNewInq = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${lockedPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(beforeNewInq.oldPostDeltaEvaluation?.traceableNewInquiryCount, 0);
    assert.equal(beforeNewInq.oldPostDeltaEvaluation?.shouldReflow, false);

    // Now add traceable NEW inquiry (06:30Z > 06:00Z) -> triggers reflow!
    await app.inject({
      method: "POST",
      url: `/api/reference-posts/${lockedPost.post.id}/comments/ingest`,
      headers: sessA.headers,
      payload: {
        comments: [
          {
            platformCommentId: "new_inq_001",
            authorName: "新意向业主",
            content: "师傅接单吗，想约上门量房",
            commentedAt: "2026-12-08T06:30:00.000Z",
          },
        ],
      },
    });
    const afterNewInq = PostMetricsDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/reference-posts/${lockedPost.post.id}/metrics`,
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(afterNewInq.oldPostDeltaEvaluation?.traceableNewInquiryCount, 1);
    assert.equal(afterNewInq.oldPostDeltaEvaluation?.shouldReflow, true);
    assert.deepEqual(afterNewInq.oldPostDeltaEvaluation?.triggerReasons, ["new_inquiry_comment"]);
    console.log(
      "PASS [7/8]: Only traceable new inquiry (commentedAt > baselineObservedAt) triggered reflow; historical & untraceable ignored.",
    );

    // 8. Cross-user isolation (404)
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/reference-posts/${lockedPost.post.id}/metrics`,
      headers: sessB.readHeaders,
    });
    assert.equal(crossGet.statusCode, 404);

    const crossIngest = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${lockedPost.post.id}/comments/ingest`,
      headers: sessB.headers,
      payload: {
        comments: [
          {
            platformCommentId: "foreign_c1",
            authorName: "evil",
            content: "多少钱",
            commentedAt: "2026-12-08T07:30:00.000Z",
          },
        ],
      },
    });
    assert.equal(crossIngest.statusCode, 404);

    const crossRead = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${lockedPost.post.id}/read-state`,
      headers: sessB.headers,
      payload: { readType: "dismissed", baselineSnapshotId: snapC!.id },
    });
    assert.equal(crossRead.statusCode, 404);
    console.log("PASS [8/8]: Cross-user isolation enforced (404) on metrics, comment ingest, and read-state.");
    console.log("ALL 8 PG 16 PATROL METRICS, COMMENT DEDUP & READ BASELINE CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 patrol metrics baseline integration test failed:", error);
  process.exitCode = 1;
});
