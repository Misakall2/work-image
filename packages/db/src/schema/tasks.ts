import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts, templateVersions, users } from "./core.js";
import { devices } from "./devices.js";
import { referencePostRevisions, referencePosts } from "./patrol.js";

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").notNull(),
    referencePostId: uuid("reference_post_id"),
    referencePostRevisionId: uuid("reference_post_revision_id"),
    topicGroupId: uuid("topic_group_id"),
    workStatus: text("work_status").default("pending_copy").notNull(),
    accountProfileSnapshot: jsonb("account_profile_snapshot")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    topicAngle: text("topic_angle"),
    tradeFocus: text("trade_focus"),
    openingHook: text("opening_hook"),
    mainSellingPoint: text("main_selling_point"),
    confirmedFacts: jsonb("confirmed_facts").$type<unknown[]>().default([]).notNull(),
    mustKeepItems: jsonb("must_keep_items").$type<unknown[]>().default([]).notNull(),
    selectedComments: jsonb("selected_comments").$type<unknown[]>().default([]).notNull(),
    imageMode: text("image_mode").default("before_after").notNull(),
    sharedSceneVars: jsonb("shared_scene_vars").$type<Record<string, unknown>>().default({}).notNull(),
    quoteVersion: integer("quote_version").default(1).notNull(),
    hasPrice: boolean("has_price").default(false).notNull(),
    // Deferred composite FKs to task_releases are added in migration 0001
    activeReleaseId: uuid("active_release_id"),
    latestPublishedReleaseId: uuid("latest_published_release_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_tasks_id_owner").on(table.id, table.ownerUserId),
    unique("uq_tasks_id_owner_account_platform").on(
      table.id,
      table.ownerUserId,
      table.accountId,
      table.platform,
    ),
    foreignKey({
      name: "fk_tasks_account_owner_platform",
      columns: [table.accountId, table.ownerUserId, table.platform],
      foreignColumns: [accounts.id, accounts.ownerUserId, accounts.platform],
    }),
    // Allows cross-account & cross-platform reference post reuse within the same owner_user_id
    foreignKey({
      name: "fk_tasks_reference_post_owner",
      columns: [table.referencePostId, table.ownerUserId],
      foreignColumns: [referencePosts.id, referencePosts.ownerUserId],
    }),
    foreignKey({
      name: "fk_tasks_reference_post_revision",
      columns: [table.referencePostRevisionId, table.referencePostId, table.ownerUserId],
      foreignColumns: [
        referencePostRevisions.id,
        referencePostRevisions.postId,
        referencePostRevisions.ownerUserId,
      ],
    }),
    check("chk_tasks_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_tasks_work_status",
      sql`${table.workStatus} IN ('pending_copy', 'editing', 'pending_review', 'ready_to_publish', 'completed')`,
    ),
    check("chk_tasks_image_mode", sql`${table.imageMode} IN ('before_after', 'standalone')`),
    check(
      "chk_tasks_ref_revision_requires_post",
      sql`${table.referencePostRevisionId} IS NULL OR ${table.referencePostId} IS NOT NULL`,
    ),
  ],
);

