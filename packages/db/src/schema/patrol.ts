import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts, users } from "./core.js";

export const patrolRuns = pgTable(
  "patrol_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    mode: text("mode").notNull(),
    adapterName: text("adapter_name").notNull(),
    totalAccounts: integer("total_accounts").default(0).notNull(),
    validCount: integer("valid_count").default(0).notNull(),
    partialCount: integer("partial_count").default(0).notNull(),
    failedCount: integer("failed_count").default(0).notNull(),
    pendingProfileCount: integer("pending_profile_count").default(0).notNull(),
    firstCandidateAt: timestamp("first_candidate_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    meta: jsonb("meta").$type<Record<string, unknown>>().default({}).notNull(),
  },
  (table) => [
    unique("uq_patrol_runs_id_owner_platform").on(table.id, table.ownerUserId, table.platform),
    check("chk_patrol_runs_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_patrol_runs_mode",
      sql`${table.mode} IN ('scheduled_0900', 'manual_boot', 'history_backfill', 'single_retry')`,
    ),
  ],
);

export const patrolAccountResults = pgTable(
  "patrol_account_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    patrolRunId: uuid("patrol_run_id").notNull(),
    accountId: uuid("account_id").notNull(),
    status: text("status").notNull(),
    isEmptyVerified: boolean("is_empty_verified").default(false).notNull(),
    postsSeen: integer("posts_seen").default(0).notNull(),
    missingFields: jsonb("missing_fields").$type<string[]>().default([]).notNull(),
    errorCode: text("error_code"),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_patrol_account_results_run_account").on(table.patrolRunId, table.accountId),
    foreignKey({
      name: "fk_patrol_account_results_run",
      columns: [table.patrolRunId, table.ownerUserId, table.platform],
      foreignColumns: [patrolRuns.id, patrolRuns.ownerUserId, patrolRuns.platform],
    }),
    foreignKey({
      name: "fk_patrol_account_results_account",
      columns: [table.accountId, table.ownerUserId, table.platform],
      foreignColumns: [accounts.id, accounts.ownerUserId, accounts.platform],
    }),
    check(
      "chk_patrol_account_results_status",
      sql`${table.status} IN ('valid', 'partial', 'failed', 'pending_profile')`,
    ),
  ],
);

export const referencePosts = pgTable(
  "reference_posts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").notNull(),
    platformPostId: text("platform_post_id").notNull(),
    sourceType: text("source_type").notNull(),
    url: text("url"),
    title: text("title").default("").notNull(),
    body: text("body"),
    bodyFetchStatus: text("body_fetch_status").default("missing").notNull(),
    // Deferred composite FKs to reference_post_revisions / post_metric_snapshots are added in migration 0001
    currentRevisionId: uuid("current_revision_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedDateBj: date("published_date_bj"),
    firstSnapshotId: uuid("first_snapshot_id"),
    latestSnapshotId: uuid("latest_snapshot_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_reference_posts_owner_platform_account_post").on(
      table.ownerUserId,
      table.platform,
      table.accountId,
      table.platformPostId,
    ),
    unique("uq_reference_posts_id_owner").on(table.id, table.ownerUserId),
    unique("uq_reference_posts_id_owner_platform").on(table.id, table.ownerUserId, table.platform),
    unique("uq_reference_posts_id_owner_account_platform").on(
      table.id,
      table.ownerUserId,
      table.accountId,
      table.platform,
    ),
    foreignKey({
      name: "fk_reference_posts_account",
      columns: [table.accountId, table.ownerUserId, table.platform],
      foreignColumns: [accounts.id, accounts.ownerUserId, accounts.platform],
    }),
    check("chk_reference_posts_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check("chk_reference_posts_source_type", sql`${table.sourceType} IN ('patrol', 'manual')`),
    check(
      "chk_reference_posts_body_status",
      sql`${table.bodyFetchStatus} IN ('ok', 'missing', 'manual_filled')`,
    ),
  ],
);

