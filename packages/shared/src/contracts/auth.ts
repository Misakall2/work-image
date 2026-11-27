import { z } from "zod";
import { UuidSchema } from "./common.js";
import { DeviceTypeSchema } from "./enums.js";

export const LoginRequestSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
  deviceName: z.string().trim().min(1).max(80).optional(),
  deviceId: UuidSchema.optional(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthUserSummarySchema = z.object({
  id: UuidSchema,
  username: z.string().min(1),
});
export type AuthUserSummary = z.infer<typeof AuthUserSummarySchema>;

export const AuthDeviceSummarySchema = z.object({
  id: UuidSchema,
  deviceType: DeviceTypeSchema,
  deviceName: z.string().min(1),
  phoneGroupId: UuidSchema.nullable(),
});
export type AuthDeviceSummary = z.infer<typeof AuthDeviceSummarySchema>;

export const AuthSessionResponseSchema = z.object({
  requestId: z.string().min(1),
  user: AuthUserSummarySchema,
  device: AuthDeviceSummarySchema,
  csrfToken: z.string().min(32),
  sessionExpiresAt: z.string().datetime(),
  idleExpiresAt: z.string().datetime(),
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const LogoutResponseSchema = z.object({
  requestId: z.string().min(1),
  loggedOut: z.literal(true),
});
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(10).max(128),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export const RevokeDeviceRequestSchema = z.object({
  reason: z.string().trim().min(1).max(200).optional(),
});
export type RevokeDeviceRequest = z.infer<typeof RevokeDeviceRequestSchema>;

export const RevokeDeviceResponseSchema = z.object({
  requestId: z.string().min(1),
  deviceId: UuidSchema,
  revokedAt: z.string().datetime(),
  revokedSessionsCount: z.number().int().nonnegative(),
});
export type RevokeDeviceResponse = z.infer<typeof RevokeDeviceResponseSchema>;
