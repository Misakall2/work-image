import { describe, expect, it } from "vitest";
import { parseBatchDoubaoOutput, renderTemplateBody } from "./parser.js";

describe("Doubao template renderer and batch output parser (P1B-04)", () => {
  it("renders template variables and reports unresolved placeholders", () => {
    const res = renderTemplateBody("你好{{city}}{{trade_role}}，补充：{{missing_var}}", {
      city: "贵阳",
      trade_role: "瓦工",
    });

    expect(res.rendered).toBe("你好贵阳瓦工，补充：{{missing_var}}");
    expect(res.unresolvedVariables).toEqual(["missing_var"]);
  });

  it("parses out-of-order tokenized blocks and preserves unmarked blocks for manual pairing", () => {
    const raw = [
      "[TASK_TOKEN: WI-SECOND-22]",
      "标题：杭州老房卫生间砸墙贴砖避坑",
      "正文：先铲除起砂砂浆层到红砖，再涂界面剂薄贴。",
      "第二段：闭水试验必须满48小时。",
      "话题：#杭州装修 #老房翻新",
      "",
      "---",
      "标题：一段忘记写标识的自由输出",
      "正文：这段没有 TASK_TOKEN，应进入人工配对区而不是被静默丢弃。",
      "",
      "【TASK_TOKEN: WI-FIRST-11】",
      "标题：贵阳瓦工教你一招听空鼓",
      "正文：拿空鼓锤轻敲四角，声音发闷说明空鼓。",
      "#贵阳瓦工 #贴砖验收",
    ].join("\n");

    const blocks = parseBatchDoubaoOutput(raw);
    expect(blocks).toHaveLength(3);

    expect(blocks[0]?.rawToken).toBe("WI-SECOND-22");
    expect(blocks[0]?.title).toBe("杭州老房卫生间砸墙贴砖避坑");
    expect(blocks[0]?.body).toContain("闭水试验必须满48小时");
    expect(blocks[0]?.hashtags).toEqual(["杭州装修", "老房翻新"]);

    expect(blocks[1]?.rawToken).toBeNull();
    expect(blocks[1]?.title).toBe("一段忘记写标识的自由输出");

    expect(blocks[2]?.rawToken).toBe("WI-FIRST-11");
    expect(blocks[2]?.hashtags).toEqual(["贵阳瓦工", "贴砖验收"]);
  });

  it("handles Markdown bold/heading wrapped TASK_TOKEN lines from Doubao output", () => {
    const raw = [
      "### **[TASK_TOKEN: WI-MD-001]**",
      "标题：贵阳水电改造报价",
      "正文：强弱电分管走顶，交叉处包锡箔纸防干扰。",
      "话题：#贵阳水电",
      "",
      "- 【TASK_TOKEN: WI-MD-002】",
      "标题：成都木工吊顶工艺",
      "正文：轻钢龙骨双层石膏板转角整板L型切割防开裂。",
    ].join("\n");

    const blocks = parseBatchDoubaoOutput(raw);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.rawToken).toBe("WI-MD-001");
    expect(blocks[0]?.title).toBe("贵阳水电改造报价");
    expect(blocks[1]?.rawToken).toBe("WI-MD-002");
    expect(blocks[1]?.title).toBe("成都木工吊顶工艺");
  });
});
