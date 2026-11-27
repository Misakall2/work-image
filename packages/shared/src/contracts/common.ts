import { z } from "zod";

export const UuidSchema = z.string().uuid();
export const Sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/, "Expected 64-char lowercase hex SHA-256");
export const BeijingDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD in Asia/Shanghai");

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const PaginationMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
});
export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export function createPaginatedResponseSchema<TItem extends z.ZodTypeAny>(itemSchema: TItem) {
  return z.object({
    items: z.array(itemSchema),
    pagination: PaginationMetaSchema,
    requestId: z.string().min(1),
  });
}

export const StandardErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
]);
export type StandardErrorCode = z.infer<typeof StandardErrorCodeSchema>;

export const ValidationIssueSchema = z.object({
  path: z.string(),
  message: z.string().min(1),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

export const GenericApiErrorSchema = z.object({
  code: StandardErrorCodeSchema,
  message: z.string().min(1),
  requestId: z.string().min(1),
  details: z.array(ValidationIssueSchema).optional(),
});
export type GenericApiError = z.infer<typeof GenericApiErrorSchema>;
