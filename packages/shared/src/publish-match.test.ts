import { describe, expect, it } from "vitest";
import {
  computeBigramDiceSimilarity,
  normalizeForPublishMatch,
  scorePublishReleaseMatch,
} from "./publish-match.js";

describe("publish-match multi-version engine (PRD §3.6 & Tech Spec §2.3)", () => {
  it("normalizes hashtags, punctuation, and whitespace cleanly", () => {
    expect(normalizeForPublishMatch("贵阳89平全包！#贵阳装修 #毛坯房")).toBe("贵阳89平全包");
    expect(computeBigramDiceSimilarity("贵阳卫生间回填实拍", "贵阳卫生间回填实拍")).toBe(1);
  });

  it("matches a post published between V1 and V2 ONLY to V1 and rejects V2 by timestamp", () => {
    const releaseV1 = {
      id: "rel-v1",
      taskId: "task-1",
      releaseNo: 1,
      titleSnapshot: "贵阳90平毛坯全包880一平真实清单",
      bodySnapshot:
        "今天给大家分享贵阳观山湖90平毛坯房全包880元一平的施工明细，水电走顶、卫生间陶粒回填全部按合同验收。",
      approvedAt: "2026-12-07T02:00:00.000Z", // 10:00 BJ
      approvedDateBj: "2026-12-07",
    };
    const releaseV2 = {
      id: "rel-v2",
      taskId: "task-1",
      releaseNo: 2,
      titleSnapshot: "贵阳90平毛坯全包980一平升级清单",
      bodySnapshot:
        "今天给大家分享贵阳观山湖90平毛坯房全包980元一平的升级版施工明细，升级一线品牌管材和瓷砖胶。",
      approvedAt: "2026-12-07T06:00:00.000Z", // 14:00 BJ
      approvedDateBj: "2026-12-07",
    };
    const postPublishedAt1130 = {
      id: "post-1",
      platformPostId: "xhs_v1_actual",
      title: "贵阳90平毛坯全包880一平真实清单 #贵阳装修",
      body: "今天给大家分享贵阳观山湖90平毛坯房全包880元一平的施工明细，水电走顶、卫生间陶粒回填全部按合同验收。",
      publishedAt: "2026-12-07T03:30:00.000Z", // 11:30 BJ (after V1, before V2!)
      publishedDateBj: "2026-12-07",
    };

    const scoreV1 = scorePublishReleaseMatch(releaseV1, postPublishedAt1130);
    const scoreV2 = scorePublishReleaseMatch(releaseV2, postPublishedAt1130);

    expect(scoreV1.matched).toBe(true);
    expect(scoreV1.timeEligible).toBe(true);
    expect(scoreV1.similarityScore).toBeGreaterThan(0.95);

    expect(scoreV2.matched).toBe(false);
    expect(scoreV2.timeEligible).toBe(false);
    expect(scoreV2.reason).toBe("published_before_release");
  });

  it("ranks V2 above V1 when a post is published after V2 with V2's updated copy", () => {
    const releaseV1 = {
      id: "rel-v1",
      taskId: "task-1",
      releaseNo: 1,
      titleSnapshot: "厨房瓷砖美缝避坑指南",
      bodySnapshot: "老版本讲的是环氧彩砂基础施工步骤和常规灰缝配色方案，预算680元起。",
      approvedAt: "2026-12-07T02:00:00.000Z",
      approvedDateBj: "2026-12-07",
    };
    const releaseV2 = {
      id: "rel-v2",
      taskId: "task-1",
      releaseNo: 2,
      titleSnapshot: "厨房聚脲美缝耐黄变实测报价",
      bodySnapshot: "新版改用纯聚脲耐黄变美缝材料，油烟区好擦洗不变色，全屋报价920元含清缝验收。",
      approvedAt: "2026-12-07T06:00:00.000Z",
      approvedDateBj: "2026-12-07",
    };
    const postAfterV2 = {
      id: "post-2",
      platformPostId: "xhs_v2_actual",
      title: "厨房聚脲美缝耐黄变实测报价",
      body: "新版改用纯聚脲耐黄变美缝材料，油烟区好擦洗不变色，全屋报价920元含清缝验收。",
      publishedAt: "2026-12-07T07:00:00.000Z",
      publishedDateBj: "2026-12-07",
    };

    const scoreV1 = scorePublishReleaseMatch(releaseV1, postAfterV2);
    const scoreV2 = scorePublishReleaseMatch(releaseV2, postAfterV2);

    expect(scoreV2.matched).toBe(true);
    expect(scoreV2.similarityScore).toBe(1);
    expect(scoreV2.similarityScore).toBeGreaterThan(scoreV1.similarityScore);
  });

  it("supports missing-body fallback using title similarity while rejecting unrelated posts", () => {
    const release = {
      id: "rel-1",
      taskId: "task-1",
      releaseNo: 1,
      titleSnapshot: "卫生间沉箱陶粒回填4个验收细节",
      bodySnapshot: "正文内容...",
      approvedAt: "2026-12-07T02:00:00.000Z",
      approvedDateBj: "2026-12-07",
    };

    const similarNoBody = scorePublishReleaseMatch(release, {
      id: "p1",
      platformPostId: "x1",
      title: "卫生间沉箱陶粒回填4个验收细节！",
      body: null,
      publishedAt: "2026-12-07T03:00:00.000Z",
      publishedDateBj: "2026-12-07",
    });
    expect(similarNoBody.matched).toBe(true);
    expect(similarNoBody.bodyScore).toBeNull();
    expect(similarNoBody.similarityScore).toBe(0.95);

    const unrelatedNoBody = scorePublishReleaseMatch(release, {
      id: "p2",
      platformPostId: "x2",
      title: "周末带娃去黔灵山公园看猴子",
      body: null,
      publishedAt: "2026-12-07T03:00:00.000Z",
      publishedDateBj: "2026-12-07",
    });
    expect(unrelatedNoBody.matched).toBe(false);
    expect(unrelatedNoBody.reason).toBe("below_threshold");
  });

  it("handles clock-skew tolerance, date-only fallback, and rejects missing publish time", () => {
    const release = {
      id: "rel-1",
      taskId: "task-1",
      releaseNo: 1,
      titleSnapshot: "客厅通铺800x800柔光砖效果",
      bodySnapshot: "全屋通铺柔光砖不留过门石，对缝排版提前放线。",
      approvedAt: "2026-12-07T02:00:00.000Z",
      approvedDateBj: "2026-12-07",
    };

    // 3 minutes clock skew allowed
    const skewOk = scorePublishReleaseMatch(release, {
      id: "p-skew",
      platformPostId: "x-skew",
      title: release.titleSnapshot,
      body: release.bodySnapshot,
      publishedAt: "2026-12-07T01:57:00.000Z",
      publishedDateBj: "2026-12-07",
    });
    expect(skewOk.matched).toBe(true);

    // Date-only fallback (publishedAt=null, same BJ day)
    const dateOnlyOk = scorePublishReleaseMatch(release, {
      id: "p-date",
      platformPostId: "x-date",
      title: release.titleSnapshot,
      body: release.bodySnapshot,
      publishedAt: null,
      publishedDateBj: "2026-12-07",
    });
    expect(dateOnlyOk.matched).toBe(true);

    // Missing both publishedAt and publishedDateBj -> rejected
    const missingDate = scorePublishReleaseMatch(release, {
      id: "p-none",
      platformPostId: "x-none",
      title: release.titleSnapshot,
      body: release.bodySnapshot,
      publishedAt: null,
      publishedDateBj: null,
    });
    expect(missingDate.matched).toBe(false);
    expect(missingDate.reason).toBe("missing_publish_time");
  });
});
