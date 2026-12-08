import { z } from "zod";
import { AuthSessionResponseSchema } from "./auth.js";
import {
  PaginationQuerySchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import { DeviceTypeSchema, PlatformSchema } from "./enums.js";

const OptionalNullableNote = z
  .string()
  .trim()
  .max(300)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

export const PhoneGroupAccountSummarySchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  platformAccountCode: z.string().min(1),
  nickname: z.string().min(1),
  isMyPostingAccount: z.boolean(),
});
export type PhoneGroupAccountSummary = z.infer<typeof PhoneGroupAccountSummarySchema>;

export const PhoneGroupSchema = z.object({
  id: UuidSchema,
  name: z.string().min(1).max(80),
  note: z.string().nullable(),
  accounts: z.array(PhoneGroupAccountSummarySchema),
  accountCount: z.number().int().nonnegative(),
  activeDeviceCount: z.number().int().nonnegative(),
  revokedDeviceCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PhoneGroup = z.infer<typeof PhoneGroupSchema>;

export const CreatePhoneGroupRequestSchema = z.object({
  name: z.string().trim().min(1, "手机分组名称不能为空").max(80),
  note: OptionalNullableNote,
  accountIds: z.array(UuidSchema).max(200).optional(),
});
export type CreatePhoneGroupRequest = z.infer<typeof CreatePhoneGroupRequestSchema>;

export const UpdatePhoneGroupRequestSchema = z.object({
  name: z.string().trim().min(1, "手机分组名称不能为空").max(80).optional(),
  note: OptionalNullableNote,
  accountIds: z.array(UuidSchema).max(200).optional(),
});
export type UpdatePhoneGroupRequest = z.infer<typeof UpdatePhoneGroupRequestSchema>;

export const PhoneGroupResponseSchema = z.object({
  requestId: z.string().min(1),
  phoneGroup: PhoneGroupSchema,
});
export type PhoneGroupResponse = z.infer<typeof PhoneGroupResponseSchema>;

export const PhoneGroupListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(PhoneGroupSchema),
});
export type PhoneGroupListResponse = z.infer<typeof PhoneGroupListResponseSchema>;

export const DeletePhoneGroupResponseSchema = z.object({
  requestId: z.string().min(1),
  deletedId: UuidSchema,
});
export type DeletePhoneGroupResponse = z.infer<typeof DeletePhoneGroupResponseSchema>;

export const CreateDeviceBindTokenResponseSchema = z.object({
  requestId: z.string().min(1),
  bindTokenId: UuidSchema,
  phoneGroupId: UuidSchema,
  phoneGroupName: z.string().min(1),
  /** Plaintext single-use token (>=128-bit cryptographic entropy), returned ONCE and never stored in plaintext. */
  bindCode: z.string().min(20),
  bindUrlPath: z.string().min(1),
  expiresAt: z.string().datetime(),
  ttlSeconds: z.number().int().positive(),
});
export type CreateDeviceBindTokenResponse = z.infer<typeof CreateDeviceBindTokenResponseSchema>;

export const BindDeviceRequestSchema = z.object({
  bindCode: z.string().trim().min(12, "绑定码格式无效").max(128),
  deviceName: z.string().trim().min(1).max(80).optional(),
  /** Optional credentials when binding a mobile browser for the very first time without an existing session cookie. */
  username: z.string().trim().min(1).max(64).optional(),
  password: z.string().min(1).max(128).optional(),
  /** When already authenticated on an active mobile device, default true rebinds that physical device; false creates a new mobile device record. */
  rebindCurrentDevice: z.boolean().default(true),
});
export type BindDeviceRequest = z.infer<typeof BindDeviceRequestSchema>;

export const DeviceGroupAuditActionSchema = z.enum(["bind", "rebind", "revoke"]);
export type DeviceGroupAuditAction = z.infer<typeof DeviceGroupAuditActionSchema>;

export const BindDeviceResponseSchema = AuthSessionResponseSchema.extend({
  bindAction: z.enum(["bind", "rebind"]),
  phoneGroupName: z.string().min(1),
  previousPhoneGroupId: UuidSchema.nullable(),
});
export type BindDeviceResponse = z.infer<typeof BindDeviceResponseSchema>;

export const DeviceDetailSchema = z.object({
  id: UuidSchema,
  deviceType: DeviceTypeSchema,
  deviceName: z.string().min(1),
  phoneGroupId: UuidSchema.nullable(),
  phoneGroupName: z.string().nullable(),
  boundAt: z.string().datetime().nullable(),
  lastSeenAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  revokedReason: z.string().nullable(),
  activeSessionCount: z.number().int().nonnegative(),
  isCurrentDevice: z.boolean(),
  createdAt: z.string().datetime(),
});
export type DeviceDetail = z.infer<typeof DeviceDetailSchema>;

export const DeviceListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(DeviceDetailSchema),
});
export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>;

export const DeviceGroupAuditLogSchema = z.object({
  id: UuidSchema,
  deviceId: UuidSchema,
  deviceName: z.string().min(1),
  deviceType: DeviceTypeSchema,
  actorUserId: UuidSchema,
  actorUsername: z.string().min(1),
  action: DeviceGroupAuditActionSchema,
  oldPhoneGroupId: UuidSchema.nullable(),
  oldPhoneGroupName: z.string().nullable(),
  newPhoneGroupId: UuidSchema.nullable(),
  newPhoneGroupName: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type DeviceGroupAuditLog = z.infer<typeof DeviceGroupAuditLogSchema>;

export const ListDeviceAuditLogsQuerySchema = PaginationQuerySchema.extend({
  deviceId: UuidSchema.optional(),
  action: DeviceGroupAuditActionSchema.optional(),
});
export type ListDeviceAuditLogsQuery = z.infer<typeof ListDeviceAuditLogsQuerySchema>;

export const DeviceAuditLogListResponseSchema =
  createPaginatedResponseSchema(DeviceGroupAuditLogSchema);
export type DeviceAuditLogListResponse = z.infer<typeof DeviceAuditLogListResponseSchema>;
