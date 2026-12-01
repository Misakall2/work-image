import type {
  RelayCapabilities,
  RelayEditInput,
  RelayErrorCode,
  RelayGenerateInput,
  StoredMediaAssetDescriptor,
} from "@work-image/shared";
import sharp from "sharp";
import {
  type ControlledDownloadOptions,
  MediaSecurityError,
  downloadControlledImageBuffer,
  extensionForImageMime,
  validateAndInspectImageBuffer,
} from "../media/image-security.js";
import type { MediaObjectStore } from "../media/object-storage.js";

export class ImageRelayError extends Error {
  constructor(
    public readonly code: RelayErrorCode,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "ImageRelayError";
  }
}

export interface RelayExecutionContext {
  ownerUserId: string;
  taskId: string;
  assetKind: string;
}

export interface RelayImageResult {
  asset: StoredMediaAssetDescriptor;
  relayJobId: string | null;
  revisedPrompt: string | null;
}

export interface ImageRelayAdapter {
  readonly capabilities: RelayCapabilities;
  listModels(): Promise<string[]>;
  generateImage(input: RelayGenerateInput, ctx: RelayExecutionContext): Promise<RelayImageResult>;
  editImage(input: RelayEditInput, ctx: RelayExecutionContext): Promise<RelayImageResult>;
}

export interface OpenAICompatRelayConfig {
  baseUrl: string;
  apiKey: string;
  defaultTimeoutMs?: number;
  supportsJobQuery?: boolean;
  downloadOptions?: ControlledDownloadOptions;
}

interface OpenAIImageItem {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
}

interface OpenAIImageResponse {
  id?: string;
  data?: OpenAIImageItem[];
  error?: { message?: string };
}

/**
 * OpenAI-compatible image relay adapter for chatgpt2api (/v1/models, /v1/images/generations, /v1/images/edits).
 * Per ADR-0001 & Tech Spec §2.5B:
 * - Never hardcodes model names, sizes, or P95 timeouts.
 * - Never passes arbitrary external URLs directly to the relay; edits always stream reference binary from private S3.
 * - Validates every relay response (b64_json or temporary url) via magic bytes + Sharp decode before writing to S3.
 */
export class OpenAICompatImageRelayAdapter implements ImageRelayAdapter {
  readonly capabilities: RelayCapabilities;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;
  private readonly downloadOptions: ControlledDownloadOptions;

