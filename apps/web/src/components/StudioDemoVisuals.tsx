"use client";

export interface EditorialCoverPreset {
  id: string;
  src: string;
  label: string;
  keywords: string[];
}

export const EDITORIAL_COVER_PRESETS: EditorialCoverPreset[] = [
  {
    id: "living-cream",
    src: "/demo/living-cream.webp",
    label: "奶油风客厅",
    keywords: ["客厅", "奶油", "沙发", "软装", "配色", "采光"],
  },
  {
    id: "kitchen-wood",
    src: "/demo/kitchen-wood.webp",
    label: "原木风厨餐",
    keywords: ["厨房", "橱柜", "原木", "餐厨", "岛台", "餐厅"],
  },
  {
    id: "bath-minimal",
    src: "/demo/bath-minimal.webp",
    label: "极简卫生间",
    keywords: ["卫生间", "卫浴", "干湿", "贴砖", "浴室", "水电", "防水"],
  },
  {
    id: "bedroom-vintage",
    src: "/demo/bedroom-vintage.webp",
    label: "中古风卧室",
    keywords: ["卧室", "中古", "主卧", "床", "灯光", "胡桃木"],
  },
  {
    id: "wardrobe-custom",
    src: "/demo/wardrobe-custom.webp",
    label: "全屋定制衣柜",
    keywords: ["衣柜", "定制", "收纳", "柜门", "木工", "玄关", "全屋"],
  },
  {
    id: "balcony-sunlit",
    src: "/demo/balcony-sunlit.webp",
    label: "封窗阳台改造",
    keywords: ["阳台", "封窗", "小户型", "改造", "翻新", "老房"],
  },
];

export function pickEditorialCover(seedText: string, fallbackIndex = 0): EditorialCoverPreset {
  const normalized = seedText.trim();
  if (normalized) {
    const matched = EDITORIAL_COVER_PRESETS.find((preset) =>
      preset.keywords.some((kw) => normalized.includes(kw)),
    );
    if (matched) return matched;
    let hash = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      hash = (hash * 31 + normalized.charCodeAt(i)) % 10_007;
    }
    return EDITORIAL_COVER_PRESETS[Math.abs(hash) % EDITORIAL_COVER_PRESETS.length]!;
  }
  return EDITORIAL_COVER_PRESETS[Math.abs(fallbackIndex) % EDITORIAL_COVER_PRESETS.length]!;
}
