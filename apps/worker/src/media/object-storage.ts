import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { AllowedImageMime, StoredMediaAssetDescriptor } from "@work-image/shared";
import {
  MediaSecurityError,
  extensionForImageMime,
  validateAndInspectImageBuffer,
} from "./image-security.js";

export interface PutValidatedImageParams {
  ownerUserId: string;
  taskId: string;
  assetKind: string;
  buffer: Buffer;
}

export interface MediaObjectStore {
  putValidatedImage(params: PutValidatedImageParams): Promise<StoredMediaAssetDescriptor>;
  getObjectBuffer(storageKey: string): Promise<{ buffer: Buffer; mimeType?: AllowedImageMime }>;
}

export function buildPrivateAssetStorageKey(params: {
  ownerUserId: string;
  taskId: string;
  assetKind: string;
  sha256: string;
  mimeType: AllowedImageMime;
}): string {
  const ext = extensionForImageMime(params.mimeType);
  const safeKind = params.assetKind.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `tasks/${params.ownerUserId}/${params.taskId}/${safeKind}/${params.sha256}.${ext}`;
}

export interface S3MediaObjectStoreConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export class S3MediaObjectStore implements MediaObjectStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3MediaObjectStoreConfig) {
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

  async putValidatedImage(params: PutValidatedImageParams): Promise<StoredMediaAssetDescriptor> {
    const validated = await validateAndInspectImageBuffer(params.buffer);
    const storageKey = buildPrivateAssetStorageKey({
      ownerUserId: params.ownerUserId,
      taskId: params.taskId,
      assetKind: params.assetKind,
      sha256: validated.sha256,
      mimeType: validated.mimeType,
    });

    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
          Body: params.buffer,
          ContentType: validated.mimeType,
          ContentLength: validated.fileSize,
          Metadata: {
            sha256: validated.sha256,
            width: String(validated.width),
            height: String(validated.height),
          },
        }),
      );
    } catch (error) {
      throw new MediaSecurityError(
        "STORAGE_ERROR",
        `Failed to upload asset to S3: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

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
        throw new MediaSecurityError("STORAGE_ERROR", `S3 object ${storageKey} has empty body`);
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
      if (error instanceof MediaSecurityError) throw error;
      throw new MediaSecurityError(
        "STORAGE_ERROR",
        `Failed to read S3 object ${storageKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}

export class InMemoryMediaObjectStore implements MediaObjectStore {
  private readonly objects = new Map<string, { buffer: Buffer; mimeType: AllowedImageMime }>();

  async putValidatedImage(params: PutValidatedImageParams): Promise<StoredMediaAssetDescriptor> {
    const validated = await validateAndInspectImageBuffer(params.buffer);
    const storageKey = buildPrivateAssetStorageKey({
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
      throw new MediaSecurityError("STORAGE_ERROR", `Object not found in memory store: ${storageKey}`);
    }
    return {
      buffer: Buffer.from(entry.buffer),
      mimeType: entry.mimeType,
    };
  }

  has(storageKey: string): boolean {
    return this.objects.has(storageKey);
  }

  size(): number {
    return this.objects.size;
  }
}
