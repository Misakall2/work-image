import { createHash } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  type AllowedImageMime,
  IMAGE_SECURITY_LIMITS,
  type StoredMediaAssetDescriptor,
} from "@work-image/shared";
import sharp, { type Metadata } from "sharp";
import { AppContractError } from "../errors.js";

export interface PutApiImageParams {
  ownerUserId: string;
  taskId: string;
  assetKind: string;
  buffer: Buffer;
}

export interface ApiMediaStore {
  putValidatedImage(params: PutApiImageParams): Promise<StoredMediaAssetDescriptor>;
  getObjectBuffer(storageKey: string): Promise<{ buffer: Buffer; mimeType?: AllowedImageMime }>;
}

function detectImageMimeFromMagicBytes(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function extensionForMime(mimeType: AllowedImageMime): string {
  switch (mimeType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
  }
}

function buildStorageKey(params: {
  ownerUserId: string;
  taskId: string;
  assetKind: string;
  sha256: string;
  mimeType: AllowedImageMime;
}): string {
  const safeKind = params.assetKind.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `tasks/${params.ownerUserId}/${params.taskId}/${safeKind}/${params.sha256}.${extensionForMime(params.mimeType)}`;
}

/**
 * Technical spec §2.5B server-side image validation on upload:
 * - Magic bytes only: image/jpeg, image/png, image/webp (rejects SVG, HTML, GIF, TIFF)
 * - Size <= 15 MB
 * - Sharp real pixel decode with limitInputPixels: 36_000_000, width/height <= 6000px
 */
export async function validateUploadedImageBuffer(buffer: Buffer): Promise<{
  mimeType: AllowedImageMime;
  width: number;
  height: number;
  fileSize: number;
  sha256: string;
}> {
  if (buffer.length === 0) {
    throw new AppContractError(400, "VALIDATION_ERROR", "Uploaded image buffer is empty");
  }
  if (buffer.length > IMAGE_SECURITY_LIMITS.maxBytes) {
    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      `Uploaded image exceeds ${IMAGE_SECURITY_LIMITS.maxBytes} bytes limit`,
    );
  }

  const mimeType = detectImageMimeFromMagicBytes(buffer);
  if (!mimeType) {
    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      "Unsupported image format: only JPEG, PNG, and WebP magic bytes are allowed",
    );
  }

  let metadata: Metadata;
  try {
    const instance = sharp(buffer, { limitInputPixels: IMAGE_SECURITY_LIMITS.maxTotalPixels });
    metadata = await instance.metadata();
    await instance
      .clone()
      .resize(1, 1, { fit: "inside" })
      .raw()
      .toBuffer();
  } catch (error) {
    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      `Image failed Sharp decode verification: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new AppContractError(400, "VALIDATION_ERROR", "Image has invalid dimensions");
  }
  if (
    width > IMAGE_SECURITY_LIMITS.maxDimensionPx ||
    height > IMAGE_SECURITY_LIMITS.maxDimensionPx
  ) {
    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      `Image dimensions ${width}x${height} exceed max ${IMAGE_SECURITY_LIMITS.maxDimensionPx}px`,
    );
  }
  if (width * height > IMAGE_SECURITY_LIMITS.maxTotalPixels) {
    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      `Image total pixels ${width * height} exceed max ${IMAGE_SECURITY_LIMITS.maxTotalPixels}`,
    );
  }

  const sha256 = createHash("sha256").update(buffer).digest("hex");
  return {
    mimeType,
    width,
    height,
    fileSize: buffer.length,
    sha256,
  };
}

export class InMemoryApiMediaStore implements ApiMediaStore {
  private readonly objects = new Map<string, { buffer: Buffer; mimeType: AllowedImageMime }>();

  async putValidatedImage(params: PutApiImageParams): Promise<StoredMediaAssetDescriptor> {
    const validated = await validateUploadedImageBuffer(params.buffer);
    const storageKey = buildStorageKey({
      ownerUserId: params.ownerUserId,
      taskId: params.taskId,
      assetKind: params.assetKind,
      sha256: validated.sha256,
      mimeType: validated.mimeType,
    });
    this.objects.set(storageKey, {
      buffer: Buffer.from(params.buffer),
      mimeType: validated.mimeType,
    });
    return {
      ...validated,
      storageKey,
    };
  }

  async getObjectBuffer(
    storageKey: string,
  ): Promise<{ buffer: Buffer; mimeType?: AllowedImageMime }> {
    const entry = this.objects.get(storageKey);
    if (!entry) {
      throw new AppContractError(404, "NOT_FOUND", "Media object not found in storage");
    }
    return {
      buffer: Buffer.from(entry.buffer),
      mimeType: entry.mimeType,
    };
  }
}

export class S3ApiMediaStore implements ApiMediaStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
  }) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async putValidatedImage(params: PutApiImageParams): Promise<StoredMediaAssetDescriptor> {
    const validated = await validateUploadedImageBuffer(params.buffer);
    const storageKey = buildStorageKey({
      ownerUserId: params.ownerUserId,
      taskId: params.taskId,
      assetKind: params.assetKind,
      sha256: validated.sha256,
      mimeType: validated.mimeType,
    });

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
        Body: params.buffer,
        ContentType: validated.mimeType,
        ContentLength: validated.fileSize,
      }),
    );

    return {
      ...validated,
      storageKey,
    };
  }

  async getObjectBuffer(
    storageKey: string,
  ): Promise<{ buffer: Buffer; mimeType?: AllowedImageMime }> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        }),
      );
      if (!response.Body) {
        throw new AppContractError(404, "NOT_FOUND", "Media object body is empty");
      }
      const bytes = await response.Body.transformToByteArray();
      const mimeType =
        response.ContentType === "image/png" ||
        response.ContentType === "image/jpeg" ||
        response.ContentType === "image/webp"
          ? response.ContentType
          : undefined;
      return {
        buffer: Buffer.from(bytes),
        mimeType,
      };
    } catch (error) {
      if (error instanceof AppContractError) throw error;
      throw new AppContractError(404, "NOT_FOUND", "Media object not found in storage");
    }
  }
}
