import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  BindDeviceResponseSchema,
  ConfirmPublishResponseSchema,
  CreateDeviceBindTokenResponseSchema,
  DailyScheduleBoardResponseSchema,
  DailyScheduleEventListResponseSchema,
  DailyScheduleMutationResponseSchema,
  PhoneGroupResponseSchema,
  PriceConfirmRequiredErrorSchema,
  ScheduleConflictErrorSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReviewSummaryResponseSchema,
} from "@work-image/shared";
import sharp from "sharp";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { InMemoryApiMediaStore } from "../images/media-store.js";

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

async function createSamplePng(): Promise<Buffer> {
  return sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 80, g: 140, b: 200 } },
  })
    .png()
    .toBuffer();
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for schedules integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 8);
  const db = createDb(pool);

  // Start on 2026-12-07 10:00 Beijing time (02:00 UTC) so we can freeze a priced release yesterday,
  // then advance to 2026-12-08 10:00 Beijing time for cross-day carry-over tests!
  let fakeNow = new Date("2026-12-07T02:00:00.000Z");
  const mediaStore = new InMemoryApiMediaStore();

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    now: () => fakeNow,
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
    await db.insert(users).values([
      { username: "sched_owner", passwordHash: pwHash },
      { username: "sched_other", passwordHash: pwHash },
    ]);

    const loginPc = async (username: string, deviceName: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const parsed = AuthSessionResponseSchema.parse(res.json());
      return {
        cookie,
        csrf: parsed.csrfToken,
        deviceId: parsed.device.id,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": parsed.csrfToken,
        },
        readHeaders: {
          cookie: `wi_session=${cookie}`,
        },
      };
    };

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/schedules/daily" });
    assert.equal(unauth.statusCode, 401);

    const pc1 = await loginPc("sched_owner", "PC-Office");
    const pc2 = await loginPc("sched_owner", "PC-Home");
    const pcOther = await loginPc("sched_other", "PC-Other");

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${pc1.cookie}` },
      payload: {
        accountId: "00000000-0000-0000-0000-000000000001",
        taskId: "00000000-0000-0000-0000-000000000002",
      },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/10]: /api/schedules/* enforces 401 auth and 403 CSRF_INVALID.");

    // 2. Create 20 fixed posting accounts + 2 non-fixed company accounts (PRD §7.1)
    const fixedAccounts = [];
    for (let i = 1; i <= 20; i += 1) {
      const acc = AccountResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/accounts",
            headers: pc1.headers,
            payload: {
              platform: "xhs",
              platformAccountCode: `0020${String(i).padStart(2, "0")}`,
              nickname: `固定发帖号_${i}`,
              isMyPostingAccount: true,
            },
          })
        ).json(),
      ).account;
      fixedAccounts.push(acc);
    }

    const tempAccount = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pc1.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "009901",
            nickname: "仅巡查公司号_临时备选1",
            isMyPostingAccount: false,
          },
        })
      ).json(),
    ).account;

    await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: pc1.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "009902",
        nickname: "仅巡查公司号_备选2",
        isMyPostingAccount: false,
      },
    });

    const boardInit = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-08",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    assert.equal(boardInit.summary.fixedPostingCount, 20);
    assert.equal(boardInit.summary.unscheduledFixedCount, 20);
    assert.equal(boardInit.rows.length, 20);
    assert.equal(boardInit.tempAddableAccounts.length, 2);
    console.log(
      "PASS [2/10]: Daily board loads exact 20 fixed posting accounts & separates 2 non-fixed company accounts.",
    );

    // Helper: create a ready-to-publish task (optionally priced)
    const pngBase64 = (await createSamplePng()).toString("base64");
    const createTask = async (
      accountId: string,
      topic: string,
      uniqueBody: string,
      withPrice = false,
    ) => {
      const task = TaskDetailResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/tasks",
            headers: pc1.headers,
            payload: {
              accountId,
              imageMode: "standalone",
              topicAngle: topic,
              confirmedFacts: ["贵阳施工"],
              mustKeepItems: ["贵阳"],
            },
          })
        ).json(),
      ).task;
      if (withPrice) {
        const quoteInit = TaskQuoteStateResponseSchema.parse(
          (
            await app.inject({
              method: "POST",
              url: `/api/tasks/${task.id}/quotes/items`,
              headers: pc1.headers,
              payload: { itemName: "地砖铺贴", unit: "元/㎡", amount: "68" },
            })
          ).json(),
        ).quoteState;
        await app.inject({
          method: "PUT",
          url: `/api/tasks/${task.id}/draft`,
          headers: pc1.headers,
          payload: {
            expectedRevision: task.draft.revision,
            title: topic,
            body: uniqueBody,
            hashtags: ["贵阳装修"],
          },
        });
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/quotes/verify-copy`,
          headers: pc1.headers,
          payload: { expectedQuoteVersion: quoteInit.quoteVersion },
        });
      } else {
        await app.inject({
          method: "PUT",
          url: `/api/tasks/${task.id}/draft`,
          headers: pc1.headers,
          payload: {
            expectedRevision: task.draft.revision,
            title: topic,
            body: uniqueBody,
            hashtags: ["贵阳装修"],
          },
        });
      }
      return task;
    };

    const approveTask = async (taskId: string) => {
      await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/checks/builtin`,
        headers: pc1.headers,
        payload: {},
      });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/checks/lingke-manual`,
        headers: pc1.headers,
        payload: { status: "passed", note: "OK" },
      });
      const slotRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/image-slots`,
        headers: pc1.headers,
        payload: { slotType: "standalone", sortOrder: 0, isCover: true, renderedPrompt: "实拍" },
      });
      assert.equal(slotRes.statusCode, 201);
      const slotId = (slotRes.json() as { slot: { id: string } }).slot.id;
      const upRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/media/upload`,
        headers: pc1.headers,
        payload: { slotId, assetKind: "standalone", base64Data: pngBase64 },
      });
      assert.equal(upRes.statusCode, 201);
      const assetId = (upRes.json() as { asset: { id: string } }).asset.id;
      await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/image-slots/${slotId}/select-asset`,
        headers: pc1.headers,
        payload: { assetId },
      });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/review/submit`,
        headers: pc1.headers,
        payload: {},
      });
      const rev = TaskReviewSummaryResponseSchema.parse(
        (
          await app.inject({
            method: "GET",
            url: `/api/tasks/${taskId}/review`,
            headers: pc1.readHeaders,
          })
        ).json(),
      ).review;
      const appRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/review/approve`,
        headers: pc1.headers,
        payload: {
          expectedDraftRevision: rev.draft.revision,
          expectedContentHash: rev.draft.contentHash,
          expectedQuoteVersion: rev.task.quoteVersion,
          expectedSlotAssetOrder: rev.expectedSlotAssetOrder,
          confirmFactsAndMustKeep: true,
          confirmImageCopyAlignment: true,
          confirmFinalQuotesAndOrder: true,
        },
      });
      assert.equal(appRes.statusCode, 201);
      const rel = TaskReleaseActionResponseSchema.parse(appRes.json()).release;
      assert.ok(rel);
      return rel;
    };

    // Freeze a priced release on 2026-12-07 (yesterday) for Account #1 -> used in carry-over tests!
    const acc1 = fixedAccounts[0]!;
    const acc2 = fixedAccounts[1]!;
    const yesterdayPricedTask = await createTask(
      acc1.id,
      "昨日含价定稿：4平老房卫生间翻新",
      "贵阳花溪区四平米卫生间拆除重做记录，地砖铺贴透明工价68元/㎡，防水闭水两天无渗漏，适合预算清晰的业主参考。",
      true,
    );
    const yesterdayRelease = await approveTask(yesterdayPricedTask.id);
    assert.equal(yesterdayRelease.approvedDateBj, "2026-12-07");

    // Advance clock to TODAY: 2026-12-08 10:00 Beijing time
    fakeNow = new Date("2026-12-08T02:00:00.000Z");

    // 3. Temp-add 1 non-fixed account & pause 1 fixed account on 2026-12-08 -> verify 2026-12-09 restores fixed 20!
    const tempTask = await createTask(
      tempAccount.id,
      "临时加号专题：阳台防水封窗实拍",
      "贵阳观山湖阳台封窗立柱打胶工艺实拍，窗台石外倾导水防倒灌，雨季不积水。",
    );
    const acc2Task = await createTask(
      acc2.id,
      "固定号2：厨房吊顶龙骨验收",
      "贵阳南明区铝扣板集成吊顶轻钢龙骨间距检查，烟道止逆阀密封处理要点总结。",
    );

    const tempSchedRes = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pc1.headers,
      payload: {
        accountId: tempAccount.id,
        scheduleDateBj: "2026-12-08",
        taskId: tempTask.id,
        sourceType: "new_today",
      },
    });
    assert.equal(tempSchedRes.statusCode, 201);
    const tempSched = DailyScheduleMutationResponseSchema.parse(tempSchedRes.json()).schedule;
    assert.equal(tempSched.isTempAdded, true);

    const acc2Sched = DailyScheduleMutationResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/schedules/daily",
          headers: pc1.headers,
          payload: {
            accountId: acc2.id,
            scheduleDateBj: "2026-12-08",
            taskId: acc2Task.id,
            sourceType: "new_today",
          },
        })
      ).json(),
    ).schedule;

    const pauseRes = await app.inject({
      method: "POST",
      url: `/api/schedules/${acc2Sched.id}/pause`,
      headers: pc1.headers,
      payload: { expectedVersion: acc2Sched.version, reason: "今日工地停电暂缓发帖" },
    });
    assert.equal(pauseRes.statusCode, 200);
    assert.equal(DailyScheduleMutationResponseSchema.parse(pauseRes.json()).schedule.status, "paused");

    const boardToday = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-08",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    assert.equal(boardToday.rows.length, 21); // 20 fixed + 1 temp
    assert.equal(boardToday.summary.tempAddedCount, 1);
    assert.equal(boardToday.summary.pausedCount, 1);

    const boardTomorrow = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-09",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    assert.equal(boardTomorrow.rows.length, 20); // Tomorrow restores exact 20 fixed accounts!
    assert.equal(boardTomorrow.summary.tempAddedCount, 0);
    assert.equal(boardTomorrow.summary.pausedCount, 0);
    console.log(
      "PASS [3/10]: Temp-add & pause apply only to 2026-12-08; next day (2026-12-09) automatically restores fixed 20 accounts.",
    );

    // 4. Dual-device concurrent same-account same-day scheduling race -> strictly 1x 201, 1x 409 SCHEDULE_CONFLICT
    const acc3 = fixedAccounts[2]!;
    const raceTask1 = await createTask(
      acc3.id,
      "双端并发排期稿件甲：客厅通铺木纹砖",
      "贵阳云岩区客餐厅木纹砖三七分错缝铺贴全流程，留缝两毫米配同色环氧彩砂耐脏好打理。",
    );
    const raceTask2 = await createTask(
      acc3.id,
      "双端并发排期稿件乙：玄关柜隐形灯带",
      "贵阳乌当区入户定制鞋柜预埋变压器与铝槽感应灯带，夜间进门自动亮灯不刺眼。",
    );

    const [r1, r2] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/schedules/daily",
        headers: pc1.headers,
        payload: {
          accountId: acc3.id,
          scheduleDateBj: "2026-12-08",
          taskId: raceTask1.id,
          sourceType: "new_today",
        },
      }),
      app.inject({
        method: "POST",
        url: "/api/schedules/daily",
        headers: pc2.headers,
        payload: {
          accountId: acc3.id,
          scheduleDateBj: "2026-12-08",
          taskId: raceTask2.id,
          sourceType: "new_today",
        },
      }),
    ]);

    const sortedStatuses = [r1.statusCode, r2.statusCode].sort();
    assert.deepEqual(sortedStatuses, [201, 409]);
    const winnerRes = r1.statusCode === 201 ? r1 : r2;
    const loserRes = r1.statusCode === 409 ? r1 : r2;
    const winnerSchedule = DailyScheduleMutationResponseSchema.parse(winnerRes.json()).schedule;
    const conflictPayload = ScheduleConflictErrorSchema.parse(loserRes.json());
    assert.equal(conflictPayload.code, "SCHEDULE_CONFLICT");
    assert.equal(conflictPayload.existingScheduleId, winnerSchedule.id);
    assert.equal(conflictPayload.existingVersion, 1);
    console.log(
      "PASS [4/10]: Dual-device concurrent race enforced single winner (201) & frozen 409 SCHEDULE_CONFLICT on loser.",
    );

    // 5. Explicit replacement confirmation with expectedVersion -> preserves replaced unpublished task & logs 'replaced'
    const staleReplace = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pc2.headers,
      payload: {
        accountId: acc3.id,
        scheduleDateBj: "2026-12-08",
        taskId: winnerSchedule.taskId === raceTask1.id ? raceTask2.id : raceTask1.id,
        sourceType: "new_today",
        replaceExisting: true,
        expectedVersion: 99,
      },
    });
    assert.equal(staleReplace.statusCode, 409);
    assert.equal(ScheduleConflictErrorSchema.parse(staleReplace.json()).existingVersion, 1);

    const newTaskIdForReplace =
      winnerSchedule.taskId === raceTask1.id ? raceTask2.id : raceTask1.id;
    const oldTaskIdReplaced = winnerSchedule.taskId;
    const replaceOk = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pc2.headers,
      payload: {
        accountId: acc3.id,
        scheduleDateBj: "2026-12-08",
        taskId: newTaskIdForReplace,
        sourceType: "new_today",
        replaceExisting: true,
        expectedVersion: 1,
        reason: "确认改发另一篇热门选题",
      },
    });
    assert.equal(replaceOk.statusCode, 200);
    const replacedData = DailyScheduleMutationResponseSchema.parse(replaceOk.json());
    assert.equal(replacedData.action, "replaced");
    assert.equal(replacedData.schedule.version, 2);
    assert.equal(replacedData.replacedTaskId, oldTaskIdReplaced);

    // Verify replaced unpublished task is preserved intact
    const oldTaskStillAlive = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${oldTaskIdReplaced}`,
          headers: pc1.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(oldTaskStillAlive.workStatus, "editing");
    console.log(
      "PASS [5/10]: Explicit replaceExisting+expectedVersion incremented version (1->2), preserved old draft & logged audit.",
    );

    // 6. Pause & resume version guard + audit trail
    const stalePause = await app.inject({
      method: "POST",
      url: `/api/schedules/${acc2Sched.id}/resume`,
      headers: pc1.headers,
      payload: { expectedVersion: 1 }, // already version 2 after pause!
    });
    assert.equal(stalePause.statusCode, 409);
    assert.equal(ScheduleConflictErrorSchema.parse(stalePause.json()).code, "SCHEDULE_CONFLICT");

    const resumeOk = await app.inject({
      method: "POST",
      url: `/api/schedules/${acc2Sched.id}/resume`,
      headers: pc1.headers,
      payload: { expectedVersion: 2, reason: "工地恢复供电继续发帖" },
    });
    assert.equal(resumeOk.statusCode, 200);
    const resumedSched = DailyScheduleMutationResponseSchema.parse(resumeOk.json()).schedule;
    assert.equal(resumedSched.status, "planned");
    assert.equal(resumedSched.version, 3);
    console.log(
      "PASS [6/10]: Pause & resume enforced optimistic expectedVersion lock & transitioned planned->paused->planned.",
    );

    // 7. Cross-day carry-over ("今天发这篇") keeps original approvedDateBj & still enforces 428 cross-day price confirm
    const acc1BoardRow = boardToday.rows.find((r) => r.accountId === acc1.id);
    assert.equal(acc1BoardRow?.carryOverCandidates.length, 1);
    assert.equal(acc1BoardRow?.carryOverCandidates[0]?.taskId, yesterdayPricedTask.id);
    assert.equal(acc1BoardRow?.carryOverCandidates[0]?.activeReleaseApprovedDateBj, "2026-12-07");

    const carryOverRes = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pc1.headers,
      payload: {
        accountId: acc1.id,
        scheduleDateBj: "2026-12-08",
        taskId: yesterdayPricedTask.id,
        sourceType: "carry_over",
      },
    });
    assert.equal(carryOverRes.statusCode, 201);
    const carryOverSched = DailyScheduleMutationResponseSchema.parse(carryOverRes.json()).schedule;
    assert.equal(carryOverSched.sourceType, "carry_over");
    assert.equal(carryOverSched.activeReleaseApprovedDateBj, "2026-12-07");

    // Claiming yesterday's priced release today MUST still trigger 428 PRICE_CONFIRM_REQUIRED!
    const claimCopy428 = await app.inject({
      method: "GET",
      url: `/api/releases/${yesterdayRelease.id}/copy`,
      headers: pc1.readHeaders,
    });
    assert.equal(claimCopy428.statusCode, 428);
    assert.equal(PriceConfirmRequiredErrorSchema.parse(claimCopy428.json()).approvedDateBj, "2026-12-07");
    console.log(
      "PASS [7/10]: Cross-day carry-over preserved approvedDateBj=2026-12-07 & retained 428 cross-day price guard.",
    );

    // 8. "今天另选题" replaces today's schedule while keeping yesterday's ready release intact & claimable
    const todayNewTask = await createTask(
      acc1.id,
      "今天另选题：卧室石膏线防开裂细节",
      "贵阳白云区主卧顶面双眼皮石膏板叠级做法，转角整板裁切配牛皮纸嵌缝防收缩裂纹。",
    );
    const todayNewRelease = await approveTask(todayNewTask.id);

    const switchTopicRes = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: pc1.headers,
      payload: {
        accountId: acc1.id,
        scheduleDateBj: "2026-12-08",
        taskId: todayNewTask.id,
        sourceType: "new_today",
        replaceExisting: true,
        expectedVersion: carryOverSched.version,
        reason: "今天另选题，昨日旧稿保留继续可领",
      },
    });
    assert.equal(switchTopicRes.statusCode, 200);

    // Yesterday's release is STILL active & claimable (428 proves it's active, not suspended/deleted)!
    const oldStillActive = await app.inject({
      method: "GET",
      url: `/api/releases/${yesterdayRelease.id}/copy`,
      headers: pc1.readHeaders,
    });
    assert.equal(oldStillActive.statusCode, 428);
    console.log(
      "PASS [8/10]: '今天另选题' updated today's schedule while keeping yesterday's ready release claimable.",
    );

    // 9. Manual publish confirmation syncs ONLY the effective Beijing publish date (PRD §7.1)
    // First backfill yesterday's release as published YESTERDAY (2026-12-07) -> today's publishedCount MUST remain 0!
    const pubYesterday = await app.inject({
      method: "POST",
      url: `/api/releases/${yesterdayRelease.id}/publish`,
      headers: pc1.headers,
      payload: {
        platformPublishedAt: "2026-12-07T08:00:00.000Z", // 2026-12-07 16:00 BJ
      },
    });
    assert.equal(pubYesterday.statusCode, 200);
    assert.equal(ConfirmPublishResponseSchema.parse(pubYesterday.json()).record.effectivePublishDateBj, "2026-12-07");

    const boardAfterYesterdayPub = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-08",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    assert.equal(boardAfterYesterdayPub.summary.publishedCount, 0);

    // Now confirm TODAY's scheduled release -> today's schedule transitions planned -> published & logs 'published' event!
    const pubToday = await app.inject({
      method: "POST",
      url: `/api/releases/${todayNewRelease.id}/publish`,
      headers: pc1.headers,
      payload: {},
    });
    assert.equal(pubToday.statusCode, 200);

    const boardAfterTodayPub = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-08",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    assert.equal(boardAfterTodayPub.summary.publishedCount, 1);

    const eventsAll = DailyScheduleEventListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/events?date=2026-12-08&pageSize=50",
          headers: pc1.readHeaders,
        })
      ).json(),
    );
    const eventTypes = new Set(eventsAll.items.map((e) => e.eventType));
    assert.ok(eventTypes.has("created"));
    assert.ok(eventTypes.has("replaced"));
    assert.ok(eventTypes.has("paused"));
    assert.ok(eventTypes.has("resumed"));
    assert.ok(eventTypes.has("published"));
    console.log(
      "PASS [9/10]: Backdating yesterday's publish left today's publishedCount=0; today's publish synced schedule->published & full 5-type audit trail.",
    );

    // 10. Mobile phone-group isolation & cross-user isolation
    const groupA = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/phone-groups",
          headers: pc1.headers,
          payload: { name: "排期隔离手机A", accountIds: [acc1.id] },
        })
      ).json(),
    ).phoneGroup;
    const tokenA = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${groupA.id}/bind-tokens`,
          headers: pc1.headers,
        })
      ).json(),
    );
    const bindMobileA = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.9.1",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: tokenA.bindCode,
        deviceName: "Phone-Sched-A",
        username: "sched_owner",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(bindMobileA.statusCode, 200);
    const mobileACookie = extractCookieValue(bindMobileA.headers["set-cookie"], "wi_session");
    const mobileACsrf = BindDeviceResponseSchema.parse(bindMobileA.json()).csrfToken;

    const mobileBoard = DailyScheduleBoardResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/schedules/daily?date=2026-12-08",
          headers: { cookie: `wi_session=${mobileACookie}` },
        })
      ).json(),
    );
    assert.equal(mobileBoard.enforcedPhoneGroupId, groupA.id);
    assert.equal(mobileBoard.rows.length, 1);
    assert.equal(mobileBoard.rows[0]?.accountId, acc1.id);

    const mobileForeignSchedule = await app.inject({
      method: "POST",
      url: "/api/schedules/daily",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileACookie}`,
        "x-csrf-token": mobileACsrf,
      },
      payload: {
        accountId: acc2.id,
        scheduleDateBj: "2026-12-09",
        taskId: acc2Task.id,
      },
    });
    assert.equal(mobileForeignSchedule.statusCode, 403);

    const crossUserPause = await app.inject({
      method: "POST",
      url: `/api/schedules/${acc2Sched.id}/pause`,
      headers: pcOther.headers,
      payload: {},
    });
    assert.equal(crossUserPause.statusCode, 404);
    console.log(
      "PASS [10/10]: Mobile phone-group isolation (403) & cross-user isolation (404) verified on schedules.",
    );
    console.log("ALL 10 PG 16 DAILY SCHEDULES, CONCURRENCY & AUDIT INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 schedules integration test failed:", error);
  process.exitCode = 1;
});
