import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AuthSecurityErrorSchema,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  HTTP_STATUS_BY_HIGH_RISK_CODE,
  HighRiskErrorSchema,
  ImageGenerationAttemptResponseSchema,
  PaginationQuerySchema,
  PriceConfirmRequiredErrorSchema,
  ReleaseClaimErrorSchema,
  ScheduleConflictErrorSchema,
  ScheduleReplaceConfirmationSchema,
  createPaginatedResponseSchema,
} from "./index.js";

const SAMPLE_UUID_1 = "11111111-1111-4111-8111-111111111111";
const SAMPLE_UUID_2 = "22222222-2222-4222-8222-222222222222";
const SAMPLE_UUID_3 = "33333333-3333-4333-8333-333333333333";
const SAMPLE_SHA256 = "a".repeat(64);

describe("shared pagination and generic error contracts", () => {
  it("coerces pagination queries and validates paginated responses", () => {
    const query = PaginationQuerySchema.parse({ page: "2", pageSize: "50" });
    expect(query).toEqual({ page: 2, pageSize: 50 });

    const schema = createPaginatedResponseSchema(z.object({ id: z.string() }));
    const parsed = schema.parse({
      items: [{ id: "1" }],
      pagination: { page: 2, pageSize: 50, total: 51, totalPages: 2 },
      requestId: "req-1",
    });
    expect(parsed.items).toHaveLength(1);
  });

  it("parses standard generic API errors", () => {
    const err = GenericApiErrorSchema.parse({
      code: "VALIDATION_ERROR",
      message: "Invalid request payload",
      requestId: "req-err-1",
      details: [{ path: "body.pageSize", message: "Must be <= 100" }],
    });
    expect(err.code).toBe("VALIDATION_ERROR");
  });
});