  constructor(
    config: OpenAICompatRelayConfig,
    private readonly storage: MediaObjectStore,
  ) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 90_000;
    this.downloadOptions = config.downloadOptions ?? {};
    this.capabilities = {
      supportsJobQuery: config.supportsJobQuery ?? false,
      modelDiscoverySupported: true,
      discoveredModels: [],
    };
  }

  async listModels(): Promise<string[]> {
    const response = await this.fetchWithTimeout(`${this.baseUrl}/v1/models`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
      },
    }, 15_000);

    if (!response.ok) {
      throw new ImageRelayError(
        "RELAY_HTTP_ERROR",
        `Relay /v1/models returned HTTP ${response.status}`,
        response.status,
      );
    }

    const body = (await response.json()) as { data?: Array<{ id?: string }> };
    const ids = (body.data ?? [])
      .map((entry) => entry.id)
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0);
    return ids;
  }

  async generateImage(
    input: RelayGenerateInput,
    ctx: RelayExecutionContext,
  ): Promise<RelayImageResult> {
    const payload: Record<string, unknown> = {
      model: input.model,
      prompt: input.prompt,
      n: 1,
    };
    if (input.size) {
      payload.size = input.size;
    }

    const response = await this.fetchWithTimeout(
      `${this.baseUrl}/v1/images/generations`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      input.timeoutMs ?? this.defaultTimeoutMs,
    );

    return this.handleImageResponse(response, ctx);
  }

  async editImage(input: RelayEditInput, ctx: RelayExecutionContext): Promise<RelayImageResult> {
    // Strictly load reference image binary from private object storage (never forward external URLs)
    const refObj = await this.storage.getObjectBuffer(input.refStorageKey);
    const validatedRef = await validateAndInspectImageBuffer(refObj.buffer);
    const refExt = extensionForImageMime(validatedRef.mimeType);

    const formData = new FormData();
    formData.append("model", input.model);
    formData.append("prompt", input.prompt);
    formData.append("n", "1");
    if (input.size) {
      formData.append("size", input.size);
    }
    const blob = new Blob([new Uint8Array(refObj.buffer)], { type: validatedRef.mimeType });
    formData.append("image", blob, `reference.${refExt}`);

    const response = await this.fetchWithTimeout(
      `${this.baseUrl}/v1/images/edits`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
        },
        body: formData,
      },
      input.timeoutMs ?? this.defaultTimeoutMs,
    );

    return this.handleImageResponse(response, ctx);
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new ImageRelayError(
          "RELAY_TIMEOUT_UNCERTAIN",
          `Image relay timed out after ${timeoutMs}ms; generation result and billing state are uncertain`,
        );
      }
      throw new ImageRelayError(
        "RELAY_HTTP_ERROR",
        `Image relay network error: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async handleImageResponse(
    response: Response,
    ctx: RelayExecutionContext,
  ): Promise<RelayImageResult> {
    if (!response.ok) {
      throw new ImageRelayError(
        "RELAY_HTTP_ERROR",
        `Image relay returned HTTP ${response.status}`,
        response.status,
      );
    }

    const body = (await response.json()) as OpenAIImageResponse;
    const first = body.data?.[0];
    if (!first) {
      throw new ImageRelayError("INVALID_RELAY_IMAGE", "Image relay returned empty data array");
    }

    let rawBuffer: Buffer;
    try {
      if (typeof first.b64_json === "string" && first.b64_json.trim().length > 0) {
        rawBuffer = Buffer.from(first.b64_json.trim(), "base64");
      } else if (typeof first.url === "string" && first.url.trim().length > 0) {
        rawBuffer = await downloadControlledImageBuffer(first.url.trim(), this.downloadOptions);
      } else {
        throw new ImageRelayError(
          "INVALID_RELAY_IMAGE",
          "Image relay item contained neither b64_json nor url",
        );
      }

      // Secondary security check + private object storage persistence
      const storedAsset = await this.storage.putValidatedImage({
        ownerUserId: ctx.ownerUserId,
        taskId: ctx.taskId,
        assetKind: ctx.assetKind,
        buffer: rawBuffer,
      });

      return {
        asset: storedAsset,
        relayJobId: typeof body.id === "string" ? body.id : null,
        revisedPrompt: typeof first.revised_prompt === "string" ? first.revised_prompt : null,
      };
    } catch (error) {
      if (error instanceof ImageRelayError) throw error;
      if (error instanceof MediaSecurityError) {
        throw new ImageRelayError(error.code, error.message);
      }
      throw new ImageRelayError(
        "INVALID_RELAY_IMAGE",
        `Failed to process relay image: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export type MockRelayMode = "ok" | "timeout" | "invalid_image" | "http_error";

/**
 * Deterministic Mock adapter per ADR-0001 for decoupled local testing before live chatgpt2api P0-01 verification.
 */
export class MockImageRelayAdapter implements ImageRelayAdapter {
  readonly capabilities: RelayCapabilities = {
    supportsJobQuery: false,
    modelDiscoverySupported: true,
    discoveredModels: ["mock-image-v1"],
  };

  constructor(
    private readonly storage: MediaObjectStore,
    private mode: MockRelayMode = "ok",
  ) {}

  setMode(mode: MockRelayMode): void {
    this.mode = mode;
  }

  async listModels(): Promise<string[]> {
    return [...this.capabilities.discoveredModels];
  }

  async generateImage(
    input: RelayGenerateInput,
    ctx: RelayExecutionContext,
  ): Promise<RelayImageResult> {
    return this.produceMockImage(input.prompt, ctx);
  }

  async editImage(input: RelayEditInput, ctx: RelayExecutionContext): Promise<RelayImageResult> {
    // Enforce the same storage read invariant as production adapter
    const refObj = await this.storage.getObjectBuffer(input.refStorageKey);
    await validateAndInspectImageBuffer(refObj.buffer);
    return this.produceMockImage(`edit:${input.prompt}`, ctx);
  }

  private async produceMockImage(
    prompt: string,
    ctx: RelayExecutionContext,
  ): Promise<RelayImageResult> {
    if (this.mode === "timeout") {
      throw new ImageRelayError(
        "RELAY_TIMEOUT_UNCERTAIN",
        "Mock relay simulated uncertain timeout",
      );
    }
    if (this.mode === "http_error") {
      throw new ImageRelayError("RELAY_HTTP_ERROR", "Mock relay simulated HTTP 502", 502);
    }

    const buf =
      this.mode === "invalid_image"
        ? Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf8")
        : await sharp({
            create: {
              width: 64,
              height: 64,
              channels: 3,
              background: { r: 210, g: 220, b: 230 },
            },
          })
            .png()
            .toBuffer();

    try {
      const asset = await this.storage.putValidatedImage({
        ownerUserId: ctx.ownerUserId,
        taskId: ctx.taskId,
        assetKind: ctx.assetKind,
        buffer: buf,
      });
      return {
        asset,
        relayJobId: `mock_${asset.sha256.slice(0, 12)}`,
        revisedPrompt: prompt,
      };
    } catch (error) {
      if (error instanceof MediaSecurityError) {
        throw new ImageRelayError(error.code, error.message);
      }
      throw error;
    }
  }
}
