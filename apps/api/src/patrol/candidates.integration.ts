import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  patrolAccountResults,
  patrolRuns,
  postMetricSnapshots,
  postUserReadStates,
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
  PatrolCandidatesDashboardResponseSchema,
  SelectTasksFromCandidateResponseSchema,
  TaskDetailResponseSchema,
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
    throw new Error("DATABASE_URL is required for patrol candidates integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  // Pin clock to Beijing 2026-12-08 09:30 (+08:00) => 2026-12-08T01:30:00.000Z
  const fixedNow = new Date("2026-12-08T01:30:00.000Z");

  const app = buildApp({
    logLevel: "silent",
    db,
    now: () => fixedNow,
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
        { username: "cand_api_a", passwordHash: pwHash },
        { username: "cand_api_b", passwordHash: pwHash },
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

    const sessA = await login("cand_api_a");
    const sessB = await login("cand_api_b");

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/patrol/candidates" });
    assert.equal(unauth.statusCode, 401);

    const noCsrfSelect = await app.inject({
      method: "POST",
      url: "/api/patrol/candidates/00000000-0000-4000-8000-000000000001/select-tasks",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { targetAccountIds: ["00000000-0000-4000-8000-000000000002"] },
    });
    assert.equal(noCsrfSelect.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfSelect.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/patrol/candidates & /select-tasks enforce 401 & 403 CSRF.");

    // Seed 3 accounts for User A: 1 bound main account (fixed posting), 1 bound second trade account, 1 pending_profile
    const accMain = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "008101",
            nickname: "贵阳瓦工李师傅",
            city: "贵阳",
            tradeRole: "瓦工",
            profileUrl: "https://www.xiaohongshu.com/user/profile/008101",
            isMyPostingAccount: true,
          },
        })
      ).json(),
    ).account;

    const accTarget2 = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "008102",
            nickname: "成都水电王工长",
            city: "成都",
            tradeRole: "水电工长",
            profileUrl: "https://www.xiaohongshu.com/user/profile/008102",
            isMyPostingAccount: true,
          },
        })
      ).json(),
    ).account;

    await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: sessA.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "008103",
        nickname: "待补主页号",
      },
    });

    // Seed recent run + history backfill run + 1 failed account result
    const [recentRun, historyRun, followUpRun1, followUpRun2] = await db
      .insert(patrolRuns)
      .values([
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          mode: "scheduled_0900",
          adapterName: "mock_patrol_adapter",
          totalAccounts: 3,
          validCount: 1,
          failedCount: 1,
          pendingProfileCount: 1,
          startedAt: new Date("2026-12-08T01:00:00.000Z"),
          finishedAt: new Date("2026-12-08T01:03:00.000Z"),
        },
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          mode: "history_backfill",
          adapterName: "mock_patrol_adapter",
          totalAccounts: 2,
          validCount: 2,
          startedAt: new Date("2026-12-07T18:00:00.000Z"),
          finishedAt: new Date("2026-12-07T18:20:00.000Z"),
        },
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          mode: "manual_boot",
          adapterName: "mock_patrol_adapter",
          totalAccounts: 3,
          validCount: 1,
          failedCount: 1,
          pendingProfileCount: 1,
          startedAt: new Date("2026-12-08T01:05:00.000Z"),
        },
        {
          ownerUserId: ownerA.id,
          platform: "xhs",
          mode: "manual_boot",
          adapterName: "mock_patrol_adapter",
          totalAccounts: 3,
          validCount: 2,
          failedCount: 0,
          pendingProfileCount: 1,
          startedAt: new Date("2026-12-08T00:50:00.000Z"),
        },
      ])
      .returning();
    assert.ok(recentRun && historyRun && followUpRun1 && followUpRun2);

    await db.insert(patrolAccountResults).values({
      ownerUserId: ownerA.id,
      platform: "xhs",
      patrolRunId: followUpRun1.id,
      accountId: accTarget2.id,
      status: "failed",
      isEmptyVerified: false,
      postsSeen: 0,
      missingFields: [],
      errorCode: "UPSTREAM_TIMEOUT",
      observedAt: new Date("2026-12-08T01:06:00.000Z"),
    });

    // Helper to create reference post + initial snapshot
    const seedPost = async (p: {
      accountId: string;
      platformPostId: string;
      title: string;
      publishedDateBj: string;
      observedAt: Date;
      observedDateBj: string;
      likesCount: number | null;
      commentsCount: number | null;
      patrolRunId?: string;
    }) => {
      const [post] = await db
        .insert(referencePosts)
        .values({
          ownerUserId: ownerA.id,
          platform: "xhs",
          accountId: p.accountId,
          platformPostId: p.platformPostId,
          sourceType: "patrol",
          url: `https://www.xiaohongshu.com/explore/${p.platformPostId}`,
          title: p.title,
          body: `${p.title} 的真实施工现场经验正文`,
          bodyFetchStatus: "ok",
          publishedAt: new Date(`${p.publishedDateBj}T02:00:00.000Z`),
          publishedDateBj: p.publishedDateBj,
        })
        .returning();
      assert.ok(post);
      const dayAge = calculateBeijingDayAge(p.publishedDateBj, p.observedDateBj);
      const [snap] = await db
        .insert(postMetricSnapshots)
        .values({
          ownerUserId: ownerA.id,
          platform: "xhs",
          postId: post.id,
          patrolRunId: p.patrolRunId ?? recentRun.id,
          observationAttemptNo: 1,
          observedAt: p.observedAt,
          observedDateBj: p.observedDateBj,
          dayAge,
          likesCount: p.likesCount,
          commentsCount: p.commentsCount,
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

    // 2. Check homepage overview with separate recent & history runs + failed account list
    const dashEmpty = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashEmpty.patrolOverview.totalAccounts, 3);
    assert.equal(dashEmpty.patrolOverview.boundProfileCount, 2);
    assert.equal(dashEmpty.patrolOverview.pendingProfileCount, 1);
    assert.equal(dashEmpty.patrolOverview.fixedPostingCount, 2);
    assert.equal(dashEmpty.patrolOverview.latestRecentRun?.id, followUpRun1.id);
    assert.equal(dashEmpty.patrolOverview.latestHistoryRun?.id, historyRun.id);
    assert.equal(dashEmpty.patrolOverview.failedAccounts.length, 1);
    assert.equal(dashEmpty.patrolOverview.failedAccounts[0]?.errorCode, "UPSTREAM_TIMEOUT");
    assert.ok(dashEmpty.emptyStateReason);
    console.log(
      "PASS [2/7]: Homepage patrol overview separated recent vs history runs, pending_profile count & failedAccounts.",
    );

    // 3. Seed 5 historical peer posts on accMain at dayAge=2 (likes median=20, comments median=4)
    //    (published > 14 days ago so they are old posts with 0 delta -> stay out of homepage!)
    const peerLikes = [10, 18, 20, 22, 30];
    const peerComments = [2, 3, 4, 5, 6];
    for (let i = 0; i < 5; i++) {
      await seedPost({
        accountId: accMain.id,
        platformPostId: `hist_peer_${i + 1}`,
        title: `历史同日龄样本${i + 1}`,
        publishedDateBj: `2026-11-0${i + 1}`,
        observedAt: new Date(`2026-11-0${i + 2}T01:00:00.000Z`),
        observedDateBj: `2026-11-0${i + 2}`,
        likesCount: peerLikes[i]!,
        commentsCount: peerComments[i]!,
        patrolRunId: historyRun.id,
      });
    }

    // Recent post A on accMain (dayAge=2, likes=32 => 1.6x of 20 => above_normal at 1.5x, worth_watching at 2.0x!)
    const recentAbove = await seedPost({
      accountId: accMain.id,
      platformPostId: "recent_above_1",
      title: "卫生间回填防沉降实拍",
      publishedDateBj: "2026-12-07",
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 32,
      commentsCount: 5,
    });

    // Recent post B on accTarget2 (0 peers => worth_watching)
    const recentWatch = await seedPost({
      accountId: accTarget2.id,
      platformPostId: "recent_watch_1",
      title: "厨房水电走顶避坑记录",
      publishedDateBj: "2026-12-07",
      observedAt: new Date("2026-12-08T01:00:00.000Z"),
      observedDateBj: "2026-12-08",
      likesCount: 45,
      commentsCount: 8,
    });

    const dash15 = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs&ratioThreshold=1.5",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dash15.aboveNormal.length, 1);
    assert.equal(dash15.aboveNormal[0]?.postId, recentAbove.post.id);
    assert.equal(dash15.worthWatching.length, 1);
    assert.equal(dash15.worthWatching[0]?.postId, recentWatch.post.id);
    assert.equal(dash15.oldPostReflow.length, 0);

    // Switching ratioThreshold=2.0 demotes 1.6x recentAbove into worthWatching
    const dash20 = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs&ratioThreshold=2.0",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dash20.aboveNormal.length, 0);
    assert.equal(dash20.worthWatching.length, 2);

    // Viewing homepage MUST NOT create any read states!
    const readStatesAfterHome = await db
      .select()
      .from(postUserReadStates)
      .where(eq(postUserReadStates.ownerUserId, ownerA.id));
    assert.equal(readStatesAfterHome.length, 0);
    console.log(
      "PASS [3/7]: Recent candidates sorted into aboveNormal (1.5x) vs worthWatching (2.0x / <5 peers) with zero auto read states.",
    );

    // 4. Old post (>14d): initial ingest silent; high-likes stagnant stays out; +20 likes & traceable inquiry reflows with quotes!
    const oldHighStagnant = await seedPost({
      accountId: accMain.id,
      platformPostId: "old_high_stagnant",
      title: "半年前高赞老帖（无新增）",
      publishedDateBj: "2026-06-10",
      observedAt: new Date("2026-12-01T01:00:00.000Z"),
      observedDateBj: "2026-12-01",
      likesCount: 500,
      commentsCount: 40,
      patrolRunId: historyRun.id,
    });
    const oldReflowPost = await seedPost({
      accountId: accMain.id,
      platformPostId: "old_reflow_active",
      title: "89平毛坯全包预算清单旧帖",
      publishedDateBj: "2026-11-10",
      observedAt: new Date("2026-12-01T01:00:00.000Z"),
      observedDateBj: "2026-12-01",
      likesCount: 100,
      commentsCount: 8,
      patrolRunId: historyRun.id,
    });
    // Add newer snapshot on oldReflowPost (+20 likes cumulative) + traceable inquiry comment
    const [oldSnap2] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: oldReflowPost.post.id,
        patrolRunId: recentRun.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T01:00:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 29,
        likesCount: 120,
        commentsCount: 9,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: oldSnap2!.id })
      .where(eq(referencePosts.id, oldReflowPost.post.id));

    IngestPostCommentsResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${oldReflowPost.post.id}/comments/ingest`,
          headers: sessA.headers,
          payload: {
            comments: [
              {
                platformCommentId: "inq_reflow_1",
                authorName: "观山湖业主",
                content: "同户型89平全包多少钱，接单吗？",
                commentedAt: "2026-12-07T10:00:00.000Z",
              },
            ],
          },
        })
      ).json(),
    );

    const dashReflow = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashReflow.oldPostReflow.length, 1);
    assert.equal(dashReflow.oldPostReflow[0]?.postId, oldReflowPost.post.id);
    assert.equal(dashReflow.oldPostReflow[0]?.newInquiryHighlights.length, 1);
    assert.match(dashReflow.oldPostReflow[0]?.newInquiryHighlights[0]?.content ?? "", /多少钱/);
    // High-likes stagnant old post MUST NOT appear in any bucket
    const allReturnedIds = [
      ...dashReflow.aboveNormal,
      ...dashReflow.worthWatching,
      ...dashReflow.oldPostReflow,
    ].map((c) => c.postId);
    assert.ok(!allReturnedIds.includes(oldHighStagnant.post.id));
    console.log(
      "PASS [4/7]: Old post with +20 likes & traceable inquiry reflowed with quotes; stagnant high-likes old post excluded.",
    );

    // 5. Dismiss recentWatch at rendered snapshotId -> hidden from default homepage, visible with includeRead=true;
    //    Dismiss oldReflowPost at oldSnap2 (likes=120) while bg writes 125 -> hidden with +5 delta, then 140 re-surfaces!
    const [oldSnapBg125] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: oldReflowPost.post.id,
        patrolRunId: followUpRun1.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T01:10:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 29,
        likesCount: 125,
        commentsCount: 9,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: oldSnapBg125!.id })
      .where(eq(referencePosts.id, oldReflowPost.post.id));

    // Dismiss recentWatch & oldReflowPost (locking oldSnap2=120, NOT bg 125!)
    MarkPostReadResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${recentWatch.post.id}/read-state`,
          headers: sessA.headers,
          payload: { readType: "dismissed", baselineSnapshotId: recentWatch.snap.id },
        })
      ).json(),
    );
    const dismissOld = MarkPostReadResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/reference-posts/${oldReflowPost.post.id}/read-state`,
          headers: sessA.headers,
          payload: { readType: "dismissed", baselineSnapshotId: oldSnap2!.id },
        })
      ).json(),
    );
    assert.equal(dismissOld.oldPostDeltaEvaluation?.likesDelta, 5);
    assert.equal(dismissOld.oldPostDeltaEvaluation?.shouldReflow, false);

    const dashAfterDismiss = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashAfterDismiss.worthWatching.length, 0);
    assert.equal(dashAfterDismiss.oldPostReflow.length, 0);

    const dashIncludeRead = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs&includeRead=true",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashIncludeRead.worthWatching.length, 1);
    assert.equal(dashIncludeRead.worthWatching[0]?.isRead, true);

    // Next patrol hits likes=140 (+20 relative to locked 120) => oldReflowPost re-surfaces!
    const [oldSnap140] = await db
      .insert(postMetricSnapshots)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: oldReflowPost.post.id,
        patrolRunId: followUpRun2.id,
        observationAttemptNo: 1,
        observedAt: new Date("2026-12-08T01:25:00.000Z"),
        observedDateBj: "2026-12-08",
        dayAge: 29,
        likesCount: 140,
        commentsCount: 9,
        isInitialIngest: false,
      })
      .returning();
    await db
      .update(referencePosts)
      .set({ latestSnapshotId: oldSnap140!.id })
      .where(eq(referencePosts.id, oldReflowPost.post.id));

    const dashReReflow = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashReReflow.oldPostReflow.length, 1);
    assert.equal(dashReReflow.oldPostReflow[0]?.oldPostDeltaEvaluation?.likesDelta, 20);
    console.log(
      "PASS [5/7]: Dismiss collapsed cards & locked exact snapshot (120 vs bg 125 -> +5), then 140 re-surfaced cleanly.",
    );

    // 6. Select candidate with checked owner comments -> create 2 isolated tasks sharing topicGroupId + mark detail_viewed
    await app.inject({
      method: "POST",
      url: `/api/reference-posts/${recentAbove.post.id}/comments/ingest`,
      headers: sessA.headers,
      payload: {
        comments: [
          {
            platformCommentId: "cand_cmt_1",
            authorName: "业主小陈",
            content: "回填用陶粒还是建渣？贵阳这边怎么报价？",
            commentedAt: "2026-12-08T00:30:00.000Z",
          },
        ],
      },
    });
    const recentMetrics = (
      await app.inject({
        method: "GET",
        url: `/api/reference-posts/${recentAbove.post.id}/metrics`,
        headers: sessA.readHeaders,
      })
    ).json() as { comments: Array<{ id: string }> };
    const commentId = recentMetrics.comments[0]!.id;

    const selectRes = await app.inject({
      method: "POST",
      url: `/api/patrol/candidates/${recentAbove.post.id}/select-tasks`,
      headers: sessA.headers,
      payload: {
        targetAccountIds: [accMain.id, accTarget2.id],
        selectedCommentIds: [commentId],
        angleNotes: "分瓦工和水电两个工种拆解卫生间隐蔽工程",
        imageMode: "before_after",
        baselineSnapshotId: recentAbove.snap.id,
      },
    });
    assert.equal(selectRes.statusCode, 201);
    const selected = SelectTasksFromCandidateResponseSchema.parse(selectRes.json());
    assert.equal(selected.createdTasks.length, 2);
    assert.equal(selected.selectedCommentCount, 1);

    const task1Detail = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${selected.createdTasks[0]!.taskId}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    const task2Detail = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${selected.createdTasks[1]!.taskId}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(task1Detail.topicGroupId, selected.topicGroupId);
    assert.equal(task2Detail.topicGroupId, selected.topicGroupId);
    assert.equal(task1Detail.referencePostId, recentAbove.post.id);
    assert.equal(task2Detail.referencePostId, recentAbove.post.id);
    assert.equal(task1Detail.accountProfileSnapshot?.city, "贵阳");
    assert.equal(task2Detail.accountProfileSnapshot?.city, "成都");
    assert.equal(task1Detail.selectedComments.length, 1);
    assert.match(task1Detail.selectedComments[0] ?? "", /陶粒还是建渣/);

    // Verify recentAbove was atomically marked detail_viewed and collapsed from default aboveNormal
    const dashAfterSelect = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashAfterSelect.aboveNormal.length, 0);
    console.log(
      "PASS [6/7]: POST /select-tasks created 2 isolated tasks (贵阳瓦工 / 成都水电) with checked comments & detail_viewed lock.",
    );

    // 7. Cross-user isolation
    const dashB = PatrolCandidatesDashboardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/patrol/candidates?platform=xhs",
          headers: sessB.readHeaders,
        })
      ).json(),
    );
    assert.equal(dashB.patrolOverview.totalAccounts, 0);
    assert.equal(dashB.counts.totalActiveCandidates, 0);

    const crossSelect = await app.inject({
      method: "POST",
      url: `/api/patrol/candidates/${recentAbove.post.id}/select-tasks`,
      headers: sessB.headers,
      payload: { targetAccountIds: [accMain.id] },
    });
    assert.equal(crossSelect.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation enforced on /api/patrol/candidates & /select-tasks.");
    console.log("ALL 7 PG 16 PATROL CANDIDATES & HOMEPAGE REFLOW CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 patrol candidates integration test failed:", error);
  process.exitCode = 1;
});
