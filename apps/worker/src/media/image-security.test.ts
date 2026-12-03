import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  MediaSecurityError,
  downloadControlledImageBuffer,
  isBlockedIpAddress,
  validateAndInspectImageBuffer,
} from "./image-security.js";

describe("image security & SSRF guard (§2.5B)", () => {
  it("accepts valid PNG, JPEG, and WebP buffers with exact dimensions and sha256", async () => {
    const base = sharp({
      create: { width: 32, height: 24, channels: 3, background: { r: 100, g: 150, b: 200 } },
    });

    const [pngBuf, jpgBuf, webpBuf] = await Promise.all([
      base.clone().png().toBuffer(),
      base.clone().jpeg().toBuffer(),
      base.clone().webp().toBuffer(),
    ]);

    const pngMeta = await validateAndInspectImageBuffer(pngBuf);
    expect(pngMeta.mimeType).toBe("image/png");
    expect(pngMeta.width).toBe(32);
    expect(pngMeta.height).toBe(24);
    expect(pngMeta.sha256).toMatch(/^[a-f0-9]{64}$/);

    expect((await validateAndInspectImageBuffer(jpgBuf)).mimeType).toBe("image/jpeg");
    expect((await validateAndInspectImageBuffer(webpBuf)).mimeType).toBe("image/webp");
  });

  it("rejects SVG, HTML spoofed with PNG header, and oversized dimension bombs", async () => {
    await expect(
      validateAndInspectImageBuffer(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")),
    ).rejects.toMatchObject({ code: "INVALID_RELAY_IMAGE" });

    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      Buffer.from("<html>not a real png</html>"),
    ]);
    await expect(validateAndInspectImageBuffer(fakePng)).rejects.toBeInstanceOf(MediaSecurityError);

    // 6100x10 exceeds maxDimensionPx (6000)
    const tooWide = await sharp({
      create: { width: 6100, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    await expect(validateAndInspectImageBuffer(tooWide)).rejects.toMatchObject({
      code: "INVALID_RELAY_IMAGE",
    });
  });

  it("blocks private, loopback, link-local, cloud metadata, and IPv4-mapped IPv6 addresses", async () => {
    for (const badIp of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.10.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.100.200",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
    ]) {
      expect(isBlockedIpAddress(badIp)).toBe(true);
    }

    expect(isBlockedIpAddress("8.8.8.8")).toBe(false);
    expect(isBlockedIpAddress("2606:4700:4700::1111")).toBe(false);

    // Disallowed HTTP scheme & DNS resolving to metadata IP
    await expect(
      downloadControlledImageBuffer("http://example.com/a.png"),
    ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

    await expect(
      downloadControlledImageBuffer("https://evil.internal/img.png", {
        dnsLookup: async () => [{ address: "169.254.169.254" }],
      }),
    ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
  });
});
