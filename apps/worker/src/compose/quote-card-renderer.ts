import type {
  CollageCoverRenderConfig,
  QuoteCardRenderConfig,
  QuoteCardTheme,
  QuoteOverlayRenderConfig,
} from "@work-image/shared";
import sharp, { type OverlayOptions } from "sharp";
import { validateAndInspectImageBuffer } from "../media/image-security.js";

/**
 * Enforce Tech Spec §1.3 2C4G memory guards on libvips / Sharp:
 * Disable internal operation/pixel cache (`sharp.cache(false)`) and pin libvips
 * thread concurrency to 1 so concurrent patrol + image composition stays well under 768 MB.
 */
export function configureSharpMemoryGuards(): {
  cacheMemoryMax: number;
  concurrency: number;
} {
  sharp.cache(false);
  sharp.concurrency(1);
  return {
    cacheMemoryMax: sharp.cache().memory.max,
    concurrency: sharp.concurrency(),
  };
}

configureSharpMemoryGuards();

export interface RenderableQuoteItem {
  id: string;
  itemName: string;
  unit: string;
  amount: string;
  scopeNote: string | null;
}

interface ThemePalette {
  bg: string;
  cardBg: string;
  headerBg: string;
  headerText: string;
  subText: string;
  rowAltBg: string;
  border: string;
  textPrimary: string;
  textMuted: string;
  accent: string;
  accentBg: string;
}

const THEME_PALETTES: Record<QuoteCardTheme, ThemePalette> = {
  warm_ivory: {
    bg: "#F6F1E7",
    cardBg: "#FFFFFF",
    headerBg: "#2C241E",
    headerText: "#FAF6F0",
    subText: "#D8C8B4",
    rowAltBg: "#FBF8F3",
    border: "#E6DAC8",
    textPrimary: "#241E19",
    textMuted: "#6F6255",
    accent: "#B84A24",
    accentBg: "#FCEEE8",
  },
  slate_pro: {
    bg: "#ECEFF4",
    cardBg: "#FFFFFF",
    headerBg: "#1E293B",
    headerText: "#F8FAFC",
    subText: "#CBD5E1",
    rowAltBg: "#F8FAFC",
    border: "#CBD5E1",
    textPrimary: "#0F172A",
    textMuted: "#475569",
    accent: "#0369A1",
    accentBg: "#E0F2FE",
  },
  blueprint: {
    bg: "#0F2942",
    cardBg: "#153657",
    headerBg: "#0A1D30",
    headerText: "#F0F9FF",
    subText: "#93C5FD",
    rowAltBg: "#193F64",
    border: "#2B5680",
    textPrimary: "#F8FAFC",
    textMuted: "#BFDBFE",
    accent: "#38BDF8",
    accentBg: "#0C4A6E",
  },
};

const SAFE_FONT_STACK =
  "Noto Sans CJK SC, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif";

