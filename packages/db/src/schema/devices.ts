import { sql } from "drizzle-orm";
import {
  char,
  check,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { phoneGroups, users } from "./core.js";

export const deviceBindTokens = pgTable(
  "device_bind_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    phoneGroupId: uuid("phone_group_id").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("chk_device_bind_tokens_creator", sql`${table.createdByUserId} = ${table.ownerUserId}`),
    foreignKey({
      name: "fk_device_bind_tokens_phone_group_owner",
      columns: [table.phoneGroupId, table.ownerUserId],
      foreignColumns: [phoneGroups.id, phoneGroups.ownerUserId],
    }),
  ],
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    deviceType: text("device_type").notNull(),
    phoneGroupId: uuid("phone_group_id"),
    deviceName: text("device_name").notNull(),
    boundAt: timestamp("bound_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("uq_devices_id_owner").on(table.id, table.ownerUserId),
    foreignKey({
      name: "fk_devices_phone_group_owner",
      columns: [table.phoneGroupId, table.ownerUserId],
      foreignColumns: [phoneGroups.id, phoneGroups.ownerUserId],
    }),
    check(
      "chk_devices_type_group",
      sql`${table.deviceType} IN ('pc', 'mobile') AND (${table.deviceType} = 'pc' OR ${table.phoneGroupId} IS NOT NULL)`,
    ),
  ],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: uuid("device_id").notNull(),
    sessionTokenHash: char("session_token_hash", { length: 64 }).notNull().unique(),
    csrfEpoch: integer("csrf_epoch").default(1).notNull(),
    csrfTokenHash: char("csrf_token_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_user_sessions_device_user",
      columns: [table.deviceId, table.userId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
  ],
);

export const deviceGroupAuditLogs = pgTable(
  "device_group_audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    deviceId: uuid("device_id").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    action: text("action").notNull(),
    oldPhoneGroupId: uuid("old_phone_group_id"),
    newPhoneGroupId: uuid("new_phone_group_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("chk_device_group_audit_actor", sql`${table.actorUserId} = ${table.ownerUserId}`),
    check("chk_device_group_audit_action", sql`${table.action} IN ('bind', 'rebind', 'revoke')`),
    foreignKey({
      name: "fk_device_group_audit_device_owner",
      columns: [table.deviceId, table.ownerUserId],
      foreignColumns: [devices.id, devices.ownerUserId],
    }),
    foreignKey({
      name: "fk_device_group_audit_old_group_owner",
      columns: [table.oldPhoneGroupId, table.ownerUserId],
      foreignColumns: [phoneGroups.id, phoneGroups.ownerUserId],
    }),
    foreignKey({
      name: "fk_device_group_audit_new_group_owner",
      columns: [table.newPhoneGroupId, table.ownerUserId],
      foreignColumns: [phoneGroups.id, phoneGroups.ownerUserId],
    }),
  ],
);
