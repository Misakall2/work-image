import { QuoteCardRenderConfigSchema } from "@work-image/shared";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  buildQuoteCardSvg,
  renderBeforeAfterCollagePng,
  renderQuoteCardPng,
  renderQuoteOverlayPng,
} from "./quote-card-renderer.js";

describe("quote-card-renderer & Sharp composition (P1C-05)", () => {
  it("escapes XML special characters and renders valid PNG dimensions for quote cards", async () => {
    const config = QuoteCardRenderConfigSchema.parse({
      title: '贵阳卫生间 <局改> & "主材" 清单',
      subtitle: "4㎡ 干湿分离",
      theme: "slate_pro",
      width: 900,
      height: 1200,
    });
    const items = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        itemName: "防水涂刷 <2遍>",
        unit: "元/㎡",
        amount: "58",
        scopeNote: "含墙面1.8m & 闭水试验",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        itemName: "地砖铺贴",
        unit: "元/㎡",
        amount: "72",
        scopeNote: null,
      },
    ];

    const svg = buildQuoteCardSvg({ items, config, quoteVersion: 3 });
    expect(svg).toContain("&lt;局改&gt;");
    expect(svg).toContain("&amp;");
    expect(svg).not.toContain("<局改>");

    const rendered = await renderQuoteCardPng({ items, config, quoteVersion: 3 });
    expect(rendered.width).toBe(900);
    expect(rendered.height).toBe(1200);
    expect(rendered.renderedItemCount).toBe(2);
    expect(rendered.buffer.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("composites quote overlay onto base image and renders before/after collage cover", async () => {
    const beforeBuf = await sharp({
      create: { width: 640, height: 800, channels: 3, background: { r: 120, g: 110, b: 100 } },
    })
      .png()
      .toBuffer();
    const afterBuf = await sharp({
      create: { width: 640, height: 800, channels: 3, background: { r: 230, g: 225, b: 215 } },
    })
      .png()
      .toBuffer();

    const overlay = await renderQuoteOverlayPng({
      baseImageBuffer: afterBuf,
      items: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          itemName: "全包参考价",
          unit: "元/套",
          amount: "12800",
          scopeNote: null,
        },
      ],
      config: {
        baseAssetId: "11111111-1111-4111-8111-111111111111",
        position: "bottom_card",
        title: "本篇报价",
      },
      quoteVersion: 2,
    });
    expect(overlay.width).toBe(640);
    expect(overlay.height).toBe(800);

    const collage = await renderBeforeAfterCollagePng({
      beforeBuffer: beforeBuf,
      afterBuffer: afterBuf,
      config: {
        beforeAssetId: "11111111-1111-4111-8111-111111111111",
        afterAssetId: "22222222-2222-4222-8222-222222222222",
        layout: "split_horizontal",
        beforeLabel: "改造前",
        afterLabel: "改造后",
        headline: "老旧卫生间翻新对比",
      },
    });
    expect(collage.width).toBe(1080);
    expect(collage.height).toBe(1440);
  });
});
