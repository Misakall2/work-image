import { z } from "zod";
import { Sha256HexSchema } from "./common.js";

export const AllowedImageMimeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);
export type AllowedImageMime = z.infer<typeof AllowedImageMimeSchema>;

export const IMAGE_SECURITY_LIMITS = {
  maxBytes: 15 * 1024 * 1024,
  maxDimensionPx: 6000,
  maxTotalPixels: 36_000_000,
  maxRedirects: 2,
  connectTimeoutMs: 10_000,
  totalDownloadTimeoutMs: 30_000,
} as const;

export const RelayErrorCodeSchema = z.enum([
  "INVALID_RELAY_IMAGE",
  "SSRF_BLOCKED",
  "RELAY_TIMEOUT_UNCERTAIN",
  "RELAY_HTTP_ERROR",
  "RELAY_CONFIG_ERROR",
  "STORAGE_ERROR",
]);
export type RelayErrorCode = z.infer<typeof RelayErrorCodeSchema>;

export const RelayCapabilitiesSchema = z.object({
  supportsJobQuery: z.boolean().default(false),
  modelDiscoverySupported: z.boolean().default(true),
  discoveredModels: z.array(z.string().min(1)).default([]),
});
export type RelayCapabilities = z.infer<typeof RelayCapabilitiesSchema>;

export const ValidatedImageMetadataSchema = z.object({
  mimeType: AllowedImageMimeSchema,
  width: z.number().int().positive().max(IMAGE_SECURITY_LIMITS.maxDimensionPx),
  height: z.number().int().positive().max(IMAGE_SECURITY_LIMITS.maxDimensionPx),
  fileSize: z.number().int().positive().max(IMAGE_SECURITY_LIMITS.maxBytes),
  sha256: Sha256HexSchema,
});
export type ValidatedImageMetadata = z.infer<typeof ValidatedImageMetadataSchema>;

export const StoredMediaAssetDescriptorSchema = ValidatedImageMetadataSchema.extend({
  storageKey: z.string().min(1),
});
export type StoredMediaAssetDescriptor = z.infer<typeof StoredMediaAssetDescriptorSchema>;

export const RelayGenerateInputSchema = z.object({
  prompt: z.string().trim().min(1).max(8000),
  model: z.string().trim().min(1).max(120),
  size: z.string().trim().min(1).max(40).optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
});
export type RelayGenerateInput = z.infer<typeof RelayGenerateInputSchema>;

export const RelayEditInputSchema = RelayGenerateInputSchema.extend({
  refStorageKey: z.string().trim().min(1),
});
export type RelayEditInput = z.infer<typeof RelayEditInputSchema>;