export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateLabel(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function buildQuoteCardSvg(params: {
  items: RenderableQuoteItem[];
  config: QuoteCardRenderConfig;
  quoteVersion: number;
}): string {
  const { items, config, quoteVersion } = params;
  const palette = THEME_PALETTES[config.theme];
  const width = config.width;
  const height = config.height;
  const margin = Math.round(width * 0.055);
  const cardWidth = width - margin * 2;
  const cardHeight = height - margin * 2;
  const headerHeight = Math.round(height * 0.16);
  const footerHeight = Math.round(height * 0.085);
  const tableHeaderHeight = 64;
  const bodyTop = margin + headerHeight + 24;
  const bodyBottom = margin + cardHeight - footerHeight - 20;
  const availableRowsHeight = Math.max(200, bodyBottom - (bodyTop + tableHeaderHeight));
  const maxVisibleRows = Math.min(items.length, 16);
  const rowHeight = Math.max(
    52,
    Math.min(86, Math.floor(availableRowsHeight / Math.max(1, maxVisibleRows))),
  );

  const visibleItems = items.slice(0, maxVisibleRows);
  const overflowCount = items.length - visibleItems.length;

  const rowsMarkup = visibleItems
    .map((item, idx) => {
      const y = bodyTop + tableHeaderHeight + idx * rowHeight;
      const fill = idx % 2 === 1 ? palette.rowAltBg : palette.cardBg;
      const priceText = `${item.amount} ${item.unit}`;
      const scopeText = item.scopeNote ? truncateLabel(item.scopeNote, 26) : "";
      const titleY = scopeText ? y + Math.round(rowHeight * 0.44) : y + Math.round(rowHeight * 0.6);

      return `
        <rect x="${margin + 24}" y="${y}" width="${cardWidth - 48}" height="${rowHeight}" fill="${fill}" />
        <line x1="${margin + 24}" y1="${y + rowHeight}" x2="${margin + cardWidth - 24}" y2="${y + rowHeight}" stroke="${palette.border}" stroke-width="1" />
        <text x="${margin + 44}" y="${titleY}" fill="${palette.textPrimary}" font-size="28" font-weight="600" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(item.itemName, 18))}</text>
        ${
          scopeText
            ? `<text x="${margin + 44}" y="${y + Math.round(rowHeight * 0.78)}" fill="${palette.textMuted}" font-size="20" font-family="${SAFE_FONT_STACK}">${escapeXml(scopeText)}</text>`
            : ""
        }
        <text x="${margin + cardWidth - 44}" y="${y + Math.round(rowHeight * 0.6)}" text-anchor="end" fill="${palette.accent}" font-size="30" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(priceText, 22))}</text>
      `;
    })
    .join("");

  const overflowMarkup =
    overflowCount > 0
      ? `<text x="${margin + 44}" y="${bodyTop + tableHeaderHeight + visibleItems.length * rowHeight + 36}" fill="${palette.textMuted}" font-size="22" font-family="${SAFE_FONT_STACK}">${escapeXml(`另有 ${overflowCount} 项明细请在正文查看`)}</text>`
      : "";

  const subtitleMarkup = config.subtitle
    ? `<text x="${margin + 44}" y="${margin + headerHeight - 34}" fill="${palette.subText}" font-size="24" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(config.subtitle, 36))}</text>`
    : "";

  const footerText = config.footerNote?.trim() || "具体金额以现场实测为准";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="0" y="0" width="${width}" height="${height}" fill="${palette.bg}" />
  <rect x="${margin}" y="${margin}" width="${cardWidth}" height="${cardHeight}" rx="28" fill="${palette.cardBg}" stroke="${palette.border}" stroke-width="2" />
  <rect x="${margin}" y="${margin}" width="${cardWidth}" height="${headerHeight}" rx="28" fill="${palette.headerBg}" />
  <rect x="${margin}" y="${margin + headerHeight - 28}" width="${cardWidth}" height="28" fill="${palette.headerBg}" />
  <text x="${margin + 44}" y="${margin + 88}" fill="${palette.headerText}" font-size="46" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(config.title, 22))}</text>
  ${subtitleMarkup}
  <rect x="${margin + cardWidth - 196}" y="${margin + 42}" width="152" height="44" rx="22" fill="${palette.accentBg}" />
  <text x="${margin + cardWidth - 120}" y="${margin + 72}" text-anchor="middle" fill="${palette.accent}" font-size="22" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(`报价 V${quoteVersion}`)}</text>
  <rect x="${margin + 24}" y="${bodyTop}" width="${cardWidth - 48}" height="${tableHeaderHeight}" rx="12" fill="${palette.rowAltBg}" stroke="${palette.border}" stroke-width="1" />
  <text x="${margin + 44}" y="${bodyTop + 42}" fill="${palette.textMuted}" font-size="24" font-weight="700" font-family="${SAFE_FONT_STACK}">施工项目 / 适用范围</text>
  <text x="${margin + cardWidth - 44}" y="${bodyTop + 42}" text-anchor="end" fill="${palette.textMuted}" font-size="24" font-weight="700" font-family="${SAFE_FONT_STACK}">参考报价</text>
  ${rowsMarkup}
  ${overflowMarkup}
  <line x1="${margin + 32}" y1="${margin + cardHeight - footerHeight}" x2="${margin + cardWidth - 32}" y2="${margin + cardHeight - footerHeight}" stroke="${palette.border}" stroke-width="1.5" />
  <text x="${margin + 44}" y="${margin + cardHeight - Math.round(footerHeight * 0.38)}" fill="${palette.textMuted}" font-size="22" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(footerText, 44))}</text>
