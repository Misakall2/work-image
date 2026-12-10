import { z } from "zod";
import { BeijingDateSchema, Sha256HexSchema, UuidSchema } from "./common.js";
import { DeviceTypeSchema, PlatformSchema } from "./enums.js";
import { AllowedImageMimeSchema } from "./image-relay.js";

export const ConfirmDailyPriceRequestSchema = z.object({
  expectedQuoteVersion: z.number().int().positive(),
  confirmPriceStillValid: z.literal(true),
});
export type ConfirmDailyPriceRequest = z.infer<typeof ConfirmDailyPriceRequestSchema>;

export const DailyPriceConfirmationSchema = z.object({
  id: UuidSchema,
  releaseId: UuidSchema,
  confirmDateBj: BeijingDateSchema,
  confirmedByDeviceId: UuidSchema,
  confirmedAt: z.string().datetime(),
});
export type DailyPriceConfirmation = z.infer<typeof DailyPriceConfirmationSchema>;

export const ConfirmDailyPriceResponseSchema = z.object({
  requestId: z.string().min(1),
  quoteVersion: z.number().int().positive(),
  reused: z.boolean(),
  confirmation: DailyPriceConfirmationSchema,
});
export type ConfirmDailyPriceResponse = z.infer<typeof ConfirmDailyPriceResponseSchema>;

export const ReleaseClaimCheckResponseSchema = z.object({
  requestId: z.string().min(1),
  claimable: z.literal(true),
  todayDateBj: BeijingDateSchema,
  releaseId: UuidSchema,
  taskId: UuidSchema,
  releaseNo: z.number().int().positive(),
  approvedDateBj: BeijingDateSchema,
  hasPrice: z.boolean(),
  quoteVersion: z.number().int().positive(),
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  platform: PlatformSchema,
  dailyPriceConfirmation: DailyPriceConfirmationSchema.nullable(),
});
export type ReleaseClaimCheckResponse = z.infer<typeof ReleaseClaimCheckResponseSchema>;

export const ClaimableReleaseAssetDescriptorSchema = z.object({
  assetId: UuidSchema,
  sortOrder: z.number().int().nonnegative(),
  isCover: z.boolean(),
  mimeType: AllowedImageMimeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fileSize: z.number().int().positive(),
  downloadPath: z.string().min(1),
  suggestedFilename: z.string().min(1),
});
export type ClaimableReleaseAssetDescriptor = z.infer<typeof ClaimableReleaseAssetDescriptorSchema>;

export const ReleaseClaimCopyResponseSchema = z.object({
  requestId: z.string().min(1),
  releaseId: UuidSchema,
  taskId: UuidSchema,
  releaseNo: z.number().int().positive(),
  approvedAt: z.string().datetime(),
  approvedDateBj: BeijingDateSchema,
  todayDateBj: BeijingDateSchema,
  platform: PlatformSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  bodyWithHashtags: z.string(),
  contentHash: Sha256HexSchema,
  hasPrice: z.boolean(),
  quoteVersion: z.number().int().positive(),
  bundleDownloadPath: z.string().min(1),
  assets: z.array(ClaimableReleaseAssetDescriptorSchema),
});
export type ReleaseClaimCopyResponse = z.infer<typeof ReleaseClaimCopyResponseSchema>;

export const ReadyReleaseListQuerySchema = z.object({
  phoneGroupId: UuidSchema.optional(),
  accountId: UuidSchema.optional(),
});
export type ReadyReleaseListQuery = z.infer<typeof ReadyReleaseListQuerySchema>;

export const ReadyReleaseItemSchema = z.object({
  releaseId: UuidSchema,
  taskId: UuidSchema,
  accountId: UuidSchema,
  phoneGroupId: UuidSchema.nullable(),
  platform: PlatformSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  releaseNo: z.number().int().positive(),
  titleSnapshot: z.string(),
  approvedAt: z.string().datetime(),
  approvedDateBj: BeijingDateSchema,
  hasPrice: z.boolean(),
  quoteVersion: z.number().int().positive(),
  needsDailyPriceConfirm: z.boolean(),
  coverAssetId: UuidSchema.nullable(),
  assetCount: z.number().int().nonnegative(),
  bundleDownloadPath: z.string().min(1),
});
export type ReadyReleaseItem = z.infer<typeof ReadyReleaseItemSchema>;

export const ReadyReleaseListResponseSchema = z.object({
  requestId: z.string().min(1),
  todayDateBj: BeijingDateSchema,
  deviceType: DeviceTypeSchema,
  enforcedPhoneGroupId: UuidSchema.nullable(),
  items: z.array(ReadyReleaseItemSchema),
});
export type ReadyReleaseListResponse = z.infer<typeof ReadyReleaseListResponseSchema>;
