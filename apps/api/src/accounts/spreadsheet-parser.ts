import { inflateRawSync } from "node:zlib";
import type { AccountImportFileType, Platform } from "@work-image/shared";

const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200;
const MAX_SINGLE_ENTRY_UNCOMPRESSED = 10 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 20 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;

export interface ParsedAccountSpreadsheetRow {
  rowNumber: number;
  platform: Platform;
  platformRaw: string | null;
  platformInvalid: boolean;
  platformAccountCode: string;
  nickname: string;
  profileUrl: string | null;
  platformUid: string | null;
  city: string | null;
  tradeRole: string | null;
  publicTitle: string | null;
  serviceArea: string | null;
  defaultTone: string | null;
}

export class SpreadsheetParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpreadsheetParseError";
  }
}

export function looksLikeScientificNotationCode(value: string): boolean {
  return /^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(value.trim());
}

/**
 * Normalize an account code read from CSV/Excel strictly as text.
 * Strips an explicit Excel leading apostrophe escape (e.g. `'00123456` -> `00123456`),
 * while preserving leading zeros and long digit sequences untouched.
 */
export function normalizeTextAccountCode(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.length > 1) {
    return trimmed.slice(1).trim();
  }
  return trimmed;
}

export function normalizePlatformValue(
  raw: string | null | undefined,
  defaultPlatform: Platform,
): { platform: Platform; invalid: boolean } {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) {
    return { platform: defaultPlatform, invalid: false };
  }
  if (cleaned === "xhs" || cleaned === "xiaohongshu" || cleaned === "小红书") {
    return { platform: "xhs", invalid: false };
  }
  if (cleaned === "douyin" || cleaned === "dy" || cleaned === "抖音") {
    return { platform: "douyin", invalid: false };
  }
  return { platform: defaultPlatform, invalid: true };
}

/**
 * RFC 4180 compliant CSV/TSV parser that preserves every cell strictly as raw text.
 */
export function parseDelimitedText(
  rawInput: string,
  forcedDelimiter?: "," | "\t",
): string[][] {
  const text = rawInput.replace(/^\uFEFF/, "");
  if (!text.trim()) {
    throw new SpreadsheetParseError("导入内容为空，请上传包含表头与数据的 CSV/Excel 文件");
  }

  let delimiter: "," | "\t" = forcedDelimiter ?? ",";
  if (!forcedDelimiter) {
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    const tabCount = (firstLine.match(/\t/g) ?? []).length;
    const commaCount = (firstLine.match(/,/g) ?? []).length;
    if (tabCount > commaCount) {
      delimiter = "\t";
    }
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"' && currentCell.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = "";
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && next === "\n") {
        i += 1;
      }
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
      if (rows.length > MAX_IMPORT_ROWS + 5) {
        throw new SpreadsheetParseError(`单次导入行数超过上限（最多 ${MAX_IMPORT_ROWS} 行）`);
      }
      continue;
    }

    currentCell += ch;
  }

  if (inQuotes) {
    throw new SpreadsheetParseError("CSV 引号未闭合，请检查表格格式后重试");
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#([0-9]+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function assertSafeXml(xml: string, entryName: string): void {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new SpreadsheetParseError(`Excel 内部文件 ${entryName} 包含不安全的 XML 实体声明`);
  }
}

