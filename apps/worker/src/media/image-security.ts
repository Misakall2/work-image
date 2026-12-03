import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import {
  type AllowedImageMime,
  IMAGE_SECURITY_LIMITS,
  type RelayErrorCode,
  type ValidatedImageMetadata,
} from "@work-image/shared";
import sharp from "sharp";

export class MediaSecurityError extends Error {
  constructor(
    public readonly code: RelayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MediaSecurityError";
  }
}

/**
 * Detect allowed raster image MIME strictly from file header magic bytes.
 * Never trusts HTTP Content-Type or filename extensions (§2.5B).
 */
export function detectAllowedImageMagic(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: "RIFF" + 4 bytes + "WEBP"
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function extensionForImageMime(mimeType: AllowedImageMime): "png" | "jpg" | "webp" {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpg";
  return "webp";
}

/**
 * Full secondary image validation per technical spec §2.5B:
 * 1. Size ceiling <= 15 MB
 * 2. Magic-byte allowlist: image/jpeg, image/png, image/webp only (rejects SVG, GIF, HTML, etc.)
 * 3. Sharp real decode with limitInputPixels=36_000_000 & dimension <= 6000px
 * 4. Computes SHA-256 hex digest of verified binary
 */
export async function validateAndInspectImageBuffer(
  buffer: Buffer,
): Promise<ValidatedImageMetadata> {
  if (buffer.length === 0) {
    throw new MediaSecurityError("INVALID_RELAY_IMAGE", "Image buffer is empty");
  }
  if (buffer.length > IMAGE_SECURITY_LIMITS.maxBytes) {
    throw new MediaSecurityError(
      "INVALID_RELAY_IMAGE",
      `Image size ${buffer.length} exceeds limit of ${IMAGE_SECURITY_LIMITS.maxBytes} bytes`,
    );
  }

  const mimeType = detectAllowedImageMagic(buffer);
  if (!mimeType) {
    throw new MediaSecurityError(
      "INVALID_RELAY_IMAGE",
      "Unsupported or spoofed image magic header (only JPEG, PNG, and WebP are allowed)",
    );
  }

  try {
    const instance = sharp(buffer, {
      limitInputPixels: IMAGE_SECURITY_LIMITS.maxTotalPixels,
      failOn: "error",
    });
    const metadata = await instance.metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    const format = metadata.format;

    if (
      (mimeType === "image/png" && format !== "png") ||
      (mimeType === "image/jpeg" && format !== "jpeg") ||
      (mimeType === "image/webp" && format !== "webp")
    ) {
      throw new MediaSecurityError(
        "INVALID_RELAY_IMAGE",
        `Decoded Sharp format (${String(format)}) does not match magic header (${mimeType})`,
      );
    }

    if (width <= 0 || height <= 0) {
      throw new MediaSecurityError("INVALID_RELAY_IMAGE", "Decoded image has invalid dimensions");
    }
    if (
      width > IMAGE_SECURITY_LIMITS.maxDimensionPx ||
      height > IMAGE_SECURITY_LIMITS.maxDimensionPx
    ) {
      throw new MediaSecurityError(
        "INVALID_RELAY_IMAGE",
        `Image dimensions ${width}x${height} exceed max ${IMAGE_SECURITY_LIMITS.maxDimensionPx}px`,
      );
    }
    if (width * height > IMAGE_SECURITY_LIMITS.maxTotalPixels) {
      throw new MediaSecurityError(
        "INVALID_RELAY_IMAGE",
        `Image total pixels ${width * height} exceed max ${IMAGE_SECURITY_LIMITS.maxTotalPixels}`,
      );
    }

    // Force full decode verification to reject truncated or corrupted image payloads
    await instance.stats();

    const sha256 = createHash("sha256").update(buffer).digest("hex");
    return {
      mimeType,
      width,
      height,
      fileSize: buffer.length,
      sha256,
    };
  } catch (error) {
    if (error instanceof MediaSecurityError) {
      throw error;
    }
    throw new MediaSecurityError(
      "INVALID_RELAY_IMAGE",
      `Image failed Sharp decode validation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (includes 100.100.100.200)
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (isIPv4(ip)) {
    return isBlockedIpv4(ip);
  }
  if (!isIPv6(ip)) {
    return true;
  }

  // Handle IPv4-mapped IPv6 addresses ::ffff:a.b.c.d
  const v4MappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4MappedDotted?.[1]) {
    return isBlockedIpv4(v4MappedDotted[1]);
  }
  // Handle hex IPv4-mapped IPv6 ::ffff:7f00:1
  const v4MappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (v4MappedHex?.[1] && v4MappedHex[2]) {
    const hi = Number.parseInt(v4MappedHex[1], 16);
    const lo = Number.parseInt(v4MappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(dotted);
  }

  if (ip === "::1" || ip === "::") return true;
  const firstSegment = ip.split(":")[0] ?? "";
  if (firstSegment.length > 0) {
    const firstWord = Number.parseInt(firstSegment, 16);
    // fc00::/7 (ULA)
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (multicast)
    if ((firstWord & 0xff00) === 0xff00) return true;
  }
  return false;
}

export interface ControlledDownloadOptions {
  maxBytes?: number;
  maxRedirects?: number;
  totalTimeoutMs?: number;
  /**
   * Local automated tests ONLY: permits http://127.0.0.1 / localhost mock servers.
   * Must NEVER be enabled in production.
   */
  allowUnsafeLocalHttpForTests?: boolean;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
}

async function assertUrlSafeForDownload(
  urlStr: string,
  options: ControlledDownloadOptions,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new MediaSecurityError("SSRF_BLOCKED", `Invalid URL: ${urlStr}`);
  }

  const isLocalTestAllowed = Boolean(options.allowUnsafeLocalHttpForTests);
  if (parsed.protocol !== "https:") {
    if (!(isLocalTestAllowed && parsed.protocol === "http:")) {
      throw new MediaSecurityError(
        "SSRF_BLOCKED",
        `Disallowed URL scheme "${parsed.protocol}" (only https:// is permitted)`,
      );
    }
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isLocalTestAllowed && (hostname === "127.0.0.1" || hostname === "localhost")) {
    return parsed;
  }

  if (isIPv4(hostname) || isIPv6(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new MediaSecurityError("SSRF_BLOCKED", `Blocked private or metadata IP: ${hostname}`);
    }
    return parsed;
  }

  const resolver =
    options.dnsLookup ??
    (async (host: string) => {
      const results = await lookup(host, { all: true });
      return results.map((r) => ({ address: r.address }));
    });

  const addresses = await resolver(hostname);
  if (addresses.length === 0) {
    throw new MediaSecurityError("SSRF_BLOCKED", `DNS resolution returned no addresses for ${hostname}`);
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new MediaSecurityError(
        "SSRF_BLOCKED",
        `Host "${hostname}" resolved to blocked IP ${entry.address}`,
      );
    }
  }

  return parsed;
}