</svg>`;
}

export async function renderQuoteCardPng(params: {
  items: RenderableQuoteItem[];
  config: QuoteCardRenderConfig;
  quoteVersion: number;
}): Promise<{ buffer: Buffer; width: number; height: number; renderedItemCount: number }> {
  const svg = buildQuoteCardSvg(params);
  const buffer = await sharp(Buffer.from(svg, "utf8"))
    .png({ compressionLevel: 9 })
    .toBuffer();
  const validated = await validateAndInspectImageBuffer(buffer);
  return {
    buffer,
    width: validated.width,
    height: validated.height,
    renderedItemCount: Math.min(params.items.length, 16),
  };
}

export async function renderQuoteOverlayPng(params: {
  baseImageBuffer: Buffer;
  items: RenderableQuoteItem[];
  config: QuoteOverlayRenderConfig;
  quoteVersion: number;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const baseInfo = await validateAndInspectImageBuffer(params.baseImageBuffer);
  const width = baseInfo.width;
  const height = baseInfo.height;
  const displayItems = params.items.slice(0, 4);
  const padX = Math.max(24, Math.round(width * 0.04));
  const rowH = Math.max(36, Math.round(height * 0.045));
  const headerH = params.config.title ? Math.max(38, Math.round(height * 0.048)) : 16;
  const boxH = Math.min(Math.round(height * 0.42), headerH + displayItems.length * rowH + 28);
  const boxW = width - padX * 2;
  const boxY =
    params.config.position === "top_banner" ? Math.max(24, Math.round(height * 0.035)) : height - boxH - Math.max(24, Math.round(height * 0.035));
  const fontSize = Math.max(18, Math.min(34, Math.round(width * 0.028)));

  const linesMarkup = displayItems
    .map((item, idx) => {
      const y = boxY + headerH + idx * rowH + Math.round(rowH * 0.65);
      const priceText = `${item.amount} ${item.unit}`;
      return `
        <text x="${padX + 24}" y="${y}" fill="#FFFFFF" font-size="${fontSize}" font-weight="600" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(item.itemName, 16))}</text>
        <text x="${padX + boxW - 24}" y="${y}" text-anchor="end" fill="#FDE68A" font-size="${fontSize}" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(priceText, 18))}</text>
      `;
    })
    .join("");

  const titleMarkup = params.config.title
    ? `<text x="${padX + 24}" y="${boxY + Math.round(headerH * 0.72)}" fill="#F8FAFC" font-size="${Math.round(fontSize * 0.85)}" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(params.config.title, 24))} · V${params.quoteVersion}</text>`
    : "";

  const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="${padX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="18" fill="rgba(15, 23, 42, 0.78)" stroke="rgba(255,255,255,0.28)" stroke-width="2" />
    ${titleMarkup}
    ${linesMarkup}
  </svg>`;

  const buffer = await sharp(params.baseImageBuffer, { limitInputPixels: 36_000_000 })
    .composite([{ input: Buffer.from(overlaySvg, "utf8"), top: 0, left: 0 }])
    .png({ compressionLevel: 9 })
    .toBuffer();

  const validated = await validateAndInspectImageBuffer(buffer);
  return { buffer, width: validated.width, height: validated.height };
}