function extractZipEntries(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 22) {
    throw new SpreadsheetParseError("Excel (.xlsx) 文件过小或格式损坏");
  }
  if (buf.length > MAX_ARCHIVE_BYTES) {
    throw new SpreadsheetParseError("Excel (.xlsx) 文件大小超过 8MB 限制");
  }
  if (buf.readUInt32LE(0) !== 0x04034b50) {
    throw new SpreadsheetParseError("文件不是有效的 .xlsx（ZIP）格式，请确认文件类型");
  }

  // Locate End of Central Directory record (PK\x05\x06) scanning backwards up to 65KB comment window
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new SpreadsheetParseError("Excel (.xlsx) 缺少 ZIP 目录尾记录，文件可能损坏");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new SpreadsheetParseError("Excel (.xlsx) 内部条目数量超出安全限制");
  }
  if (centralDirOffset + centralDirSize > buf.length) {
    throw new SpreadsheetParseError("Excel (.xlsx) 目录偏移非法");
  }

  const entries = new Map<string, Buffer>();
  let totalDecompressed = 0;
  let offset = centralDirOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new SpreadsheetParseError("Excel (.xlsx) ZIP 中央目录头损坏");
    }

    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    // Only decompress XML/rels files needed to read spreadsheet data
    if (!name.endsWith(".xml") && !name.endsWith(".rels")) {
      continue;
    }
    if (uncompressedSize > MAX_SINGLE_ENTRY_UNCOMPRESSED) {
      throw new SpreadsheetParseError(`Excel 内部文件 ${name} 解压体积超限`);
    }
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new SpreadsheetParseError(`Excel 内部文件 ${name} 本地头损坏`);
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new SpreadsheetParseError(`Excel 内部文件 ${name} 数据越界`);
    }

    const compressedData = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(compressedData);
    } else if (method === 8) {
      try {
        content = inflateRawSync(compressedData, {
          maxOutputLength: MAX_SINGLE_ENTRY_UNCOMPRESSED,
        });
      } catch {
        throw new SpreadsheetParseError(`Excel 内部文件 ${name} 解压失败或超过安全体积上限`);
      }
    } else {
      throw new SpreadsheetParseError(`Excel 内部文件 ${name} 使用了不支持的压缩方式 (${method})`);
    }

    totalDecompressed += content.length;
    if (totalDecompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new SpreadsheetParseError("Excel (.xlsx) 总解压体积超过安全上限");
    }

    entries.set(name, content);
  }

  return entries;
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      index = index * 26 + (code - 64);
    }
  }
  return Math.max(0, index - 1);
}

function parseSharedStringsXml(xml: string): string[] {
  assertSafeXml(xml, "xl/sharedStrings.xml");
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;

  let siMatch = siRegex.exec(xml);
  while (siMatch) {
    const inner = siMatch[1] ?? "";
    let combined = "";
    tRegex.lastIndex = 0;
    let tMatch = tRegex.exec(inner);
    while (tMatch) {
      combined += decodeXmlEntities(tMatch[1] ?? "");
      tMatch = tRegex.exec(inner);
    }
    strings.push(combined);
    siMatch = siRegex.exec(xml);
  }
  return strings;
}

function resolveFirstWorksheetPath(entries: Map<string, Buffer>): string {
  if (entries.has("xl/worksheets/sheet1.xml")) {
    return "xl/worksheets/sheet1.xml";
  }
  const workbookBuf = entries.get("xl/workbook.xml");
  const relsBuf = entries.get("xl/_rels/workbook.xml.rels");
  if (workbookBuf && relsBuf) {
    const wbXml = workbookBuf.toString("utf8");
    const relsXml = relsBuf.toString("utf8");
    assertSafeXml(wbXml, "xl/workbook.xml");
    assertSafeXml(relsXml, "xl/_rels/workbook.xml.rels");
    const firstSheetMatch = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wbXml);
    if (firstSheetMatch) {
      const rId = firstSheetMatch[1]!;
      const relRegex = new RegExp(
        `<Relationship\\b[^>]*\\bId="${rId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*\\bTarget="([^"]+)"`,
      );
      const relMatch = relRegex.exec(relsXml);
      if (relMatch) {
        const target = relMatch[1]!.replace(/^\/+/, "");
        const fullPath = target.startsWith("xl/") ? target : `xl/${target}`;
        if (entries.has(fullPath)) {
          return fullPath;
        }
      }
    }
  }

  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      return key;
    }
  }
  throw new SpreadsheetParseError("Excel (.xlsx) 中未找到有效的工作表");
}

/**
 * Zero-dependency, bounded, XXE-safe & zip-bomb-safe .xlsx first-sheet parser.
 * Reads all cells strictly as text strings without JS floating-point precision loss.
 */
export function parseXlsxBuffer(buf: Buffer): string[][] {
  const entries = extractZipEntries(buf);
  const sharedStringsBuf = entries.get("xl/sharedStrings.xml");
  const sharedStrings = sharedStringsBuf ? parseSharedStringsXml(sharedStringsBuf.toString("utf8")) : [];

  const sheetPath = resolveFirstWorksheetPath(entries);
  const sheetXml = entries.get(sheetPath)!.toString("utf8");
  assertSafeXml(sheetXml, sheetPath);

  const matrix: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

  let rowMatch = rowRegex.exec(sheetXml);
  while (rowMatch) {
    const rowInner = rowMatch[1] ?? "";
    const rowCells: string[] = [];
    cellRegex.lastIndex = 0;

    let colCursor = 0;
    let cellMatch = cellRegex.exec(rowInner);
    while (cellMatch) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";

      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]!) : colCursor;
      colCursor = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : "";

      let value = "";
      if (cellType === "inlineStr") {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch = tRegex.exec(body);
        while (tMatch) {
          value += decodeXmlEntities(tMatch[1] ?? "");
          tMatch = tRegex.exec(body);
        }
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1] ?? "") : "";
        if (cellType === "s") {
          const idx = Number.parseInt(rawV, 10);
          value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "";
        } else {
          // Preserve raw string verbatim (even numeric strings) so leading zeros / long IDs stay intact
          value = rawV;
        }
      }

      while (rowCells.length <= colIdx) {
        rowCells.push("");
      }
      rowCells[colIdx] = value;
      cellMatch = cellRegex.exec(rowInner);
    }

    matrix.push(rowCells);
    if (matrix.length > MAX_IMPORT_ROWS + 5) {
      throw new SpreadsheetParseError(`单次导入行数超过上限（最多 ${MAX_IMPORT_ROWS} 行）`);
    }
    rowMatch = rowRegex.exec(sheetXml);
  }

  if (matrix.length === 0) {
    throw new SpreadsheetParseError("Excel (.xlsx) 工作表为空，请检查表格内容");
  }
  return matrix;
}

