import { z } from "zod";
import { UuidSchema } from "./common.js";

export const QuoteEditRegionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1, "目标行标注不能为空").max(120),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
    originalText: z.string().trim().max(200).nullable().optional(),
    targetText: z.string().trim().min(1, "修改目标文案不能为空").max(200),
    quoteItemId: UuidSchema.nullable().optional(),
  })
  .superRefine((region, ctx) => {
    if (region.x + region.width > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["width"],
        message: "x + width must not exceed 1.0",
      });
    }
    if (region.y + region.height > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["height"],
        message: "y + height must not exceed 1.0",
      });
    }
  });
export type QuoteEditRegion = z.infer<typeof QuoteEditRegionSchema>;

export const QuoteCardThemeSchema = z.enum(["warm_ivory", "slate_pro", "blueprint"]);
export type QuoteCardTheme = z.infer<typeof QuoteCardThemeSchema>;

export const QuoteCardRenderConfigSchema = z.object({
  title: z.string().trim().min(1, "清单标题不能为空").max(80).default("装修报价清单"),
  subtitle: z.string().trim().max(120).nullable().optional(),
  footerNote: z.string().trim().max(200).nullable().default("具体金额以现场实测为准"),
  theme: QuoteCardThemeSchema.default("warm_ivory"),
  width: z.number().int().min(720).max(2048).default(1080),
  height: z.number().int().min(720).max(2400).default(1440),
});
export type QuoteCardRenderConfig = z.infer<typeof QuoteCardRenderConfigSchema>;

export const QuoteOverlayRenderConfigSchema = z.object({
  baseAssetId: UuidSchema,
  position: z.enum(["top_banner", "bottom_card"]).default("bottom_card"),
  title: z.string().trim().max(60).nullable().optional(),
  quoteItemIds: z.array(UuidSchema).max(4).optional(),
});
export type QuoteOverlayRenderConfig = z.infer<typeof QuoteOverlayRenderConfigSchema>;

export const CollageCoverRenderConfigSchema = z.object({
  beforeAssetId: UuidSchema,
  afterAssetId: UuidSchema,
  layout: z.enum(["split_horizontal", "split_vertical"]).default("split_horizontal"),
  beforeLabel: z.string().trim().min(1).max(24).default("改造前"),
  afterLabel: z.string().trim().min(1).max(24).default("改造后"),
  headline: z.string().trim().max(60).nullable().optional(),
});
export type CollageCoverRenderConfig = z.infer<typeof CollageCoverRenderConfigSchema>;

export const RenderQuoteCardRequestSchema = z.object({
  config: QuoteCardRenderConfigSchema.default({}),
  expectedQuoteVersion: z.number().int().positive().optional(),
});
export type RenderQuoteCardRequest = z.infer<typeof RenderQuoteCardRequestSchema>;

export const RenderQuoteOverlayRequestSchema = z.object({
  config: QuoteOverlayRenderConfigSchema,
  expectedQuoteVersion: z.number().int().positive().optional(),
});
export type RenderQuoteOverlayRequest = z.infer<typeof RenderQuoteOverlayRequestSchema>;

export const RenderCollageCoverRequestSchema = z.object({
  config: CollageCoverRenderConfigSchema,
});
export type RenderCollageCoverRequest = z.infer<typeof RenderCollageCoverRequestSchema>;

export const SubmitQuoteEditRequestSchema = z.object({
  sourceAssetId: UuidSchema,
  modelName: z.string().trim().min(1, "模型名称不能为空").max(120),
  regions: z.array(QuoteEditRegionSchema).min(1, "至少标定一个修改行区域").max(12),
  extraInstruction: z.string().trim().max(1000).nullable().optional(),
  expectedQuoteVersion: z.number().int().positive().optional(),
  forceNewAttempt: z.boolean().default(false),
});
export type SubmitQuoteEditRequest = z.infer<typeof SubmitQuoteEditRequestSchema>;

export const ConfirmFullImageRequestSchema = z.object({
  assetId: UuidSchema,
  expectedQuoteVersion: z.number().int().positive(),
  confirmCheckedTargetRows: z.literal(true),
  confirmCheckedOtherRowsAndLayout: z.literal(true),
});
export type ConfirmFullImageRequest = z.infer<typeof ConfirmFullImageRequestSchema>;

export const UploadAssetKindSchema = z.enum([
  "uploaded_quote_source",
  "uploaded_reference",
  "before",
  "after",
  "standalone",
]);
export type UploadAssetKind = z.infer<typeof UploadAssetKindSchema>;

export const UploadTaskMediaRequestSchema = z.object({
  slotId: UuidSchema.nullable().optional(),
  assetKind: UploadAssetKindSchema.default("uploaded_quote_source"),
  base64Data: z.string().trim().min(16, "图片数据不能为空"),
  filename: z.string().trim().max(200).nullable().optional(),
});
export type UploadTaskMediaRequest = z.infer<typeof UploadTaskMediaRequestSchema>;

export const IMAGE_COMPOSE_QUEUE_NAME = "image-compose" as const;

export const ImageComposeJobPayloadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("quote_card"),
    ownerUserId: UuidSchema,
    taskId: UuidSchema,
    slotId: UuidSchema,
    expectedQuoteVersion: z.number().int().positive(),
    config: QuoteCardRenderConfigSchema,
  }),
  z.object({
    kind: z.literal("quote_overlay"),
    ownerUserId: UuidSchema,
    taskId: UuidSchema,
    slotId: UuidSchema,
    expectedQuoteVersion: z.number().int().positive(),
    config: QuoteOverlayRenderConfigSchema,
  }),
  z.object({
    kind: z.literal("collage_cover"),
    ownerUserId: UuidSchema,
    taskId: UuidSchema,
    slotId: UuidSchema,
    config: CollageCoverRenderConfigSchema,
  }),
]);
export type ImageComposeJobPayload = z.infer<typeof ImageComposeJobPayloadSchema>;

/**
 * Honest ADR-0001 notice attached to existing-quote-image edit responses so UI & callers
 * never misinterpret unverified live chatgpt2api line-edit fidelity as production-verified.
 */
export const ADR_0001_QUOTE_EDIT_NOTICE =
  "ADR-0001: 现成报价清单图指定行改图能力仍待真实线上 chatgpt2api 实例完成 P0-02 旁行保真度实测，首批优先保障自建报价清单渲染闭环；改图结果必须对照原图完成整图确认。" as const;
