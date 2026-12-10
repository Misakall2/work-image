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
  profileBindStatus: ProfileBindStatusSchema.optional(),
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

// ---------------------------------------------------------------------------
// P2A-01: Account Summary, Batch Import (Excel/CSV), Exact Profile Match,
// Centralized Profile Backfill, and Fixed Posting List Selection
// ---------------------------------------------------------------------------

export const AccountsSummarySchema = z.object({
  totalCount: z.number().int().nonnegative(),
  boundCount: z.number().int().nonnegative(),
  pendingProfileCount: z.number().int().nonnegative(),
  myPostingCount: z.number().int().nonnegative(),
});
export type AccountsSummary = z.infer<typeof AccountsSummarySchema>;

export const AccountsSummaryResponseSchema = z.object({
  requestId: z.string().min(1),
  summary: AccountsSummarySchema,
});
export type AccountsSummaryResponse = z.infer<typeof AccountsSummaryResponseSchema>;

export const AccountImportFileTypeSchema = z.enum(["csv", "tsv", "xlsx"]);
export type AccountImportFileType = z.infer<typeof AccountImportFileTypeSchema>;

export const AccountImportRowInputSchema = z.object({
  platform: PlatformSchema.optional(),
  platformAccountCode: z.string().max(120).optional().default(""),
  nickname: z.string().max(160).optional().default(""),
  profileUrl: z.string().max(600).nullable().optional(),
  platformUid: z.string().max(120).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  tradeRole: z.string().max(80).nullable().optional(),
  publicTitle: z.string().max(80).nullable().optional(),
  serviceArea: z.string().max(160).nullable().optional(),
  defaultTone: z.string().max(300).nullable().optional(),
});
export type AccountImportRowInput = z.infer<typeof AccountImportRowInputSchema>;

export const AccountImportRequestSchema = z.object({
  defaultPlatform: PlatformSchema.default("xhs"),
  fileName: z.string().trim().max(255).optional(),
  fileType: AccountImportFileTypeSchema.optional(),
  contentBase64: z.string().max(10 * 1024 * 1024).optional(),
  csvText: z.string().max(5 * 1024 * 1024).optional(),
  rows: z.array(AccountImportRowInputSchema).max(2000).optional(),
  tryExactProfileMatch: z.boolean().default(true),
});
export type AccountImportRequest = z.infer<typeof AccountImportRequestSchema>;

export const AccountImportRowActionSchema = z.enum([
  "create",
  "update",
  "duplicate_in_file",
  "invalid",
]);
export type AccountImportRowAction = z.infer<typeof AccountImportRowActionSchema>;

export const AccountExactMatchOutcomeSchema = z.enum([
  "not_needed",
  "matched",
  "unmatched",
  "nickname_only_rejected",
  "adapter_unavailable",
]);
export type AccountExactMatchOutcome = z.infer<typeof AccountExactMatchOutcomeSchema>;

