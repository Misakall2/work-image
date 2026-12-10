import { z } from "zod";
import { Sha256HexSchema, UuidSchema } from "./common.js";
import { ImageAttemptStatusSchema } from "./enums.js";
import { AllowedImageMimeSchema } from "./image-relay.js";
import { QuoteEditRegionSchema } from "./quote-compose.js";

export const ImageSlotTypeSchema = z.enum([
  "before",
  "after",
  "collage_cover",
  "standalone",
  "quote_generated",
  "quote_edited",
]);
export type ImageSlotType = z.infer<typeof ImageSlotTypeSchema>;

export const ImageAttemptEndpointTypeSchema = z.enum(["generations", "edits"]);
export type ImageAttemptEndpointType = z.infer<typeof ImageAttemptEndpointTypeSchema>;

export const MediaAssetSummarySchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  slotId: UuidSchema.nullable(),
  attemptId: UuidSchema.nullable(),
  storageKey: z.string().min(1),
  sha256: Sha256HexSchema,
  mimeType: AllowedImageMimeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fileSize: z.number().int().positive(),
  assetKind: z.string().min(1),
  boundQuoteVersion: z.number().int().positive().nullable(),
  quoteEditRegions: z.array(QuoteEditRegionSchema).default([]),
  fullImageConfirmedAt: z.string().datetime().nullable(),
  fullImageConfirmedQuoteVersion: z.number().int().positive().nullable(),
  createdAt: z.string().datetime(),
});
export type MediaAssetSummary = z.infer<typeof MediaAssetSummarySchema>;

export const ImageGenerationAttemptSummarySchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  slotId: UuidSchema,
  attemptNo: z.number().int().positive(),
  idempotencyKey: Sha256HexSchema,
  endpointType: ImageAttemptEndpointTypeSchema,
  modelName: z.string().nullable(),
  promptHash: Sha256HexSchema,
  renderedPrompt: z.string().min(1),
  refAssetId: UuidSchema.nullable(),
  slotEpochAtStart: z.number().int().nonnegative(),
  relayJobId: z.string().nullable(),
  status: ImageAttemptStatusSchema,
  errorCode: z.string().nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
});
export type ImageGenerationAttemptSummary = z.infer<typeof ImageGenerationAttemptSummarySchema>;

export const TaskImageSlotSchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  slotType: ImageSlotTypeSchema,
  sortOrder: z.number().int().nonnegative(),
  isCover: z.boolean(),
  paragraphRef: z.string().nullable(),
  visualDesc: z.string().nullable(),
  cameraShot: z.string().nullable(),
  promptTemplateVersionId: UuidSchema.nullable(),
  slotVars: z.record(z.string(), z.unknown()),
  renderedPrompt: z.string().nullable(),
  selectedAssetId: UuidSchema.nullable(),
  parentSlotId: UuidSchema.nullable(),
  sharedFromAssetId: UuidSchema.nullable(),
  generationEpoch: z.number().int().positive(),
  needsRecheck: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  attempts: z.array(ImageGenerationAttemptSummarySchema),
  assets: z.array(MediaAssetSummarySchema),
});
export type TaskImageSlot = z.infer<typeof TaskImageSlotSchema>;

const OptionalNullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const CreateImageSlotRequestSchema = z.object({
  slotType: ImageSlotTypeSchema,
  sortOrder: z.number().int().nonnegative().optional(),
  isCover: z.boolean().default(false),
  paragraphRef: OptionalNullableTrimmed(200),
  visualDesc: OptionalNullableTrimmed(1000),
  cameraShot: OptionalNullableTrimmed(200),
  promptTemplateVersionId: UuidSchema.nullable().optional(),
  slotVars: z.record(z.string(), z.unknown()).default({}),
  renderedPrompt: OptionalNullableTrimmed(8000),
  parentSlotId: UuidSchema.nullable().optional(),
});
export type CreateImageSlotRequest = z.infer<typeof CreateImageSlotRequestSchema>;

export const UpdateImageSlotRequestSchema = z.object({
  sortOrder: z.number().int().nonnegative().optional(),
  isCover: z.boolean().optional(),
  paragraphRef: OptionalNullableTrimmed(200),
  visualDesc: OptionalNullableTrimmed(1000),
  cameraShot: OptionalNullableTrimmed(200),
  promptTemplateVersionId: UuidSchema.nullable().optional(),
  slotVars: z.record(z.string(), z.unknown()).optional(),
  renderedPrompt: OptionalNullableTrimmed(8000),
});
export type UpdateImageSlotRequest = z.infer<typeof UpdateImageSlotRequestSchema>;

export const SubmitImageAttemptRequestSchema = z
  .object({
    endpointType: ImageAttemptEndpointTypeSchema.default("generations"),
    modelName: z.string().trim().min(1, "模型名称不能为空").max(120),
    renderedPrompt: z.string().trim().min(1, "生图提示词不能为空").max(8000).optional(),
    refAssetId: UuidSchema.nullable().optional(),
    forceNewAttempt: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.endpointType === "edits" && !value.refAssetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["refAssetId"],
        message: "edits endpoint requires refAssetId from private media_assets",
      });
    }
  });
export type SubmitImageAttemptRequest = z.infer<typeof SubmitImageAttemptRequestSchema>;

export const SelectSlotAssetRequestSchema = z.object({
  assetId: UuidSchema,
});
export type SelectSlotAssetRequest = z.infer<typeof SelectSlotAssetRequestSchema>;

export const ImageSlotResponseSchema = z.object({
  requestId: z.string().min(1),
  slot: TaskImageSlotSchema,
});
export type ImageSlotResponse = z.infer<typeof ImageSlotResponseSchema>;

export const ImageSlotListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(TaskImageSlotSchema),
});
export type ImageSlotListResponse = z.infer<typeof ImageSlotListResponseSchema>;

export const IMAGE_GENERATION_QUEUE_NAME = "image-generation" as const;

export const ImageGenerationJobPayloadSchema = z.object({
  attemptId: UuidSchema,
  ownerUserId: UuidSchema,
  taskId: UuidSchema,
  slotId: UuidSchema,
});
export type ImageGenerationJobPayload = z.infer<typeof ImageGenerationJobPayloadSchema>;
