import { describe, expect, it } from "vitest";
import { buildStoreZip, parseStoreZip } from "./zip-store.js";

describe("zip-store lossless PKZIP builder (P1D-03)", () => {
  it("packs UTF-8 Chinese filename 文案.txt and binary PNG buffers losslessly with valid CRC32", () => {
    const textBuf = Buffer.from("标题：贵阳4㎡卫生间翻新\n\n正文内容...\n\n#贵阳装修", "utf8");
    const pngFakeBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

    const zip = buildStoreZip([
      { name: "文案.txt", data: textBuf },
      { name: "01-cover.png", data: pngFakeBytes },
    ]);

    expect(zip.readUInt32LE(0)).toBe(0x04034b50);

    const parsed = parseStoreZip(zip);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.name).toBe("文案.txt");
    expect(parsed[0]!.data.toString("utf8")).toBe(textBuf.toString("utf8"));
    expect(parsed[1]!.name).toBe("01-cover.png");
    expect(Buffer.compare(parsed[1]!.data, pngFakeBytes)).toBe(0);
  });
});
