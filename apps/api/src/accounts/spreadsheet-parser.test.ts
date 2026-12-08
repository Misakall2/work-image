import { describe, expect, it } from "vitest";
import { buildStoreZip } from "../claims/zip-store.js";
import {
  looksLikeScientificNotationCode,
  mapMatrixToAccountRows,
  parseDelimitedText,
  parseProfileBackfillPaste,
  parseXlsxBuffer,
  SpreadsheetParseError,
} from "./spreadsheet-parser.js";

function buildMinimalXlsx(rows: string[][]): Buffer {
  const sharedStrings: string[] = [];
  const sharedMap = new Map<string, number>();

  const getSharedIdx = (text: string): number => {
    const existing = sharedMap.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedMap.set(text, idx);
    return idx;
  };

  const escapeXml = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const colLetter = (idx: number) => String.fromCharCode(65 + idx);

  const sheetRowsXml = rows
    .map((cells, rIdx) => {
      const cellsXml = cells
        .map((cell, cIdx) => {
          if (cell === "") return "";
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          // Keep shared string for headers & text, and use inlineStr for row 2 col 1 to test both cell types
          if (rIdx === 1 && cIdx === 1) {
            return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
          }
          const sIdx = getSharedIdx(cell);
          return `<c r="${ref}" t="s"><v>${sIdx}</v></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join("");

  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("") +
    `</sst>`;

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  return buildStoreZip([
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(relsXml, "utf8") },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sharedStringsXml, "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml, "utf8") },
  ]);
}

describe("accounts spreadsheet-parser (P2A-01)", () => {
  it("parses CSV with UTF-8 BOM, quotes, and preserves leading-zero platformAccountCode strictly as text", () => {
    const csv = [
      "\uFEFF小红书昵称,小红书号,主页链接,城市,工种",
      '贵阳老房工长,\'000123456,https://www.xiaohongshu.com/user/profile/aaa111,贵阳,"瓦工,泥工"',
      "贵阳老房工长,00987654321012345,,贵阳,水电工",
    ].join("\n");

    const matrix = parseDelimitedText(csv);
    const rows = mapMatrixToAccountRows(matrix, "xhs");

    expect(rows).toHaveLength(2);
    expect(rows[0]?.platformAccountCode).toBe("000123456");
    expect(rows[0]?.tradeRole).toBe("瓦工,泥工");
    expect(rows[0]?.profileUrl).toBe("https://www.xiaohongshu.com/user/profile/aaa111");
    expect(rows[1]?.platformAccountCode).toBe("00987654321012345");
    expect(rows[1]?.profileUrl).toBeNull();
    expect(looksLikeScientificNotationCode("1.23457E+11")).toBe(true);
    expect(looksLikeScientificNotationCode("000123456")).toBe(false);
  });

  it("parses genuine .xlsx binary preserving sharedStrings, inlineStr, and text IDs without precision loss", () => {
    const xlsx = buildMinimalXlsx([
      ["昵称", "小红书号", "主页链接", "平台", "城市"],
      ["贵阳张工长", "0011223344", "https://www.xiaohongshu.com/user/profile/u001", "小红书", "贵阳"],
      ["贵阳张工长", "998877665544332211", "", "抖音", "遵义"],
    ]);

    const matrix = parseXlsxBuffer(xlsx);
    const rows = mapMatrixToAccountRows(matrix, "xhs");

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      rowNumber: 2,
      platform: "xhs",
      nickname: "贵阳张工长",
      platformAccountCode: "0011223344",
      profileUrl: "https://www.xiaohongshu.com/user/profile/u001",
      city: "贵阳",
    });
    expect(rows[1]).toMatchObject({
      rowNumber: 3,
      platform: "douyin",
      nickname: "贵阳张工长",
      platformAccountCode: "998877665544332211",
      profileUrl: null,
      city: "遵义",
    });
  });

  it("rejects corrupted/non-ZIP xlsx and XXE DOCTYPE payloads cleanly", () => {
    expect(() => parseXlsxBuffer(Buffer.from("not-a-zip-file"))).toThrow(SpreadsheetParseError);

    const maliciousZip = buildStoreZip([
      {
        name: "xl/worksheets/sheet1.xml",
        data: Buffer.from('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet/>'),
      },
    ]);
    expect(() => parseXlsxBuffer(maliciousZip)).toThrow(/不安全的 XML 实体声明/);
  });

  it("parses pasted multi-line profile URL backfill entries across delimiters", () => {
    const paste = [
      "小红书号\t主页链接",
      "00123456\thttps://www.xiaohongshu.com/user/profile/p1",
      "00998877,https://www.xiaohongshu.com/user/profile/p2",
      "抖音 | DY-8899 | https://www.douyin.com/user/d1",
    ].join("\n");

    const parsed = parseProfileBackfillPaste(paste, "xhs");
    expect(parsed).toEqual([
      {
        lineNumber: 2,
        platform: "xhs",
        platformAccountCode: "00123456",
        profileUrl: "https://www.xiaohongshu.com/user/profile/p1",
      },
      {
        lineNumber: 3,
        platform: "xhs",
        platformAccountCode: "00998877",
        profileUrl: "https://www.xiaohongshu.com/user/profile/p2",
      },
      {
        lineNumber: 4,
        platform: "douyin",
        platformAccountCode: "DY-8899",
        profileUrl: "https://www.douyin.com/user/d1",
      },
    ]);
  });
});