export const taskCopyDrafts = pgTable(
  "task_copy_drafts",
  {
    taskId: uuid("task_id").primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    title: text("title").default("").notNull(),
    body: text("body").default("").notNull(),
    hashtags: jsonb("hashtags").$type<string[]>().default([]).notNull(),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    doubaoPromptRendered: text("doubao_prompt_rendered"),
    templateVersionId: uuid("template_version_id"),
    batchToken: text("batch_token"),
    quoteVerifiedVersion: integer("quote_verified_version"),
    revision: integer("revision").default(1).notNull(),
    updatedByDeviceId: uuid("updated_by_device_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_task_copy_drafts_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_copy_drafts_template_version_owner",
      columns: [table.templateVersionId, table.ownerUserId],
      foreignColumns: [templateVersions.id, templateVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_copy_drafts_device_owner",
      columns: [table.updatedByDeviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
  ],
);

export const taskCopyVersions = pgTable(
  "task_copy_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    versionNo: integer("version_no").notNull(),
    versionKind: text("version_kind").notNull(),
    isCurrent: boolean("is_current").default(false).notNull(),
    title: text("title").default("").notNull(),
    body: text("body").default("").notNull(),
    hashtags: jsonb("hashtags").$type<string[]>().default([]).notNull(),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    doubaoPromptRendered: text("doubao_prompt_rendered"),
    templateVersionId: uuid("template_version_id"),
    createdByDeviceId: uuid("created_by_device_id"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_task_copy_versions_id_task_owner").on(table.id, table.taskId, table.ownerUserId),
    unique("uq_task_copy_versions_task_ver").on(table.taskId, table.versionNo),
    uniqueIndex("uq_task_copy_versions_current_task")
      .on(table.taskId)
      .where(sql`${table.isCurrent} = true`),
    foreignKey({
      name: "fk_task_copy_versions_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_copy_versions_template_version_owner",
      columns: [table.templateVersionId, table.ownerUserId],
      foreignColumns: [templateVersions.id, templateVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_copy_versions_device_owner",
      columns: [table.createdByDeviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
    check(
      "chk_task_copy_versions_kind",
      sql`${table.versionKind} IN ('doubao_import', 'manual_checkpoint', 'submitted_review', 'conflict_backup', 'released')`,
    ),
  ],
);

export const taskQuoteItems = pgTable(
  "task_quote_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    itemName: text("item_name").notNull(),
    unit: text("unit").notNull(),
    amount: numeric("amount"),
    scopeNote: text("scope_note"),
    sortOrder: integer("sort_order").default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_task_quote_items_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
  ],
);

export const taskImageSlots = pgTable(
  "task_image_slots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    slotType: text("slot_type").notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    isCover: boolean("is_cover").default(false).notNull(),
    paragraphRef: text("paragraph_ref"),
    visualDesc: text("visual_desc"),
    cameraShot: text("camera_shot"),
    promptTemplateVersionId: uuid("prompt_template_version_id"),
    slotVars: jsonb("slot_vars").$type<Record<string, unknown>>().default({}).notNull(),
    renderedPrompt: text("rendered_prompt"),
    // Deferred circular FKs to media_assets are added in migration 0001
    selectedAssetId: uuid("selected_asset_id"),
    parentSlotId: uuid("parent_slot_id"),
    sharedFromAssetId: uuid("shared_from_asset_id"),
    generationEpoch: integer("generation_epoch").default(1).notNull(),
    needsRecheck: boolean("needs_recheck").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_task_image_slots_id_task_owner").on(table.id, table.taskId, table.ownerUserId),
    foreignKey({
      name: "fk_task_image_slots_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_image_slots_prompt_template_owner",
      columns: [table.promptTemplateVersionId, table.ownerUserId],
      foreignColumns: [templateVersions.id, templateVersions.ownerUserId],
    }),
    foreignKey({
      name: "fk_task_image_slots_parent_slot",
      columns: [table.parentSlotId, table.taskId, table.ownerUserId],
      foreignColumns: [
        table.id as AnyPgColumn,
        table.taskId as AnyPgColumn,
        table.ownerUserId as AnyPgColumn,
      ],
    }),
    check(
      "chk_task_image_slots_type",
      sql`${table.slotType} IN ('before', 'after', 'collage_cover', 'standalone', 'quote_generated', 'quote_edited')`,
    ),
  ],
);

export const imageGenerationAttempts = pgTable(
  "image_generation_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    slotId: uuid("slot_id").notNull(),
    attemptNo: integer("attempt_no").notNull(),
    idempotencyKey: char("idempotency_key", { length: 64 }).notNull().unique(),
    endpointType: text("endpoint_type").notNull(),
    modelName: text("model_name"),
    promptHash: char("prompt_hash", { length: 64 }).notNull(),
    renderedPrompt: text("rendered_prompt").notNull(),
    // Deferred circular FK to media_assets is added in migration 0001
    refAssetId: uuid("ref_asset_id"),
    slotEpochAtStart: integer("slot_epoch_at_start").notNull(),
    relayJobId: text("relay_job_id"),
    status: text("status").default("queued").notNull(),
    errorCode: text("error_code"),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    unique("uq_image_attempts_id_task_owner").on(table.id, table.taskId, table.ownerUserId),
    unique("uq_image_attempts_task_slot_no").on(table.taskId, table.slotId, table.attemptNo),
    foreignKey({
      name: "fk_image_attempts_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_image_attempts_slot",
      columns: [table.slotId, table.taskId, table.ownerUserId],
      foreignColumns: [taskImageSlots.id, taskImageSlots.taskId, taskImageSlots.ownerUserId],
    }),
    check("chk_image_attempts_endpoint", sql`${table.endpointType} IN ('generations', 'edits')`),
    check(
      "chk_image_attempts_status",
      sql`${table.status} IN ('queued', 'running', 'succeeded', 'succeeded_stale', 'failed', 'uncertain_timeout')`,
    ),
  ],
);

export const mediaAssets = pgTable(
  "media_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    slotId: uuid("slot_id"),
    attemptId: uuid("attempt_id"),
    storageKey: text("storage_key").notNull(),
    sha256: char("sha256", { length: 64 }).notNull(),
    mimeType: text("mime_type").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    fileSize: integer("file_size").notNull(),
    assetKind: text("asset_kind").notNull(),
    boundQuoteVersion: integer("bound_quote_version"),
    quoteEditRegions: jsonb("quote_edit_regions").$type<unknown[]>().default([]).notNull(),
    fullImageConfirmedAt: timestamp("full_image_confirmed_at", { withTimezone: true }),
    fullImageConfirmedQuoteVersion: integer("full_image_confirmed_quote_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_media_assets_id_task_owner").on(table.id, table.taskId, table.ownerUserId),
    unique("uq_media_assets_id_owner").on(table.id, table.ownerUserId),
    foreignKey({
      name: "fk_media_assets_task_owner",
      columns: [table.taskId, table.ownerUserId],
      foreignColumns: [tasks.id, tasks.ownerUserId],
    }),
    foreignKey({
      name: "fk_media_assets_slot",
      columns: [table.slotId, table.taskId, table.ownerUserId],
      foreignColumns: [taskImageSlots.id, taskImageSlots.taskId, taskImageSlots.ownerUserId],
    }),
    foreignKey({
      name: "fk_media_assets_attempt",
      columns: [table.attemptId, table.taskId, table.ownerUserId],
      foreignColumns: [
        imageGenerationAttempts.id,
        imageGenerationAttempts.taskId,
        imageGenerationAttempts.ownerUserId,
      ],
    }),
  ],
);
