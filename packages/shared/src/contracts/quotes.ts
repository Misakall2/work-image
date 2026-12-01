import { z } from "zod";
import { QuotePresetSchema } from "./accounts.js";
import { UuidSchema } from "./common.js";

const DECIMAL_AMOUNT_RE = /^\d{1,8}(?:\.\d{1,2})?$/;

/**
 * Validates optional non-negative CNY amount as canonical decimal string or null.
 * Blank string normalizes to null so new quote items can safely start with empty amounts.
 */
export const QuoteAmountInputSchema = z
  .union([z.null(), z.literal(""), z.number().nonnegative().max(99_999_999.99), z.string().trim()])
  .transform((val, ctx): string | null => {
    if (val === null || val === "") {
      return null;
    }
    const asStr = typeof val === "number" ? String(val) : val;
    if (!DECIMAL_AMOUNT_RE.test(asStr)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "金额必须为非负数字（最多保留两位小数）",
      });
      return z.NEVER;
    }
    return asStr;
  });

const OptionalNullableScopeNote = z
  .string()
  .trim()
  .max(200)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

export const TaskQuoteItemSchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  itemName: z.string().min(1).max(80),
  unit: z.string().min(1).max(30),
  amount: z.string().nullable(),
  scopeNote: z.string().nullable(),
  sortOrder: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});
export type TaskQuoteItem = z.infer<typeof TaskQuoteItemSchema>;

export const StaleQuoteSlotSummarySchema = z.object({
  slotId: UuidSchema,
  slotType: z.string().min(1),
  assetId: UuidSchema,
  boundQuoteVersion: z.number().int().positive(),
  needsRecheck: z.boolean(),
});
export type StaleQuoteSlotSummary = z.infer<typeof StaleQuoteSlotSummarySchema>;

export const TaskQuoteStateSchema = z.object({
  taskId: UuidSchema,
  quoteVersion: z.number().int().positive(),
  hasPrice: z.boolean(),
  unfilledAmountCount: z.number().int().nonnegative(),
  quoteVerifiedVersion: z.number().int().positive().nullable(),
  isCopyQuoteStale: z.boolean(),
  staleQuoteSlots: z.array(StaleQuoteSlotSummarySchema),
  accountPresets: z.array(QuotePresetSchema),
  items: z.array(TaskQuoteItemSchema),
});
export type TaskQuoteState = z.infer<typeof TaskQuoteStateSchema>;

export const CreateQuoteItemRequestSchema = z.object({
  itemName: z.string().trim().min(1, "报价项目名不能为空").max(80),
  unit: z.string().trim().min(1, "计价单位不能为空").max(30),
  amount: QuoteAmountInputSchema.optional().default(null),
  scopeNote: OptionalNullableScopeNote,
  sortOrder: z.number().int().nonnegative().optional(),
});
export type CreateQuoteItemRequest = z.infer<typeof CreateQuoteItemRequestSchema>;

export const UpdateQuoteItemRequestSchema = z.object({
  itemName: z.string().trim().min(1).max(80).optional(),
  unit: z.string().trim().min(1).max(30).optional(),
  amount: QuoteAmountInputSchema.optional(),
  scopeNote: OptionalNullableScopeNote,
  sortOrder: z.number().int().nonnegative().optional(),
});
export type UpdateQuoteItemRequest = z.infer<typeof UpdateQuoteItemRequestSchema>;

export const ImportQuotePresetsRequestSchema = z.object({
  presetIndices: z.array(z.number().int().nonnegative()).max(50).optional(),
});
export type ImportQuotePresetsRequest = z.infer<typeof ImportQuotePresetsRequestSchema>;

export const VerifyCopyQuotesRequestSchema = z.object({
  expectedQuoteVersion: z.number().int().positive(),
});
export type VerifyCopyQuotesRequest = z.infer<typeof VerifyCopyQuotesRequestSchema>;

export const TaskQuoteStateResponseSchema = z.object({
  requestId: z.string().min(1),
  quoteState: TaskQuoteStateSchema,
});
export type TaskQuoteStateResponse = z.infer<typeof TaskQuoteStateResponseSchema>;