export const AccountImportPreviewRowSchema = z.object({
  rowNumber: z.number().int().positive(),
  action: AccountImportRowActionSchema,
  existingAccountId: UuidSchema.nullable(),
  platform: PlatformSchema,
  platformAccountCode: z.string(),
  nickname: z.string(),
  profileUrl: z.string().nullable(),
  resolvedProfileUrl: z.string().nullable(),
  resolvedBindStatus: ProfileBindStatusSchema,
  exactMatchOutcome: AccountExactMatchOutcomeSchema,
  preservesExistingPostingFlag: z.boolean(),
  preservesExistingProfileUrl: z.boolean(),
  city: z.string().nullable(),
  tradeRole: z.string().nullable(),
  publicTitle: z.string().nullable(),
  serviceArea: z.string().nullable(),
  defaultTone: z.string().nullable(),
  platformUid: z.string().nullable(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type AccountImportPreviewRow = z.infer<typeof AccountImportPreviewRowSchema>;

export const AccountImportPreviewSummarySchema = z.object({
  totalRows: z.number().int().nonnegative(),
  createCount: z.number().int().nonnegative(),
  updateCount: z.number().int().nonnegative(),
  invalidCount: z.number().int().nonnegative(),
  duplicateInFileCount: z.number().int().nonnegative(),
  missingProfileUrlCount: z.number().int().nonnegative(),
  exactMatchedCount: z.number().int().nonnegative(),
  nicknameOnlyRejectedCount: z.number().int().nonnegative(),
  adapterSupportsExactMatch: z.boolean(),
});
export type AccountImportPreviewSummary = z.infer<typeof AccountImportPreviewSummarySchema>;

export const AccountImportPreviewResponseSchema = z.object({
  requestId: z.string().min(1),
  summary: AccountImportPreviewSummarySchema,
  rows: z.array(AccountImportPreviewRowSchema),
});
export type AccountImportPreviewResponse = z.infer<typeof AccountImportPreviewResponseSchema>;

export const AccountImportCommitRowSchema = z.object({
  rowNumber: z.number().int().positive(),
  action: AccountImportRowActionSchema,
  accountId: UuidSchema.nullable(),
  platform: PlatformSchema,
  platformAccountCode: z.string(),
  nickname: z.string(),
  profileBindStatus: ProfileBindStatusSchema.nullable(),
  exactMatchOutcome: AccountExactMatchOutcomeSchema,
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type AccountImportCommitRow = z.infer<typeof AccountImportCommitRowSchema>;

export const AccountImportCommitSummarySchema = z.object({
  totalRows: z.number().int().nonnegative(),
  createdCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedInvalidCount: z.number().int().nonnegative(),
  skippedDuplicateCount: z.number().int().nonnegative(),
  boundCount: z.number().int().nonnegative(),
  pendingProfileCount: z.number().int().nonnegative(),
  exactMatchedCount: z.number().int().nonnegative(),
  nicknameOnlyRejectedCount: z.number().int().nonnegative(),
  preservedPostingAccountCount: z.number().int().nonnegative(),
  totalAccountsAfterImport: z.number().int().nonnegative(),
  myPostingCountAfterImport: z.number().int().nonnegative(),
});
export type AccountImportCommitSummary = z.infer<typeof AccountImportCommitSummarySchema>;

export const AccountImportCommitResponseSchema = z.object({
  requestId: z.string().min(1),
  summary: AccountImportCommitSummarySchema,
  rows: z.array(AccountImportCommitRowSchema),
  accounts: z.array(AccountSchema),
});
export type AccountImportCommitResponse = z.infer<typeof AccountImportCommitResponseSchema>;

export const ProfileBackfillEntryInputSchema = z.object({
  platform: PlatformSchema.default("xhs"),
  platformAccountCode: z.string().trim().min(1).max(80),
  profileUrl: z.string().trim().min(1).max(500),
});
export type ProfileBackfillEntryInput = z.infer<typeof ProfileBackfillEntryInputSchema>;

export const ProfileBackfillRequestSchema = z.object({
  defaultPlatform: PlatformSchema.default("xhs"),
  pasteText: z.string().max(1_000_000).optional(),
  entries: z.array(ProfileBackfillEntryInputSchema).max(500).optional(),
});
export type ProfileBackfillRequest = z.infer<typeof ProfileBackfillRequestSchema>;

export const ProfileBackfillRowStatusSchema = z.enum([
  "ready_to_bind",
  "already_same_url",
  "account_not_found",
  "invalid_url",
  "url_ownership_conflict",
  "duplicate_in_batch",
  "updated",
]);
export type ProfileBackfillRowStatus = z.infer<typeof ProfileBackfillRowStatusSchema>;

export const ProfileBackfillRowResultSchema = z.object({
  lineNumber: z.number().int().positive(),
  platform: PlatformSchema,
  platformAccountCode: z.string(),
  profileUrl: z.string(),
  status: ProfileBackfillRowStatusSchema,
  accountId: UuidSchema.nullable(),
  nickname: z.string().nullable(),
  conflictAccountCode: z.string().nullable(),
  conflictAccountNickname: z.string().nullable(),
  message: z.string(),
});
export type ProfileBackfillRowResult = z.infer<typeof ProfileBackfillRowResultSchema>;

export const ProfileBackfillSummarySchema = z.object({
  totalLines: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  alreadySameCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  notFoundCount: z.number().int().nonnegative(),
  invalidCount: z.number().int().nonnegative(),
  remainingPendingProfileCount: z.number().int().nonnegative(),
});
export type ProfileBackfillSummary = z.infer<typeof ProfileBackfillSummarySchema>;

export const ProfileBackfillResponseSchema = z.object({
  requestId: z.string().min(1),
  summary: ProfileBackfillSummarySchema,
  rows: z.array(ProfileBackfillRowResultSchema),
});
export type ProfileBackfillResponse = z.infer<typeof ProfileBackfillResponseSchema>;

export const UpdatePostingListRequestSchema = z.object({
  mode: z.enum(["replace", "add", "remove"]).default("replace"),
  accountIds: z.array(UuidSchema).max(500),
});
export type UpdatePostingListRequest = z.infer<typeof UpdatePostingListRequestSchema>;

export const UpdatePostingListResponseSchema = z.object({
  requestId: z.string().min(1),
  myPostingAccountIds: z.array(UuidSchema),
  myPostingCount: z.number().int().nonnegative(),
  totalAccountCount: z.number().int().nonnegative(),
});
export type UpdatePostingListResponse = z.infer<typeof UpdatePostingListResponseSchema>;
