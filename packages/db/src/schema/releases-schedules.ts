import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  accounts,
  riskWordRuleVersions,
  templates,
  toolConnections,
  users,
} from "./core.js";
import { devices } from "./devices.js";
import { patrolRuns, referencePosts } from "./patrol.js";
import { mediaAssets, taskCopyVersions, tasks } from "./tasks.js";

export const dailySchedules = pgTable(
  "daily_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    accountId: uuid("account_id").notNull(),
    platform: text("platform").notNull(),
    scheduleDate: date("schedule_date").notNull(),
    taskId: uuid("task_id").notNull(),
    sourceType: text("source_type").default("new_today").notNull(),
    status: text("status").default("planned").notNull(),
    isTempAdded: boolean("is_temp_added").default(false).notNull(),
    version: integer("version").default(1).notNull(),
    updatedByDeviceId: uuid("updated_by_device_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_daily_schedules_account_platform_date").on(
      table.accountId,
      table.platform,
      table.scheduleDate,
    ),
    unique("uq_daily_schedules_id_owner_account_platform_date").on(
      table.id,
      table.ownerUserId,
      table.accountId,
      table.platform,
      table.scheduleDate,
    ),
    foreignKey({
      name: "fk_daily_schedules_account",
      columns: [table.accountId, table.ownerUserId, table.platform],
      foreignColumns: [accounts.id, accounts.ownerUserId, accounts.platform],
    }),
    foreignKey({
      name: "fk_daily_schedules_task",
      columns: [table.taskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [tasks.id, tasks.ownerUserId, tasks.accountId, tasks.platform],
    }),
    foreignKey({
      name: "fk_daily_schedules_device",
      columns: [table.updatedByDeviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
    check("chk_daily_schedules_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_daily_schedules_source_type",
      sql`${table.sourceType} IN ('new_today', 'carry_over')`,
    ),
    check("chk_daily_schedules_status", sql`${table.status} IN ('planned', 'paused', 'published')`),
  ],
);

export const dailyScheduleEvents = pgTable(
  "daily_schedule_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    scheduleId: uuid("schedule_id").notNull(),
    accountId: uuid("account_id").notNull(),
    platform: text("platform").notNull(),
    scheduleDate: date("schedule_date").notNull(),
    eventType: text("event_type").notNull(),
    oldTaskId: uuid("old_task_id"),
    newTaskId: uuid("new_task_id"),
    oldSourceType: text("old_source_type"),
    newSourceType: text("new_source_type"),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    actorDeviceId: uuid("actor_device_id"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_daily_schedule_events_schedule",
      columns: [
        table.scheduleId,
        table.ownerUserId,
        table.accountId,
        table.platform,
        table.scheduleDate,
      ],
      foreignColumns: [
        dailySchedules.id,
        dailySchedules.ownerUserId,
        dailySchedules.accountId,
        dailySchedules.platform,
        dailySchedules.scheduleDate,
      ],
    }),
    foreignKey({
      name: "fk_daily_schedule_events_account",
      columns: [table.accountId, table.ownerUserId, table.platform],
      foreignColumns: [accounts.id, accounts.ownerUserId, accounts.platform],
    }),
    foreignKey({
      name: "fk_daily_schedule_events_old_task",
      columns: [table.oldTaskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [tasks.id, tasks.ownerUserId, tasks.accountId, tasks.platform],
    }),
    foreignKey({
      name: "fk_daily_schedule_events_new_task",
      columns: [table.newTaskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [tasks.id, tasks.ownerUserId, tasks.accountId, tasks.platform],
    }),
    foreignKey({
      name: "fk_daily_schedule_events_actor_device",
      columns: [table.actorDeviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
    check("chk_daily_schedule_events_actor", sql`${table.actorUserId} = ${table.ownerUserId}`),
    check(
      "chk_daily_schedule_events_type",
      sql`${table.eventType} IN ('created', 'replaced', 'paused', 'resumed', 'published')`,
    ),
  ],
);

export const checkRuns = pgTable(
  "check_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    taskId: uuid("task_id").notNull(),
    copyVersionId: uuid("copy_version_id"),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    checkType: text("check_type").notNull(),
    ruleVersionId: uuid("rule_version_id"),
    toolConnectionId: uuid("tool_connection_id"),
    status: text("status").notNull(),
    charCount: integer("char_count"),
    placeholderHits: jsonb("placeholder_hits").$type<unknown[]>().default([]).notNull(),
    riskHits: jsonb("risk_hits").$type<unknown[]>().default([]).notNull(),
    dupNumerator: integer("dup_numerator"),
    dupDenominator: integer("dup_denominator"),
    dupRatio: numeric("dup_ratio"),
    dupMatches: jsonb("dup_matches").$type<unknown[]>().default([]).notNull(),
    sanitizedResult: jsonb("sanitized_result").$type<Record<string, unknown>>().default({}).notNull(),
    reviewerOverrides: jsonb("reviewer_overrides")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_check_runs_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_check_runs_copy_version",
      columns: [table.copyVersionId, table.taskId, table.ownerUserId],
      foreignColumns: [taskCopyVersions.id, taskCopyVersions.taskId, taskCopyVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_check_runs_rule_version",
      columns: [table.ruleVersionId, table.ownerUserId],
      foreignColumns: [riskWordRuleVersions.id, riskWordRuleVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_check_runs_tool_connection",
      columns: [table.toolConnectionId, table.ownerUserId],
      foreignColumns: [toolConnections.id, toolConnections.ownerUserId],
    }),
    check(
      "chk_check_runs_type",
      sql`${table.checkType} IN ('builtin', 'lingke_api', 'lingke_manual', 'mcp')`,
    ),
    check("chk_check_runs_status", sql`${table.status} IN ('passed', 'warn', 'blocked', 'failed')`),
  ],
);

export const taskReleases = pgTable(
  "task_releases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").notNull(),
    taskId: uuid("task_id").notNull(),
    releaseNo: integer("release_no").notNull(),
    copyVersionId: uuid("copy_version_id").notNull(),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    titleSnapshot: text("title_snapshot").notNull(),
    bodySnapshot: text("body_snapshot").notNull(),
    hashtagsSnapshot: jsonb("hashtags_snapshot").$type<string[]>().default([]).notNull(),
    quoteSnapshot: jsonb("quote_snapshot").$type<Record<string, unknown>>().default({}).notNull(),
    quoteVersion: integer("quote_version").notNull(),
    hasPrice: boolean("has_price").default(false).notNull(),
    releaseStatus: text("release_status").default("active").notNull(),
    wasEverClaimable: boolean("was_ever_claimable").default(true).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).defaultNow().notNull(),
    approvedDateBj: date("approved_date_bj").notNull(),
  },
  (table) => [
    unique("uq_task_releases_task_no").on(table.taskId, table.releaseNo),
    unique("uq_task_releases_id_task").on(table.id, table.taskId),
    unique("uq_task_releases_id_owner").on(table.id, table.ownerUserId),
    unique("uq_task_releases_id_task_owner").on(table.id, table.taskId, table.ownerUserId),
    unique("uq_task_releases_id_task_owner_account_platform").on(
      table.id,
      table.taskId,
      table.ownerUserId,
      table.accountId,
      table.platform,
    ),
    uniqueIndex("uq_task_releases_active_task")
      .on(table.taskId)
      .where(sql`${table.releaseStatus} = 'active'`),
    foreignKey({
      name: "fk_task_releases_task",
      columns: [table.taskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [tasks.id, tasks.ownerUserId, tasks.accountId, tasks.platform],
    }),
    foreignKey({
      name: "fk_task_releases_copy_version",
      columns: [table.copyVersionId, table.taskId, table.ownerUserId],
      foreignColumns: [taskCopyVersions.id, taskCopyVersions.taskId, taskCopyVersions.ownerUserId],
    }),
    check("chk_task_releases_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_task_releases_status",
      sql`${table.releaseStatus} IN ('active', 'suspended', 'superseded', 'published')`,
    ),
  ],
);

export const releaseAssets = pgTable(
  "release_assets",
  {
    releaseId: uuid("release_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    taskId: uuid("task_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    sortOrder: integer("sort_order").notNull(),
    isCover: boolean("is_cover").default(false).notNull(),
    boundQuoteVersion: integer("bound_quote_version"),
    auditSnapshot: jsonb("audit_snapshot").$type<Record<string, unknown>>().default({}).notNull(),
  },
  (table) => [
    primaryKey({ name: "pk_release_assets", columns: [table.releaseId, table.assetId] }),
    unique("uq_release_assets_release_sort").on(table.releaseId, table.sortOrder),
    uniqueIndex("uq_release_assets_cover")
      .on(table.releaseId)
      .where(sql`${table.isCover} = true`),
    foreignKey({
      name: "fk_release_assets_release_task_owner",
      columns: [table.releaseId, table.taskId, table.ownerUserId],
      foreignColumns: [taskReleases.id, taskReleases.taskId, taskReleases.ownerUserId],
    }).onDelete("restrict"),
    foreignKey({
      name: "fk_release_assets_asset_task_owner",
      columns: [table.assetId, table.taskId, table.ownerUserId],
      foreignColumns: [mediaAssets.id, mediaAssets.taskId, mediaAssets.ownerUserId],
    }).onDelete("restrict"),
  ],
);

export const releaseDailyPriceConfirmations = pgTable(
  "release_daily_price_confirmations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    releaseId: uuid("release_id").notNull(),
    confirmDateBj: date("confirm_date_bj").notNull(),
    confirmedByDeviceId: uuid("confirmed_by_device_id").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_release_daily_price_confirm_release_date").on(table.releaseId, table.confirmDateBj),
    foreignKey({
      name: "fk_release_daily_price_confirm_release",
      columns: [table.releaseId, table.ownerUserId],
      foreignColumns: [taskReleases.id, taskReleases.ownerUserId],
    }),
    foreignKey({
      name: "fk_release_daily_price_confirm_device",
      columns: [table.confirmedByDeviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
  ],
);

export const publishRecords = pgTable(
  "publish_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").notNull(),
    taskId: uuid("task_id").notNull(),
    releaseId: uuid("release_id").notNull(),
    isPrimary: boolean("is_primary").default(true).notNull(),
    confirmMethod: text("confirm_method").notNull(),
    platformPostId: text("platform_post_id"),
    platformPostUrl: text("platform_post_url"),
    platformPublishedAt: timestamp("platform_published_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_publish_records_release").on(table.releaseId),
    uniqueIndex("uq_publish_records_platform_post")
      .on(table.platform, table.platformPostId)
      .where(sql`${table.platformPostId} IS NOT NULL`),
    uniqueIndex("uq_publish_records_primary_task_platform")
      .on(table.taskId, table.platform)
      .where(sql`${table.isPrimary} = true`),
    foreignKey({
      name: "fk_publish_records_release_full",
      columns: [table.releaseId, table.taskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [
        taskReleases.id,
        taskReleases.taskId,
        taskReleases.ownerUserId,
        taskReleases.accountId,
        taskReleases.platform,
      ],
    }),
    check("chk_publish_records_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_publish_records_confirm_method",
      sql`${table.confirmMethod} IN ('manual', 'patrol_match')`,
    ),
  ],
);

export const publishMatchCandidates = pgTable(
  "publish_match_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").notNull(),
    taskId: uuid("task_id").notNull(),
    matchedReleaseId: uuid("matched_release_id").notNull(),
    matchedPostId: uuid("matched_post_id").notNull(),
    firstPatrolRunId: uuid("first_patrol_run_id"),
    lastPatrolRunId: uuid("last_patrol_run_id"),
    similarityScore: numeric("similarity_score").notNull(),
    status: text("status").default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_publish_match_candidates_quad").on(
      table.platform,
      table.taskId,
      table.matchedReleaseId,
      table.matchedPostId,
    ),
    foreignKey({
      name: "fk_publish_match_candidates_task",
      columns: [table.taskId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [tasks.id, tasks.ownerUserId, tasks.accountId, tasks.platform],
    }),
    foreignKey({
      name: "fk_publish_match_candidates_release",
      columns: [
        table.matchedReleaseId,
        table.taskId,
        table.ownerUserId,
        table.accountId,
        table.platform,
      ],
      foreignColumns: [
        taskReleases.id,
        taskReleases.taskId,
        taskReleases.ownerUserId,
        taskReleases.accountId,
        taskReleases.platform,
      ],
    }),
    foreignKey({
      name: "fk_publish_match_candidates_post",
      columns: [table.matchedPostId, table.ownerUserId, table.accountId, table.platform],
      foreignColumns: [
        referencePosts.id,
        referencePosts.ownerUserId,
        referencePosts.accountId,
        referencePosts.platform,
      ],
    }),
    foreignKey({
      name: "fk_publish_match_candidates_first_patrol",
      columns: [table.firstPatrolRunId, table.ownerUserId, table.platform],
      foreignColumns: [patrolRuns.id, patrolRuns.ownerUserId, patrolRuns.platform],
    }),
    foreignKey({
      name: "fk_publish_match_candidates_last_patrol",
      columns: [table.lastPatrolRunId, table.ownerUserId, table.platform],
      foreignColumns: [patrolRuns.id, patrolRuns.ownerUserId, patrolRuns.platform],
    }),
    check(
      "chk_publish_match_candidates_status",
      sql`${table.status} IN ('pending', 'confirmed', 'dismissed')`,
    ),
    check(
      "chk_publish_match_candidates_confirmed_refs",
      sql`${table.status} <> 'confirmed' OR (${table.matchedReleaseId} IS NOT NULL AND ${table.matchedPostId} IS NOT NULL)`,
    ),
  ],
);

export const buttonBindings = pgTable(
  "button_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    buttonKey: text("button_key").notNull(),
    targetType: text("target_type").notNull(),
    targetTemplateId: uuid("target_template_id"),
    targetConnectionId: uuid("target_connection_id"),
    mcpToolName: text("mcp_tool_name"),
    contractHash: char("contract_hash", { length: 64 }),
    fieldMapping: jsonb("field_mapping").$type<Record<string, unknown>>().default({}).notNull(),
    status: text("status").default("disabled").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_button_bindings_template_owner",
      columns: [table.targetTemplateId, table.ownerUserId],
      foreignColumns: [templates.id, templates.ownerUserId],
    }),
    foreignKey({
      name: "fk_button_bindings_connection_owner",
      columns: [table.targetConnectionId, table.ownerUserId],
      foreignColumns: [toolConnections.id, toolConnections.ownerUserId],
    }),
    check(
      "chk_button_bindings_key",
      sql`${table.buttonKey} IN ('prepare_doubao', 'check_copy', 'prepare_images')`,
    ),
    check(
      "chk_button_bindings_target_xor",
      sql`(${table.targetType} = 'skill' AND ${table.targetTemplateId} IS NOT NULL AND ${table.targetConnectionId} IS NULL) OR (${table.targetType} = 'mcp' AND ${table.targetConnectionId} IS NOT NULL AND ${table.targetTemplateId} IS NULL)`,
    ),
    check(
      "chk_button_bindings_status",
      sql`${table.status} IN ('enabled', 'paused_contract_changed', 'disabled')`,
    ),
  ],
);