export const referencePostRevisions = pgTable(
  "reference_post_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    postId: uuid("post_id").notNull(),
    platform: text("platform").notNull(),
    revisionNo: integer("revision_no").notNull(),
    source: text("source").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    patrolRunId: uuid("patrol_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_reference_post_revisions_post_rev").on(table.postId, table.revisionNo),
    unique("uq_reference_post_revisions_id_post_owner").on(
      table.id,
      table.postId,
      table.ownerUserId,
    ),
    foreignKey({
      name: "fk_reference_post_revisions_post",
      columns: [table.postId, table.ownerUserId, table.platform],
      foreignColumns: [referencePosts.id, referencePosts.ownerUserId, referencePosts.platform],
    }),
    foreignKey({
      name: "fk_reference_post_revisions_patrol_run",
      columns: [table.patrolRunId, table.ownerUserId, table.platform],
      foreignColumns: [patrolRuns.id, patrolRuns.ownerUserId, patrolRuns.platform],
    }),
    check(
      "chk_reference_post_revisions_actor",
      sql`${table.actorUserId} IS NULL OR ${table.actorUserId} = ${table.ownerUserId}`,
    ),
    check(
      "chk_reference_post_revisions_source",
      sql`${table.source} IN ('patrol_fetch', 'manual_fill', 'manual_edit')`,
    ),
  ],
);

export const postMetricSnapshots = pgTable(
  "post_metric_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    postId: uuid("post_id").notNull(),
    patrolRunId: uuid("patrol_run_id").notNull(),
    observationAttemptNo: integer("observation_attempt_no").default(1).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    observedDateBj: date("observed_date_bj").notNull(),
    dayAge: integer("day_age"),
    likesCount: integer("likes_count"),
    commentsCount: integer("comments_count"),
    isInitialIngest: boolean("is_initial_ingest").default(false).notNull(),
  },
  (table) => [
    unique("uq_post_metric_snapshots_post_run_attempt").on(
      table.postId,
      table.patrolRunId,
      table.observationAttemptNo,
    ),
    unique("uq_post_metric_snapshots_id_post_owner").on(table.id, table.postId, table.ownerUserId),
    foreignKey({
      name: "fk_post_metric_snapshots_post",
      columns: [table.postId, table.ownerUserId, table.platform],
      foreignColumns: [referencePosts.id, referencePosts.ownerUserId, referencePosts.platform],
    }),
    foreignKey({
      name: "fk_post_metric_snapshots_patrol_run",
      columns: [table.patrolRunId, table.ownerUserId, table.platform],
      foreignColumns: [patrolRuns.id, patrolRuns.ownerUserId, patrolRuns.platform],
    }),
  ],
);

export const postComments = pgTable(
  "post_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    postId: uuid("post_id").notNull(),
    platformCommentId: text("platform_comment_id"),
    isTraceable: boolean("is_traceable").default(false).notNull(),
    authorName: text("author_name"),
    content: text("content").notNull(),
    commentedAt: timestamp("commented_at", { withTimezone: true }),
    isInquiryDetected: boolean("is_inquiry_detected").default(false).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_post_comments_post_platform_comment")
      .on(table.postId, table.platformCommentId)
      .where(sql`${table.platformCommentId} IS NOT NULL`),
    foreignKey({
      name: "fk_post_comments_post_owner",
      columns: [table.postId, table.ownerUserId],
      foreignColumns: [referencePosts.id, referencePosts.ownerUserId],
    }),
  ],
);

export const postUserReadStates = pgTable(
  "post_user_read_states",
  {
    postId: uuid("post_id").primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    lastReadType: text("last_read_type").notNull(),
    baselineSnapshotId: uuid("baseline_snapshot_id").notNull(),
    baselineObservedAt: timestamp("baseline_observed_at", { withTimezone: true }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_post_user_read_states_post_owner",
      columns: [table.postId, table.ownerUserId],
      foreignColumns: [referencePosts.id, referencePosts.ownerUserId],
    }),
    foreignKey({
      name: "fk_post_user_read_states_snapshot",
      columns: [table.baselineSnapshotId, table.postId, table.ownerUserId],
      foreignColumns: [
        postMetricSnapshots.id,
        postMetricSnapshots.postId,
        postMetricSnapshots.ownerUserId,
      ],
    }),
    check(
      "chk_post_user_read_states_type",
      sql`${table.lastReadType} IN ('detail_viewed', 'dismissed')`,
    ),
  ],
);
