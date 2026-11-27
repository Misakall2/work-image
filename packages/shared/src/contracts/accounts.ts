import { z } from "zod";
import {
  PaginationQuerySchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import { PlatformSchema, ProfileBindStatusSchema } from "./enums.js";

/**
 * Account-level quote preset: stores item name, unit, and optional scope ONLY.
 * Per PRD §3.2 & §7.1, amount is intentionally omitted because new tasks must start with empty amounts.
 */
export const QuotePresetSchema = z.object({
  itemName: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(30),
  scopeNote: z.string().trim().max(200).optional(),
});
export type QuotePreset = z.infer<typeof QuotePresetSchema>;

export const AccountSchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  platformAccountCode: z.string().min(1).max(80),
  platformUid: z.string().nullable(),
  nickname: z.string().min(1).max(100),
  profileUrl: z.string().url().nullable(),
  profileBindStatus: ProfileBindStatusSchema,
  isMyPostingAccount: z.boolean(),
  phoneGroupId: UuidSchema.nullable(),
  city: z.string().nullable(),
  tradeRole: z.string().nullable(),
  publicTitle: z.string().nullable(),
  serviceArea: z.string().nullable(),
  teamAdvantages: z.array(z.string()),
  defaultTone: z.string().nullable(),
  defaultWritingTemplateId: UuidSchema.nullable(),
  defaultQuotePresets: z.array(QuotePresetSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Account = z.infer<typeof AccountSchema>;

const OptionalNullableTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const OptionalNullableUrl = z
  .union([z.literal(""), z.string().trim().url().max(500)])
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

export const CreateAccountRequestSchema = z.object({
  platform: PlatformSchema,
  platformAccountCode: z.string().trim().min(1, "平台账号号不能为空").max(80),
  platformUid: OptionalNullableTrimmedString(120),
  nickname: z.string().trim().min(1, "账号昵称不能为空").max(100),
  profileUrl: OptionalNullableUrl,
  isMyPostingAccount: z.boolean().default(false),
  phoneGroupId: UuidSchema.nullable().optional(),
  city: OptionalNullableTrimmedString(80),
  tradeRole: OptionalNullableTrimmedString(80),
  publicTitle: OptionalNullableTrimmedString(80),
  serviceArea: OptionalNullableTrimmedString(160),
  teamAdvantages: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  defaultTone: OptionalNullableTrimmedString(300),
  defaultWritingTemplateId: UuidSchema.nullable().optional(),
  defaultQuotePresets: z.array(QuotePresetSchema).max(50).default([]),
});
export type CreateAccountRequest = z.infer<typeof CreateAccountRequestSchema>;

export const UpdateAccountRequestSchema = z.object({
  platformAccountCode: z.string().trim().min(1).max(80).optional(),
  platformUid: OptionalNullableTrimmedString(120),
  nickname: z.string().trim().min(1).max(100).optional(),
  profileUrl: OptionalNullableUrl,
  isMyPostingAccount: z.boolean().optional(),
  phoneGroupId: UuidSchema.nullable().optional(),
  city: OptionalNullableTrimmedString(80),
  tradeRole: OptionalNullableTrimmedString(80),
  publicTitle: OptionalNullableTrimmedString(80),
  serviceArea: OptionalNullableTrimmedString(160),
  teamAdvantages: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  defaultTone: OptionalNullableTrimmedString(300),
  defaultWritingTemplateId: UuidSchema.nullable().optional(),
  defaultQuotePresets: z.array(QuotePresetSchema).max(50).optional(),
});
export type UpdateAccountRequest = z.infer<typeof UpdateAccountRequestSchema>;

export const ListAccountsQuerySchema = PaginationQuerySchema.extend({
  platform: PlatformSchema.optional(),
  isMyPostingAccount: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  q: z.string().trim().max(100).optional(),
});
export type ListAccountsQuery = z.infer<typeof ListAccountsQuerySchema>;

export const AccountResponseSchema = z.object({
  requestId: z.string().min(1),
  account: AccountSchema,
});
export type AccountResponse = z.infer<typeof AccountResponseSchema>;

export const AccountListResponseSchema = createPaginatedResponseSchema(AccountSchema);
export type AccountListResponse = z.infer<typeof AccountListResponseSchema>;