export const toolInvocationLogs = pgTable(
  "tool_invocation_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    taskId: uuid("task_id"),
    copyVersionId: uuid("copy_version_id"),
    connectionId: uuid("connection_id").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    requestSummary: jsonb("request_summary").$type<Record<string, unknown>>().default({}).notNull(),
    responseSummary: jsonb("response_summary").$type<Record<string, unknown>>().default({}).notNull(),
    sanitizedErrorCode: text("sanitized_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_tool_invocation_logs_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_tool_invocation_logs_copy_version",
      columns: [table.copyVersionId, table.taskId, table.ownerUserId],
      foreignColumns: [taskCopyVersions.id, taskCopyVersions.taskId, taskCopyVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_tool_invocation_logs_connection_owner",
      columns: [table.connectionId, table.ownerUserId],
      foreignColumns: [toolConnections.id, toolConnections.ownerUserId],
    }),
    check(
      "chk_tool_invocation_logs_copy_requires_task",
      sql`${table.copyVersionId} IS NULL OR ${table.taskId} IS NOT NULL`,
    ),
  ],
);

export const backupRuns = pgTable(
  "backup_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    backupDateBj: date("backup_date_bj").notNull(),
    target: text("target").notNull(),
    status: text("status").notNull(),
    storageKey: text("storage_key"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    verifiedOk: boolean("verified_ok").default(false).notNull(),
    errorSummary: text("error_summary"),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    check("chk_backup_runs_target", sql`${table.target} IN ('postgres', 's3_sync')`),
    check("chk_backup_runs_status", sql`${table.status} IN ('running', 'succeeded', 'failed')`),
  ],
);
