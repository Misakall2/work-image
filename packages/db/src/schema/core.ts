import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const phoneGroups = pgTable(
  "phone_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_phone_groups_owner_name").on(table.ownerUserId, table.name),
    unique("uq_phone_groups_id_owner").on(table.id, table.ownerUserId),
  ],
);

export const templates = pgTable(
  "templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    isGlobal: boolean("is_global").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_templates_id_owner").on(table.id, table.ownerUserId),
    check("chk_templates_kind", sql`${table.kind} IN ('writing', 'image', 'skill')`),
  ],
);

export const templateVersions = pgTable(
  "template_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    templateId: uuid("template_id").notNull(),
    versionNo: integer("version_no").notNull(),
    contentBody: text("content_body").notNull(),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().default({}).notNull(),
    stepsSpec: jsonb("steps_spec").$type<Record<string, unknown>>().default({}).notNull(),
    dependencyStatus: text("dependency_status").default("ready").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_template_versions_template_ver").on(table.templateId, table.versionNo),
    unique("uq_template_versions_id_owner").on(table.id, table.ownerUserId),
    foreignKey({
      name: "fk_template_versions_template_owner",
      columns: [table.templateId, table.ownerUserId],
      foreignColumns: [templates.id, templates.ownerUserId],
    }),
    check(
      "chk_template_versions_dep_status",
      sql`${table.dependencyStatus} IN ('ready', 'missing_dep')`,
    ),
  ],
);

export const riskWordRuleVersions = pgTable(
  "risk_word_rule_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    versionNo: integer("version_no").notNull(),
    items: jsonb("items").$type<unknown[]>().default([]).notNull(),
    isActive: boolean("is_active").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_risk_word_rule_versions_owner_ver").on(table.ownerUserId, table.versionNo),
    unique("uq_risk_word_rule_versions_id_owner").on(table.id, table.ownerUserId),
    uniqueIndex("uq_risk_word_rule_versions_active_owner")
      .on(table.ownerUserId)
      .where(sql`${table.isActive} = true`),
  ],
);

export const toolConnections = pgTable(
  "tool_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    credentialKeyVersion: smallint("credential_key_version").notNull(),
    encryptedCredentials: bytea("encrypted_credentials").notNull(),
    allowedTools: jsonb("allowed_tools").$type<string[]>().default([]).notNull(),
    capabilities: jsonb("capabilities").$type<Record<string, unknown>>().default({}).notNull(),
    status: text("status").default("active").notNull(),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_tool_connections_id_owner").on(table.id, table.ownerUserId),
    check(
      "chk_tool_connections_kind",
      sql`${table.kind} IN ('image_relay', 'remote_mcp', 'lingke', 'patrol_source')`,
    ),
    check("chk_tool_connections_status", sql`${table.status} IN ('active', 'disabled', 'error')`),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    platformAccountCode: text("platform_account_code").notNull(),
    platformUid: text("platform_uid"),
    nickname: text("nickname").notNull(),
    profileUrl: text("profile_url"),
    profileBindStatus: text("profile_bind_status").default("pending_profile").notNull(),
    isMyPostingAccount: boolean("is_my_posting_account").default(false).notNull(),
    phoneGroupId: uuid("phone_group_id"),
    city: text("city"),
    tradeRole: text("trade_role"),
    publicTitle: text("public_title"),
    serviceArea: text("service_area"),
    teamAdvantages: jsonb("team_advantages").$type<string[]>().default([]).notNull(),
    defaultTone: text("default_tone"),
    defaultWritingTemplateId: uuid("default_writing_template_id"),
    defaultQuotePresets: jsonb("default_quote_presets").$type<unknown[]>().default([]).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_accounts_owner_platform_code").on(
      table.ownerUserId,
      table.platform,
      table.platformAccountCode,
    ),
    unique("uq_accounts_id_owner").on(table.id, table.ownerUserId),
    unique("uq_accounts_id_owner_platform").on(table.id, table.ownerUserId, table.platform),
    foreignKey({
      name: "fk_accounts_phone_group_owner",
      columns: [table.phoneGroupId, table.ownerUserId],
      foreignColumns: [phoneGroups.id, phoneGroups.ownerUserId],
    }),
    foreignKey({
      name: "fk_accounts_default_template_owner",
      columns: [table.defaultWritingTemplateId, table.ownerUserId],
      foreignColumns: [templates.id, templates.ownerUserId],
    }),
    check("chk_accounts_platform", sql`${table.platform} IN ('xhs', 'douyin')`),
    check(
      "chk_accounts_profile_bind_status",
      sql`${table.profileBindStatus} IN ('bound', 'pending_profile')`,
    ),
  ],
);

export const templateAccountBindings = pgTable(
  "template_account_bindings",
  {
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    templateId: uuid("template_id").notNull(),
    accountId: uuid("account_id").notNull(),
  },
  (table) => [
    primaryKey({ name: "pk_template_account_bindings", columns: [table.templateId, table.accountId] }),
    foreignKey({
      name: "fk_template_account_bindings_template_owner",
      columns: [table.templateId, table.ownerUserId],
      foreignColumns: [templates.id, templates.ownerUserId],
    }).onDelete("cascade"),
    foreignKey({
      name: "fk_template_account_bindings_account_owner",
      columns: [table.accountId, table.ownerUserId],
      foreignColumns: [accounts.id, accounts.ownerUserId],
    }).onDelete("cascade"),
  ],
);