describe("6 frozen high-risk contracts (Spec §2.9)", () => {
  it("1. validates 403 CSRF_INVALID and DEVICE_REVOKED rules", () => {
    expect(HTTP_STATUS_BY_HIGH_RISK_CODE.CSRF_INVALID).toBe(403);
    expect(HTTP_STATUS_BY_HIGH_RISK_CODE.DEVICE_REVOKED).toBe(403);

    expect(
      AuthSecurityErrorSchema.parse({
        code: "CSRF_INVALID",
        message: "CSRF token mismatch",
        requestId: "req-csrf",
        requiresRelogin: false,
      }).code,
    ).toBe("CSRF_INVALID");

    expect(
      AuthSecurityErrorSchema.parse({
        code: "DEVICE_REVOKED",
        message: "Device session revoked",
        requestId: "req-revoked",
        requiresRelogin: true,
      }).requiresRelogin,
    ).toBe(true);

    expect(
      AuthSecurityErrorSchema.safeParse({
        code: "DEVICE_REVOKED",
        message: "Device session revoked",
        requestId: "req-revoked",
        requiresRelogin: false,
      }).success,
    ).toBe(false);
  });

  it("2. validates 409 RELEASE_SUSPENDED and RELEASE_SUPERSEDED rules", () => {
    const suspended = ReleaseClaimErrorSchema.parse({
      code: "RELEASE_SUSPENDED",
      message: "Release suspended during revision",
      requestId: "req-rel-1",
      taskId: SAMPLE_UUID_1,
      requestedReleaseId: SAMPLE_UUID_2,
      activeReleaseId: null,
      taskWorkStatus: "editing",
      canArchiveOldRelease: true,
    });
    expect(suspended.activeReleaseId).toBeNull();

    const superseded = ReleaseClaimErrorSchema.parse({
      code: "RELEASE_SUPERSEDED",
      message: "New release V2 is active",
      requestId: "req-rel-2",
      taskId: SAMPLE_UUID_1,
      requestedReleaseId: SAMPLE_UUID_2,
      activeReleaseId: SAMPLE_UUID_3,
      taskWorkStatus: "ready_to_publish",
      canArchiveOldRelease: true,
    });
    expect(superseded.activeReleaseId).toBe(SAMPLE_UUID_3);

    expect(
      ReleaseClaimErrorSchema.safeParse({
        code: "RELEASE_SUPERSEDED",
        message: "Missing active release",
        requestId: "req-rel-3",
        taskId: SAMPLE_UUID_1,
        requestedReleaseId: SAMPLE_UUID_2,
        activeReleaseId: null,
        taskWorkStatus: "ready_to_publish",
        canArchiveOldRelease: true,
      }).success,
    ).toBe(false);
  });

  it("3. validates 428 PRICE_CONFIRM_REQUIRED cross-day and quoteVersion consistency", () => {
    expect(HTTP_STATUS_BY_HIGH_RISK_CODE.PRICE_CONFIRM_REQUIRED).toBe(428);

    const parsed = PriceConfirmRequiredErrorSchema.parse({
      code: "PRICE_CONFIRM_REQUIRED",
      message: "Confirm today price before claiming release",
      requestId: "req-price-1",
      releaseId: SAMPLE_UUID_1,
      approvedDateBj: "2026-11-26",
      todayDateBj: "2026-11-27",
      quoteVersion: 3,
      quoteSnapshot: {
        quoteVersion: 3,
        items: [{ itemName: "贴砖人工", amountText: "65", unit: "元/平" }],
      },
    });
    expect(parsed.quoteSnapshot.currency).toBe("CNY");

    // Same-day must be rejected
    expect(
      PriceConfirmRequiredErrorSchema.safeParse({
        code: "PRICE_CONFIRM_REQUIRED",
        message: "Invalid same day",
        requestId: "req-price-2",
        releaseId: SAMPLE_UUID_1,
        approvedDateBj: "2026-11-27",
        todayDateBj: "2026-11-27",
        quoteVersion: 3,
        quoteSnapshot: {
          quoteVersion: 3,
          items: [{ itemName: "贴砖人工", amountText: "65", unit: "元/平" }],
        },
      }).success,
    ).toBe(false);

    // Mismatched snapshot quoteVersion must be rejected
    expect(
      PriceConfirmRequiredErrorSchema.safeParse({
        code: "PRICE_CONFIRM_REQUIRED",
        message: "Mismatched version",
        requestId: "req-price-3",
        releaseId: SAMPLE_UUID_1,
        approvedDateBj: "2026-11-26",
        todayDateBj: "2026-11-27",
        quoteVersion: 3,
        quoteSnapshot: {
          quoteVersion: 2,
          items: [{ itemName: "贴砖人工", amountText: "65", unit: "元/平" }],
        },
      }).success,
    ).toBe(false);
  });

  it("4. validates 409 DRAFT_REVISION_CONFLICT with conflictBackupVersionId", () => {
    const parsed = DraftRevisionConflictErrorSchema.parse({
      code: "DRAFT_REVISION_CONFLICT",
      message: "Draft updated on another device",
      requestId: "req-draft-1",
      taskId: SAMPLE_UUID_1,
      clientRevision: 4,
      serverRevision: 5,
      serverDraft: {
        title: "杭州瓦工贴砖实拍",
        body: "今天分享卫生间干湿分离贴砖细节",
        hashtags: ["杭州装修", "瓦工"],
        contentHash: SAMPLE_SHA256,
        updatedAt: "2026-11-27T10:00:00.000Z",
        updatedByDeviceId: SAMPLE_UUID_2,
      },
      conflictBackupVersionId: SAMPLE_UUID_3,
    });
    expect(parsed.conflictBackupVersionId).toBe(SAMPLE_UUID_3);

    expect(
      DraftRevisionConflictErrorSchema.safeParse({
        code: "DRAFT_REVISION_CONFLICT",
        message: "Invalid revision ordering",
        requestId: "req-draft-2",
        taskId: SAMPLE_UUID_1,
        clientRevision: 5,
        serverRevision: 5,
        serverDraft: {
          title: "t",
          body: "b",
          hashtags: [],
          contentHash: SAMPLE_SHA256,
          updatedAt: "2026-11-27T10:00:00.000Z",
          updatedByDeviceId: null,
        },
        conflictBackupVersionId: SAMPLE_UUID_3,
      }).success,
    ).toBe(false);
  });

  it("5. validates 409 SCHEDULE_CONFLICT and explicit replace confirmation", () => {
    const conflict = ScheduleConflictErrorSchema.parse({
      code: "SCHEDULE_CONFLICT",
      message: "Account already has a planned task today",
      requestId: "req-sched-1",
      accountId: SAMPLE_UUID_1,
      platform: "xhs",
      scheduleDateBj: "2026-11-27",
      existingScheduleId: SAMPLE_UUID_2,
      existingTaskId: SAMPLE_UUID_3,
      existingTaskTitle: "老房翻新瓦工报价",
      existingVersion: 2,
    });
    expect(conflict.platform).toBe("xhs");

    const confirm = ScheduleReplaceConfirmationSchema.parse({
      replaceExisting: true,
      expectedVersion: 2,
      reason: "改发今天刚拍的完工图",
    });
    expect(confirm.replaceExisting).toBe(true);

    expect(HighRiskErrorSchema.safeParse(conflict).success).toBe(true);
  });

  it("6. validates image generation idempotent response and uncertain_timeout guard", () => {
    const reused = ImageGenerationAttemptResponseSchema.parse({
      requestId: "req-img-1",
      attemptId: SAMPLE_UUID_1,
      taskId: SAMPLE_UUID_2,
      slotId: SAMPLE_UUID_3,
      attemptNo: 1,
      idempotencyKey: SAMPLE_SHA256,
      reused: true,
      status: "running",
      slotEpochAtStart: 0,
      supportsJobQuery: false,
      requiresManualRetryConfirm: false,
    });
    expect(reused.reused).toBe(true);

    const uncertain = ImageGenerationAttemptResponseSchema.parse({
      requestId: "req-img-2",
      attemptId: SAMPLE_UUID_1,
      taskId: SAMPLE_UUID_2,
      slotId: SAMPLE_UUID_3,
      attemptNo: 1,
      idempotencyKey: SAMPLE_SHA256,
      reused: true,
      status: "uncertain_timeout",
      slotEpochAtStart: 0,
      supportsJobQuery: false,
      requiresManualRetryConfirm: true,
    });
    expect(uncertain.requiresManualRetryConfirm).toBe(true);

    expect(
      ImageGenerationAttemptResponseSchema.safeParse({
        requestId: "req-img-3",
        attemptId: SAMPLE_UUID_1,
        taskId: SAMPLE_UUID_2,
        slotId: SAMPLE_UUID_3,
        attemptNo: 1,
        idempotencyKey: SAMPLE_SHA256,
        reused: false,
        status: "uncertain_timeout",
        slotEpochAtStart: 0,
        supportsJobQuery: false,
        requiresManualRetryConfirm: false,
      }).success,
    ).toBe(false);
  });
});