export async function renderBeforeAfterCollagePng(params: {
  beforeBuffer: Buffer;
  afterBuffer: Buffer;
  config: CollageCoverRenderConfig;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  await validateAndInspectImageBuffer(params.beforeBuffer);
  await validateAndInspectImageBuffer(params.afterBuffer);

  const width = 1080;
  const height = 1440;
  const isHorizontal = params.config.layout === "split_horizontal";
  const divider = 8;

  let composites: OverlayOptions[];
  let badgeSvg: string;

  if (isHorizontal) {
    const paneW = Math.floor((width - divider) / 2);
    const leftBuf = await sharp(params.beforeBuffer, { limitInputPixels: 36_000_000 })
      .resize(paneW, height, { fit: "cover", position: "center" })
      .png()
      .toBuffer();
    const rightBuf = await sharp(params.afterBuffer, { limitInputPixels: 36_000_000 })
      .resize(width - paneW - divider, height, { fit: "cover", position: "center" })
      .png()
      .toBuffer();

    badgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect x="${paneW}" y="0" width="${divider}" height="${height}" fill="#FFFFFF" />
      <rect x="28" y="36" width="156" height="54" rx="27" fill="rgba(15,23,42,0.78)" />
      <text x="106" y="72" text-anchor="middle" fill="#FFFFFF" font-size="28" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(params.config.beforeLabel)}</text>
      <rect x="${paneW + divider + 28}" y="36" width="156" height="54" rx="27" fill="rgba(184,74,36,0.9)" />
      <text x="${paneW + divider + 106}" y="72" text-anchor="middle" fill="#FFFFFF" font-size="28" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(params.config.afterLabel)}</text>
      ${
        params.config.headline
          ? `<rect x="44" y="${height - 136}" width="${width - 88}" height="88" rx="20" fill="rgba(15,23,42,0.82)" />
             <text x="${width / 2}" y="${height - 80}" text-anchor="middle" fill="#FFFFFF" font-size="36" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(params.config.headline, 24))}</text>`
          : ""
      }
    </svg>`;

    composites = [
      { input: leftBuf, left: 0, top: 0 },
      { input: rightBuf, left: paneW + divider, top: 0 },
      { input: Buffer.from(badgeSvg, "utf8"), left: 0, top: 0 },
    ];
  } else {
    const paneH = Math.floor((height - divider) / 2);
    const topBuf = await sharp(params.beforeBuffer, { limitInputPixels: 36_000_000 })
      .resize(width, paneH, { fit: "cover", position: "center" })
      .png()
      .toBuffer();
    const bottomBuf = await sharp(params.afterBuffer, { limitInputPixels: 36_000_000 })
      .resize(width, height - paneH - divider, { fit: "cover", position: "center" })
      .png()
      .toBuffer();

    badgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect x="0" y="${paneH}" width="${width}" height="${divider}" fill="#FFFFFF" />
      <rect x="32" y="32" width="156" height="54" rx="27" fill="rgba(15,23,42,0.78)" />
      <text x="110" y="68" text-anchor="middle" fill="#FFFFFF" font-size="28" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(params.config.beforeLabel)}</text>
      <rect x="32" y="${paneH + divider + 32}" width="156" height="54" rx="27" fill="rgba(184,74,36,0.9)" />
      <text x="110" y="${paneH + divider + 68}" text-anchor="middle" fill="#FFFFFF" font-size="28" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(params.config.afterLabel)}</text>
      ${
        params.config.headline
          ? `<rect x="44" y="${height - 136}" width="${width - 88}" height="88" rx="20" fill="rgba(15,23,42,0.82)" />
             <text x="${width / 2}" y="${height - 80}" text-anchor="middle" fill="#FFFFFF" font-size="36" font-weight="700" font-family="${SAFE_FONT_STACK}">${escapeXml(truncateLabel(params.config.headline, 24))}</text>`
          : ""
      }
    </svg>`;

    composites = [
      { input: topBuf, left: 0, top: 0 },
      { input: bottomBuf, left: 0, top: paneH + divider },
      { input: Buffer.from(badgeSvg, "utf8"), left: 0, top: 0 },
    ];
  }

  const buffer = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toBuffer();

  const validated = await validateAndInspectImageBuffer(buffer);
  return { buffer, width: validated.width, height: validated.height };
}