type CanonicalColumnKey =
  | "platform"
  | "platformAccountCode"
  | "nickname"
  | "profileUrl"
  | "platformUid"
  | "city"
  | "tradeRole"
  | "publicTitle"
  | "serviceArea"
  | "defaultTone";

const HEADER_ALIAS_MAP: Record<string, CanonicalColumnKey> = {
  平台: "platform",
  platform: "platform",
  小红书号: "platformAccountCode",
  抖音号: "platformAccountCode",
  平台账号号: "platformAccountCode",
  账号号: "platformAccountCode",
  账号id: "platformAccountCode",
  红书号: "platformAccountCode",
  xhsid: "platformAccountCode",
  xhs_id: "platformAccountCode",
  xhscode: "platformAccountCode",
  douyinid: "platformAccountCode",
  douyin_id: "platformAccountCode",
  platformaccountcode: "platformAccountCode",
  platform_account_code: "platformAccountCode",
  accountcode: "platformAccountCode",
  account_code: "platformAccountCode",
  code: "platformAccountCode",
  昵称: "nickname",
  小红书昵称: "nickname",
  抖音昵称: "nickname",
  账号昵称: "nickname",
  账号名称: "nickname",
  名称: "nickname",
  nickname: "nickname",
  name: "nickname",
  主页链接: "profileUrl",
  主页地址: "profileUrl",
  主页url: "profileUrl",
  主页: "profileUrl",
  链接: "profileUrl",
  profileurl: "profileUrl",
  profile_url: "profileUrl",
  homepage: "profileUrl",
  url: "profileUrl",
  平台uid: "platformUid",
  platformuid: "platformUid",
  platform_uid: "platformUid",
  uid: "platformUid",
  城市: "city",
  所在城市: "city",
  city: "city",
  工种: "tradeRole",
  身份: "tradeRole",
  工种身份: "tradeRole",
  工种或身份: "tradeRole",
  角色: "tradeRole",
  traderole: "tradeRole",
  trade_role: "tradeRole",
  role: "tradeRole",
  对外称呼: "publicTitle",
  称呼: "publicTitle",
  publictitle: "publicTitle",
  public_title: "publicTitle",
  服务区域: "serviceArea",
  区域: "serviceArea",
  servicearea: "serviceArea",
  service_area: "serviceArea",
  默认语气: "defaultTone",
  语气: "defaultTone",
  defaulttone: "defaultTone",
  default_tone: "defaultTone",
};

function normalizeHeaderToken(raw: string): string {
  return raw
    .trim()
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .replace(/[\s*/\\\-·•：:]/g, "")
    .toLowerCase();
}