/**
 * Controlled external image downloader per technical spec §2.5B:
 * - Enforces https:// + DNS/IP SSRF blocklist on every hop
 * - Max 2 redirects
 * - Streaming byte counter aborts immediately if > 15 MB
 * - Bounded total timeout (30s default)
 */
export async function downloadControlledImageBuffer(
  initialUrl: string,
  options: ControlledDownloadOptions = {},
): Promise<Buffer> {
  const maxBytes = options.maxBytes ?? IMAGE_SECURITY_LIMITS.maxBytes;
  const maxRedirects = options.maxRedirects ?? IMAGE_SECURITY_LIMITS.maxRedirects;
  const totalTimeoutMs = options.totalTimeoutMs ?? IMAGE_SECURITY_LIMITS.totalDownloadTimeoutMs;

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), totalTimeoutMs);

  try {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const safeUrl = await assertUrlSafeForDownload(currentUrl, options);
      const response = await fetch(safeUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new MediaSecurityError("INVALID_RELAY_IMAGE", "Redirect missing Location header");
        }
        if (hop === maxRedirects) {
          throw new MediaSecurityError(
            "SSRF_BLOCKED",
            `Exceeded maximum allowed redirects (${maxRedirects})`,
          );
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      if (!response.ok) {
        throw new MediaSecurityError(
          "INVALID_RELAY_IMAGE",
          `Controlled image download failed with HTTP ${response.status}`,
        );
      }

      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          throw new MediaSecurityError(
            "INVALID_RELAY_IMAGE",
            `Declared Content-Length ${declaredLength} exceeds max ${maxBytes} bytes`,
          );
        }
      }

      if (!response.body) {
        throw new MediaSecurityError("INVALID_RELAY_IMAGE", "Response body is empty");
      }

      const chunks: Buffer[] = [];
      let totalRead = 0;
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalRead += value.byteLength;
            if (totalRead > maxBytes) {
              await reader.cancel();
              throw new MediaSecurityError(
                "INVALID_RELAY_IMAGE",
                `Downloaded image stream exceeded max ${maxBytes} bytes`,
              );
            }
            chunks.push(Buffer.from(value));
          }
        }
      } finally {
        reader.releaseLock();
      }

      return Buffer.concat(chunks, totalRead);
    }

    throw new MediaSecurityError("SSRF_BLOCKED", "Redirect loop terminated unexpectedly");
  } catch (error) {
    if (error instanceof MediaSecurityError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new MediaSecurityError(
        "RELAY_TIMEOUT_UNCERTAIN",
        `Controlled image download timed out after ${totalTimeoutMs}ms`,
      );
    }
    throw new MediaSecurityError(
      "INVALID_RELAY_IMAGE",
      `Controlled image download error: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timeoutHandle);
  }
}
