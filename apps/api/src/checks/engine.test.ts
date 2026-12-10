import { describe, expect, it } from "vitest";
import {
  computeUnionDeduplication,
  countVisibleChars,
  evaluateBuiltinCopyCheck,
} from "./engine.js";

const DOC_1_ID = "11111111-1111-4111-8111-111111111111";
const DOC_2_ID = "22222222-2222-4222-8222-222222222222";

describe("builtin copy check engine (P1C-01)", () => {
  it("counts visible body chars ignoring whitespace while keeping punctuation", () => {
    expect(countVisibleChars("老房卫生间， 贴砖前\n先测空鼓！")).toBe(14);
  });

  it("blocks on 【待填】 placeholders and must_fix risk words with full sentence context", () => {
    const result = evaluateBuiltinCopyCheck({
      title: "贵阳瓦工【待填】报价实录",
      body: "我们保证全贵阳最低价施工。卫生间漏水问题要看现场基层。",
      hashtags: ["贵阳装修"],
      mustKeepItems: ["先验收基层"],
      riskRules: [
        {
          word: "全贵阳最低价",
          severity: "must_fix",
          reason: "绝对化价格承诺",
          suggestion: "改为按项透明报价",
        },
        {
          word: "漏水",
          severity: "context_warn",
          reason: "需结合上下文避免绝对化表述",
        },
      ],
      corpus: [],
      charLimit: 900,
      lexiconScope: "个人词表 v1（2 条）",
      sampleScope: { referenceCount: 0, otherTaskCount: 0 },
    });

    expect(result.status).toBe("blocked");
    expect(result.placeholderHits).toHaveLength(1);
    expect(result.placeholderHits[0]?.field).toBe("title");
    expect(result.riskHits).toHaveLength(2);
    expect(result.riskHits[0]?.severity).toBe("must_fix");
    expect(result.riskHits[0]?.sentence).toContain("全贵阳最低价");
    expect(result.sanitizedResult.mustKeepChecks?.[0]?.found).toBe(false);
  });

  it("computes exact union deduplication length across overlapping sources (>= 12 chars) and warns at >= 5%", () => {
    // 14 normalized chars overlap in BOTH corpus docs: "原始墙面起砂必须铲除到红砖层"
    // Target body has 100 normalized chars total -> union length should be 14 (NOT 28!), ratio = 0.14 (>= 0.05 -> warn)
    const sharedPhrase = "原始墙面起砂必须铲除到红砖层";
    const uniqueTail = "然后涂刷墙固拉毛处理再采用优质瓷砖胶薄贴工艺留缝两毫米最后做满四十八小时闭水试验确认楼下无渗漏再交房验收合格为止谢谢大家关注老王施工队每日现场分享装修经验";
    const body = `${sharedPhrase}，${uniqueTail}！`;

    const dedup = computeUnionDeduplication(body, [
      {
        sourceType: "task_reference",
        sourceId: DOC_1_ID,
        sourceTitle: "参考文1",
        text: `今天验收发现：${sharedPhrase}，不能直接贴砖。`,
      },
      {
        sourceType: "other_task_draft",
        sourceId: DOC_2_ID,
        sourceTitle: "其他任务2",
        text: `老房翻新记住${sharedPhrase}再找平。`,
      },
    ]);

    expect(dedup.dupNumerator).toBe(sharedPhrase.length);
    expect(dedup.dupDenominator).toBe(sharedPhrase.length + uniqueTail.length);
    expect(dedup.dupRatio).toBeGreaterThanOrEqual(0.05);
    expect(dedup.dupMatches).toHaveLength(2);

    const evalRes = evaluateBuiltinCopyCheck({
      title: "贵阳老房卫生间验收",
      body,
      hashtags: [],
      mustKeepItems: [],
      riskRules: [],
      corpus: [
        {
          sourceType: "task_reference",
          sourceId: DOC_1_ID,
          sourceTitle: "参考文1",
          text: `今天验收发现：${sharedPhrase}，不能直接贴砖。`,
        },
      ],
      charLimit: 900,
      lexiconScope: "空表",
      sampleScope: { referenceCount: 1, otherTaskCount: 0 },
    });

    // >= 5% warns ONLY, never blocks
    expect(evalRes.status).toBe("warn");
    expect(evalRes.sanitizedResult.dupExceeded).toBe(true);
  });
});