export function mapMatrixToAccountRows(
  matrix: string[][],
  defaultPlatform: Platform,
): ParsedAccountSpreadsheetRow[] {
  let headerRowIdx = -1;
  for (let i = 0; i < matrix.length; i += 1) {
    const row = matrix[i]!;
    if (row.some((cell) => cell.trim().length > 0)) {
      headerRowIdx = i;
      break;
    }
  }
  if (headerRowIdx < 0) {
    throw new SpreadsheetParseError("导入表格不包含有效表头行");
  }

  const headerRow = matrix[headerRowIdx]!;
  const colMap = new Map<CanonicalColumnKey, number>();
  for (let c = 0; c < headerRow.length; c += 1) {
    const normalized = normalizeHeaderToken(headerRow[c] ?? "");
    const mapped = HEADER_ALIAS_MAP[normalized];
    if (mapped && !colMap.has(mapped)) {
      colMap.set(mapped, c);
    }
  }

  if (!colMap.has("platformAccountCode") || !colMap.has("nickname")) {
    throw new SpreadsheetParseError(
      "无法识别必填表头列：请确保表格包含「昵称」与「小红书号 / 平台账号号」列",
    );
  }

  const result: ParsedAccountSpreadsheetRow[] = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const row = matrix[r]!;
    if (!row.some((cell) => cell.trim().length > 0)) {
      continue;
    }

    const readCell = (key: CanonicalColumnKey): string => {
      const idx = colMap.get(key);
      if (idx === undefined) return "";
      return (row[idx] ?? "").trim();
    };
    const readNullable = (key: CanonicalColumnKey): string | null => {
      const val = readCell(key);
      return val.length > 0 ? val : null;
    };

    const platformRaw = readNullable("platform");
    const { platform, invalid: platformInvalid } = normalizePlatformValue(
      platformRaw,
      defaultPlatform,
    );

    result.push({
      rowNumber: r + 1,
      platform,
      platformRaw,
      platformInvalid,
      platformAccountCode: normalizeTextAccountCode(readCell("platformAccountCode")),
      nickname: readCell("nickname"),
      profileUrl: readNullable("profileUrl"),
      platformUid: readNullable("platformUid"),
      city: readNullable("city"),
      tradeRole: readNullable("tradeRole"),
      publicTitle: readNullable("publicTitle"),
      serviceArea: readNullable("serviceArea"),
      defaultTone: readNullable("defaultTone"),
    });
  }

  if (result.length === 0) {
    throw new SpreadsheetParseError("表头下方未检测到任何数据行");
  }
  if (result.length > MAX_IMPORT_ROWS) {
    throw new SpreadsheetParseError(`单次导入数据行超过上限（最多 ${MAX_IMPORT_ROWS} 行）`);
  }

  return result;
}

export function detectFileType(
  fileName: string | undefined,
  explicitType: AccountImportFileType | undefined,
  buf?: Buffer,
): AccountImportFileType {
  if (explicitType) return explicitType;
  const lower = (fileName ?? "").toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".tsv")) return "tsv";
  if (lower.endsWith(".csv")) return "csv";
  if (buf && buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    return "xlsx";
  }
  return "csv";
}

export interface ParsedBackfillLine {
  lineNumber: number;
  platform: Platform;
  platformAccountCode: string;
  profileUrl: string;
}

/**
 * Parse pasted lines for centralized profile URL backfill.
 * Supports formats:
 *   `<accountCode>\t<profileUrl>`
 *   `<accountCode>,<profileUrl>`
 *   `<accountCode> | <profileUrl>`
 *   `<accountCode> <profileUrl>`
 *   `<platform>\t<accountCode>\t<profileUrl>`
 */
export function parseProfileBackfillPaste(
  pasteText: string,
  defaultPlatform: Platform,
): ParsedBackfillLine[] {
  const lines = pasteText.replace(/^\uFEFF/, "").split(/\r?\n/);
  const parsed: ParsedBackfillLine[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!.trim();
    if (!rawLine) continue;

    // Skip obvious header line if operator pasted directly from spreadsheet
    if (
      i === 0 &&
      /(小红书号|平台账号号|账号号|platform_account_code)/i.test(rawLine) &&
      !rawLine.includes("http://") &&
      !rawLine.includes("https://")
    ) {
      continue;
    }

    let parts: string[];
    if (rawLine.includes("\t")) {
      parts = rawLine.split("\t").map((s) => s.trim()).filter(Boolean);
    } else if (rawLine.includes("|") || rawLine.includes("｜")) {
      parts = rawLine.split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
    } else if (rawLine.includes(",") || rawLine.includes("，")) {
      parts = rawLine.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    } else {
      parts = rawLine.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    }

    if (parts.length >= 3) {
      const maybePlatform = normalizePlatformValue(parts[0], defaultPlatform);
      if (!maybePlatform.invalid && (parts[0]!.toLowerCase() === "xhs" || parts[0]!.toLowerCase() === "douyin" || parts[0] === "小红书" || parts[0] === "抖音")) {
        parsed.push({
          lineNumber: i + 1,
          platform: maybePlatform.platform,
          platformAccountCode: normalizeTextAccountCode(parts[1]!),
          profileUrl: parts[2]!,
        });
        continue;
      }
    }

    parsed.push({
      lineNumber: i + 1,
      platform: defaultPlatform,
      platformAccountCode: normalizeTextAccountCode(parts[0] ?? ""),
      profileUrl: parts[1] ?? "",
    });
  }

  return parsed;
}
