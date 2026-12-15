import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  accounts,
  backupRuns,
  checkRuns,
  createDb,
  createDbPool,
  dailySchedules,
  mediaAssets,
  patrolAccountResults,
  patrolRuns,
  phoneGroups,
  postComments,
  postMetricSnapshots,
  referencePostRevisions,
  referencePosts,
  releaseAssets,
  riskWordRuleVersions,
  taskCopyDrafts,
  taskCopyVersions,
  taskImageSlots,
  taskQuoteItems,
  taskReleases,
  tasks,
  templates,
  templateVersions,
  users,
} from "@work-image/db";
import { todayBeijingDate } from "@work-image/shared";
import { and, eq } from "drizzle-orm";

function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

function daysAgoIso(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function dateBjOffset(daysAgo: number): string {
  const dt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000);
  return dt.toISOString().slice(0, 10);
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run local demo seed when NODE_ENV=production.");
  }

  const databaseUrl =
    process.env.DATABASE_URL ??
    "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@localhost:5432/work_image";
  const s3Endpoint = process.env.S3_ENDPOINT ?? "http://localhost:9000";
  const s3Region = process.env.S3_REGION ?? "us-east-1";
  const s3Bucket = process.env.S3_BUCKET ?? "work-image-dev";
  const s3AccessKey = process.env.S3_ACCESS_KEY_ID ?? "CHANGE_ME_S3_ACCESS_KEY";
  const s3SecretKey = process.env.S3_SECRET_ACCESS_KEY ?? "CHANGE_ME_S3_SECRET_KEY";
  const operatorUsername = process.env.OPERATOR_USERNAME ?? "operator";

  const pool = createDbPool(databaseUrl);
  const db = createDb(pool);
  const s3 = new S3Client({
    endpoint: s3Endpoint,
    region: s3Region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: s3AccessKey,
      secretAccessKey: s3SecretKey,
    },
  });

  const demoDir = path.resolve(process.cwd(), "../../apps/web/public/demo");
  const todayBj = todayBeijingDate();

  try {
    const [operator] = await db
      .select()
      .from(users)
      .where(eq(users.username, operatorUsername))
      .limit(1);

    if (!operator) {
      throw new Error(
        `Operator user "${operatorUsername}" not found. Run pnpm db:seed:operator first.`,
      );
    }

    const ownerUserId = operator.id;

    // Ensure today's backup_runs shows green verified status in local preview
    const existingBackup = await db
      .select()
      .from(backupRuns)
      .where(and(eq(backupRuns.backupDateBj, todayBj), eq(backupRuns.target, "postgres")))
      .limit(1);

    if (existingBackup.length === 0) {
      await db.insert(backupRuns).values({
        backupDateBj: todayBj,
        target: "postgres",
        status: "succeeded",
        storageKey: `backups/pg/work-image-${todayBj}.sql.gz.age`,
        sizeBytes: 2_480_120,
        verifiedOk: true,
        startedAt: new Date(Date.now() - 45 * 60 * 1000),
        finishedAt: new Date(Date.now() - 44 * 60 * 1000),
      });
    }

    // Check idempotency via demo sentinel account
    const [existingSentinel] = await db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.ownerUserId, ownerUserId),
          eq(accounts.platform, "xhs"),
          eq(accounts.platformAccountCode, "demo_luming_01"),
        ),
      )
      .limit(1);

    if (existingSentinel) {
      console.log(
        `Local demo studio data already seeded for "${operatorUsername}" (today backup verified: ${todayBj}).`,
      );
      return;
    }

    // 1. Phone group
    const [groupA] = await db
      .insert(phoneGroups)
      .values({
        ownerUserId,
        name: "一楼展示机 A 组",
        note: "负责奶油风与原木风主账号矩阵日常发布",
      })
      .returning();

    if (!groupA) throw new Error("Failed to insert demo phone group");

    // 2. Writing templates & Risk word rules
    const [tplCream] = await db
      .insert(templates)
      .values({
        ownerUserId,
        kind: "writing",
        name: "奶油风实拍案例爆款结构",
        isGlobal: true,
      })
      .returning();

    const [tplReno] = await db
      .insert(templates)
      .values({
        ownerUserId,
        kind: "writing",
        name: "老房翻新避坑干货结构",
        isGlobal: true,
      })
      .returning();

    if (tplCream) {
      await db.insert(templateVersions).values({
        ownerUserId,
        templateId: tplCream.id,
        versionNo: 1,
        contentBody:
          "开篇用真实面积与改造痛点切入 → 分 3 点拆解空间显大/采光/收纳细节 → 附上透明分项预算参考 → 结尾用温和提问引导评论区留言户型。",
        dependencyStatus: "ready",
      });
    }
    if (tplReno) {
      await db.insert(templateVersions).values({
        ownerUserId,
        templateId: tplReno.id,
        versionNo: 1,
        contentBody:
          "直接亮出老房原始问题与工期 → 拆解水电/防水/基层验收核心节点 → 说明不增项透明报价机制 → 提醒业主避坑关键点。",
        dependencyStatus: "ready",
      });
    }

    const existingRules = await db
      .select()
      .from(riskWordRuleVersions)
      .where(eq(riskWordRuleVersions.ownerUserId, ownerUserId))
      .limit(1);

    if (existingRules.length === 0) {
      await db.insert(riskWordRuleVersions).values({
        ownerUserId,
        versionNo: 1,
        isActive: true,
        items: [
          {
            word: "全网最低价",
            severity: "must_fix",
            category: "广告极限词",
            reason: "违反广告法极限用语，易触发限流",
            suggestion: "改为「同城透明清单报价」",
          },
          {
            word: "绝对零甲醛",
            severity: "must_fix",
            category: "环保夸大词",
            reason: "不可做绝对化环保承诺",
            suggestion: "改为「选用 ENF 级环保板材并附检测报告」",
          },
          {
            word: "第一品牌",
            severity: "warn",
            category: "排序类敏感词",
            reason: "易被平台判定为夸大宣传",
            suggestion: "改为「本地深耕 10 年口碑团队」",
          },
        ],
      });
    }

    // 3. 6 Realistic Chinese Interior Design Accounts
    const accountDefs = [
      {
        platform: "xhs" as const,
        platformAccountCode: "demo_luming_01",
        nickname: "鹿鸣全屋定制",
        profileUrl: "https://www.xiaohongshu.com/user/profile/demo_luming_01",
        profileBindStatus: "bound" as const,
        isMyPostingAccount: true,
        phoneGroupId: groupA.id,
        city: "上海",
        tradeRole: "全案设计 & 定制",
        publicTitle: "奶油风与原木风全屋实拍",
        serviceArea: "上海及周边江浙沪",
        defaultTone: "温暖真实、注重细节与预算透明",
        defaultQuotePresets: [
          { itemName: "全屋立邦乳胶漆通刷", unit: "元/平", scopeNote: "含基层腻子找平" },
          { itemName: "实木复合人字拼地板", unit: "元/平", scopeNote: "含防潮垫与踢脚线" },
          { itemName: "ENF 级一门到顶定制柜", unit: "元/投影平", scopeNote: "含缓冲五金铰链" },
        ],
      },
      {
        platform: "xhs" as const,
        platformAccountCode: "demo_qimu_02",
        nickname: "栖木空间改造",
        profileUrl: "https://www.xiaohongshu.com/user/profile/demo_qimu_02",
        profileBindStatus: "bound" as const,
        isMyPostingAccount: true,
        phoneGroupId: groupA.id,
        city: "杭州",
        tradeRole: "餐厨与全屋木作",
        publicTitle: "日式原木开放式餐厨专家",
        serviceArea: "杭州主城区及滨江萧山",
        defaultTone: "干练专业、爱用对比数据说话",
        defaultQuotePresets: [
          { itemName: "开放式厨房实木贴皮橱柜", unit: "元/延米", scopeNote: "含石英石台面" },
          { itemName: "岩板中岛餐桌一体定制", unit: "元/套", scopeNote: "含隐形轨道插座" },
        ],
      },
      {
        platform: "xhs" as const,
        platformAccountCode: "demo_chuwei_03",
        nickname: "极简厨卫实验室",
        profileUrl: "https://www.xiaohongshu.com/user/profile/demo_chuwei_03",
        profileBindStatus: "bound" as const,
        isMyPostingAccount: true,
        phoneGroupId: groupA.id,
        city: "南京",
        tradeRole: "水电瓦工与卫浴翻新",
        publicTitle: "小户型暗卫干湿分离实录",
        serviceArea: "南京全城老小区",
        defaultTone: "工长实话实说、接地气避坑",
        defaultQuotePresets: [
          { itemName: "卫生间墙地砖通铺+美缝", unit: "元/平", scopeNote: "含48小时闭水验收" },
          { itemName: "微水泥墙面与悬空浴室柜", unit: "元/套", scopeNote: "含防潮处理" },
        ],
      },
      {
        platform: "xhs" as const,
        platformAccountCode: "demo_naiyou_04",
        nickname: "奶油系小户型日记",
        profileUrl: "https://www.xiaohongshu.com/user/profile/demo_naiyou_04",
        profileBindStatus: "bound" as const,
        isMyPostingAccount: true,
        phoneGroupId: groupA.id,
        city: "苏州",
        tradeRole: "软装搭配与阳台改造",
        publicTitle: "90㎡以内显大收纳灵感库",
        serviceArea: "苏州园区及姑苏区",
        defaultTone: "亲切闺蜜口吻、注重生活氛围感",
        defaultQuotePresets: [],
      },
      {
        platform: "xhs" as const,
        platformAccountCode: "demo_laofang_05",
        nickname: "老房翻新研究所",
        profileUrl: "https://www.xiaohongshu.com/user/profile/demo_laofang_05",
        profileBindStatus: "bound" as const,
        isMyPostingAccount: false,
        phoneGroupId: groupA.id,
        city: "上海",
        tradeRole: "二手房整体翻新",
        publicTitle: "20年老公房拆改工地实录",
        serviceArea: "上海内环二手房",
        defaultTone: "严谨透明、按工序节点拆解",
        defaultQuotePresets: [],
      },
      {
        platform: "douyin" as const,
        platformAccountCode: "demo_ruanzhuang_06",
        nickname: "软装配色灵感集",
        profileUrl: null,
        profileBindStatus: "pending_profile" as const,
        isMyPostingAccount: false,
        phoneGroupId: groupA.id,
        city: "成都",
        tradeRole: "中古风卧室与灯光",
        publicTitle: "低饱和暖色软装样板间",
        serviceArea: "成都高新及天府新区",
        defaultTone: "审美在线、简短抓眼",
        defaultQuotePresets: [],
      },
    ];

    const insertedAccounts = await db
      .insert(accounts)
      .values(
        accountDefs.map((a) => ({
          ...a,
          ownerUserId,
          teamAdvantages: ["自有固定老师傅施工不转包", "清单透明零恶意增项", "48小时水电闭水验收"],
          defaultWritingTemplateId: tplCream?.id ?? null,
        })),
      )
      .returning();

    const accLuming = insertedAccounts[0]!;
    const accQimu = insertedAccounts[1]!;
    const accChuwei = insertedAccounts[2]!;
    const accNaiyou = insertedAccounts[3]!;
    const accLaofang = insertedAccounts[4]!;

    // 4. Patrol Run + Reference Posts + Metric Snapshots + Owner Inquiry Comments
    const [patrolRun] = await db
      .insert(patrolRuns)
      .values({
        ownerUserId,
        platform: "xhs",
        mode: "manual_boot",
        adapterName: "demo_studio_snapshot",
        totalAccounts: 6,
        validCount: 5,
        partialCount: 0,
        failedCount: 0,
        pendingProfileCount: 1,
        firstCandidateAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        finishedAt: new Date(Date.now() - 115 * 60 * 1000),
      })
      .returning();

    if (!patrolRun) throw new Error("Failed to insert patrol run");

    for (const acc of [accLuming, accQimu, accChuwei, accNaiyou, accLaofang]) {
      await db.insert(patrolAccountResults).values({
        ownerUserId,
        platform: "xhs",
        patrolRunId: patrolRun.id,
        accountId: acc.id,
        status: "valid",
        postsSeen: 8,
        observedAt: new Date(Date.now() - 115 * 60 * 1000),
      });
    }

    // Create 5 baseline dayAge=3 posts on accLuming so dayAge=3 median works cleanly (~85 likes, 9 comments)
    const baselineTitles = [
      "95平通刷可可蛋奶墙漆实拍，早晚光线对比分享",
      "客厅双眼皮吊顶到底做几公分不压层高？实测数据",
      "玄关800柜体这样留空，回家放包换鞋顺手太多",
      "电视背景墙放弃复杂造型，纯白乳胶漆+悬空地台",
      "窗帘盒预留22cm双轨，电动纱帘垂感太治愈了",
    ];

    for (let i = 0; i < baselineTitles.length; i += 1) {
      const bTitle = baselineTitles[i]!;
      const bBody = `${bTitle}。我们坚持把预算花在隐蔽工程和日常高频使用的五金板材上，少做积灰造型，入住半年依然像刚拍完毕业照一样清爽。`;
      const [bPost] = await db
        .insert(referencePosts)
        .values({
          ownerUserId,
          platform: "xhs",
          accountId: accLuming.id,
          platformPostId: `demo_base_${i + 1}`,
          sourceType: "patrol",
          url: `https://www.xiaohongshu.com/explore/demo_base_${i + 1}`,
          title: bTitle,
          body: bBody,
          bodyFetchStatus: "ok",
          publishedAt: daysAgoIso(18 + i),
          publishedDateBj: dateBjOffset(18 + i),
        })
        .returning();

      if (bPost) {
        const [rev] = await db
          .insert(referencePostRevisions)
          .values({
            ownerUserId,
            postId: bPost.id,
            platform: "xhs",
            revisionNo: 1,
            source: "patrol_fetch",
            title: bTitle,
            body: bBody,
            contentHash: sha256Hex(`${bTitle}\n${bBody}`),
            patrolRunId: patrolRun.id,
          })
          .returning();

        const [snap] = await db
          .insert(postMetricSnapshots)
          .values({
            ownerUserId,
            platform: "xhs",
            postId: bPost.id,
            patrolRunId: patrolRun.id,
            observationAttemptNo: 1,
            observedAt: daysAgoIso(15 + i),
            observedDateBj: dateBjOffset(15 + i),
            dayAge: 3,
            likesCount: 72 + i * 11,
            commentsCount: 7 + i * 2,
            isInitialIngest: true,
          })
          .returning();

        if (rev && snap) {
          await db
            .update(referencePosts)
            .set({
              currentRevisionId: rev.id,
              firstSnapshotId: snap.id,
              latestSnapshotId: snap.id,
            })
            .where(eq(referencePosts.id, bPost.id));
        }
      }
    }

    // 6 Featured Showcase Reference Posts (including Above Normal + Old Post Reflow candidates!)
    const featuredPosts = [
      {
        account: accLuming,
        platformPostId: "demo_feat_living_01",
        title: "108平奶油风客厅实拍！去客厅化+弧形沙发显大一倍",
        body: "套内 92㎡ 三室两厅，原始客厅采光偏暗。我们打通阳台垭口做通铺柔光砖，墙面通刷杏子灰乳胶漆，搭配弧形羊羔绒沙发与洞石茶几。\n\n全屋放弃繁复造型墙，只在吊顶隐藏防眩射灯和窗帘盒灯带，下午三点的阳光洒进来整个家都在发光！\n\n文末附本套硬装+定制透明清单，同城业主欢迎留户型参考～",
        daysAgo: 3,
        likes: 486,
        comments: 62,
        isReflow: false,
        inquiries: [
          {
            author: "小橘子准备装新房",
            content: "请问这套108平奶油风客厅全包下来大概多少预算呀？上海浦东可接吗？",
          },
          {
            author: "阿宁的理想家",
            content: "洞石茶几和羊羔绒沙发链接可以分享下吗？柔光砖是750×1500的吗？",
          },
        ],
      },
      {
        account: accQimu,
        platformPostId: "demo_feat_kitchen_02",
        title: "原木风开放式餐厨改造｜2.4米岛台+一门到顶太能装",
        body: "把原本闭塞的 U 型小厨房敲掉非承重墙，做成开放式岛台餐厨一体！\n\n1. 白橡木实木贴皮柜门搭配奶油白石英石台面，台面高度按女主人身高定制 86cm 洗菜不弯腰；\n2. 岛台下方嵌入洗碗机与轨道插座，平时冲咖啡、备菜、朋友小聚全在这里搞定；\n3. 高柜内嵌蒸烤箱+双开门冰箱，侧面见光板收口严丝合缝。",
        daysAgo: 2,
        likes: 342,
        comments: 38,
        isReflow: false,
        inquiries: [
          {
            author: "木子李在杭州",
            content: "开放式厨房油烟机吸力够吗？这套白橡木橱柜每延米怎么报价？",
          },
        ],
      },
      {
        account: accChuwei,
        platformPostId: "demo_feat_bath_03",
        title: "4.5平暗卫大翻身！微水泥+悬空浴室柜干湿分离全记录",
        body: "老小区 4.5㎡ 无窗暗卫最怕潮湿发霉和拥挤。这期工地我们做了三处关键调整：\n\n1. 墙地通铺防滑微水泥质感砖，美缝选同色环氧彩砂，视觉浑然一体；\n2. 浴室柜离地 25cm 悬空安装，改墙排下水不留卫生死角，圆镜后藏 3500K 暖光灯带；\n3. 淋浴区用超白长虹玻璃极窄隔断，48 小时闭水验收零渗漏。",
        daysAgo: 26,
        likes: 298,
        comments: 41,
        isReflow: true,
        inquiries: [
          {
            author: "老房翻新头秃中",
            content: "师傅请问南京老小区卫生间全套砸墙重做工期要几天？大概多少钱？",
          },
        ],
      },
      {
        account: accNaiyou,
        platformPostId: "demo_feat_balcony_04",
        title: "小户型阳台封窗改造｜6㎡茶室+阅读飘窗治愈每一天",
        body: "南向 6㎡ 阳台以前只用来晾衣堆杂物，实在太浪费！封上系统断桥铝全景落地窗后，一侧做通顶家政柜藏下洗烘套装，另一侧打通卡座地台+实木茶几，摆上一棵高挑橄榄树。\n\n周末窝在这里喝茶看书晒太阳，成了全家待得最久的角落。",
        daysAgo: 4,
        likes: 265,
        comments: 29,
        isReflow: false,
        inquiries: [],
      },
      {
        account: accLuming,
        platformPostId: "demo_feat_wardrobe_05",
        title: "全屋定制一门到顶衣柜避坑！拉直器+隐藏反弹器实测",
        body: "很多业主担心一门到顶衣柜变形，其实只要盯紧 3 个细节：\n\n1. 柜门高度超过 2.35 米必须双装内嵌拉直器，板材选 ENF 级实木多层或欧松板；\n2. 抽屉提前规划在腰部黄金区，长短挂衣区留足 145cm/95cm，不用叠衣服太省心；\n3. 局部留 45cm 开放格配长虹玻璃与感应暖光灯带，高级感瞬间拉满。",
        daysAgo: 3,
        likes: 394,
        comments: 44,
        isReflow: false,
        inquiries: [
          {
            author: "甜甜妈装修记",
            content: "请问这种肤感暖杏色柜门容易留手印吗？投影面积怎么算价呀？",
          },
        ],
      },
      {
        account: accLaofang,
        platformPostId: "demo_feat_bedroom_06",
        title: "中古风主卧怎么装不显老气？胡桃木+暖白墙配色公式",
        body: "中古风的精髓在于温润克制：墙面保留珍珠白打底，只在床头背景和床架引入黑胡桃木质感，床品用橄榄绿与赤陶砖红点缀，床头放一盏经典包豪斯台灯。\n\n拉上百叶帘，午后光影落在被单上，每天回家都像住进精品设计酒店。",
        daysAgo: 32,
        likes: 218,
        comments: 27,
        isReflow: true,
        inquiries: [
          {
            author: "栗子酱Home",
            content: "黑胡桃木床头护墙板多少钱一平？百叶帘会不会漏光呀？",
          },
        ],
      },
    ];

    const createdRefPosts: (typeof referencePosts.$inferSelect)[] = [];

    for (const item of featuredPosts) {
      const [post] = await db
        .insert(referencePosts)
        .values({
          ownerUserId,
          platform: "xhs",
          accountId: item.account.id,
          platformPostId: item.platformPostId,
          sourceType: "patrol",
          url: `https://www.xiaohongshu.com/explore/${item.platformPostId}`,
          title: item.title,
          body: item.body,
          bodyFetchStatus: "ok",
          publishedAt: daysAgoIso(item.daysAgo),
          publishedDateBj: dateBjOffset(item.daysAgo),
        })
        .returning();

      if (!post) continue;
      createdRefPosts.push(post);

      const [rev] = await db
        .insert(referencePostRevisions)
        .values({
          ownerUserId,
          postId: post.id,
          platform: "xhs",
          revisionNo: 1,
          source: "patrol_fetch",
          title: item.title,
          body: item.body,
          contentHash: sha256Hex(`${item.title}\n${item.body}`),
          patrolRunId: patrolRun.id,
        })
        .returning();

      let firstSnapId: string;
      let latestSnapId: string;

      if (item.isReflow) {
        const [snap1] = await db
          .insert(postMetricSnapshots)
          .values({
            ownerUserId,
            platform: "xhs",
            postId: post.id,
            patrolRunId: patrolRun.id,
            observationAttemptNo: 1,
            observedAt: daysAgoIso(5),
            observedDateBj: dateBjOffset(5),
            dayAge: item.daysAgo - 5,
            likesCount: item.likes - 74,
            commentsCount: item.comments - 9,
            isInitialIngest: true,
          })
          .returning();
        const [snap2] = await db
          .insert(postMetricSnapshots)
          .values({
            ownerUserId,
            platform: "xhs",
            postId: post.id,
            patrolRunId: patrolRun.id,
            observationAttemptNo: 2,
            observedAt: new Date(Date.now() - 60 * 60 * 1000),
            observedDateBj: todayBj,
            dayAge: item.daysAgo,
            likesCount: item.likes,
            commentsCount: item.comments,
            isInitialIngest: false,
          })
          .returning();
        firstSnapId = snap1!.id;
        latestSnapId = snap2!.id;
      } else {
        const [snap] = await db
          .insert(postMetricSnapshots)
          .values({
            ownerUserId,
            platform: "xhs",
            postId: post.id,
            patrolRunId: patrolRun.id,
            observationAttemptNo: 1,
            observedAt: new Date(Date.now() - 60 * 60 * 1000),
            observedDateBj: todayBj,
            dayAge: item.daysAgo,
            likesCount: item.likes,
            commentsCount: item.comments,
            isInitialIngest: true,
          })
          .returning();
        firstSnapId = snap!.id;
        latestSnapId = snap!.id;
      }

      await db
        .update(referencePosts)
        .set({
          currentRevisionId: rev?.id ?? null,
          firstSnapshotId: firstSnapId,
          latestSnapshotId: latestSnapId,
        })
        .where(eq(referencePosts.id, post.id));

      for (let idx = 0; idx < item.inquiries.length; idx += 1) {
        const inq = item.inquiries[idx]!;
        await db.insert(postComments).values({
          ownerUserId,
          postId: post.id,
          platformCommentId: `${item.platformPostId}_c_${idx + 1}`,
          isTraceable: true,
          authorName: inq.author,
          content: inq.content,
          commentedAt: new Date(Date.now() - (30 + idx * 18) * 60 * 1000),
          isInquiryDetected: true,
        });
      }
    }

    // Helper: Upload real demo interior WebP to MinIO & create media_asset + image_slot
    async function attachRealDemoSlide(params: {
      taskId: string;
      filename: string;
      slotType: "standalone" | "before" | "after" | "collage_cover" | "quote_generated";
      sortOrder: number;
      isCover: boolean;
      boundQuoteVersion?: number | null;
      confirmQuoteVersion?: number | null;
    }) {
      const filePath = path.join(demoDir, params.filename);
      const buf = await readFile(filePath);
      const digest = sha256Hex(buf);
      const storageKey = `tasks/${ownerUserId}/${params.taskId}/demo-${params.sortOrder}-${params.filename}`;

      await s3.send(
        new PutObjectCommand({
          Bucket: s3Bucket,
          Key: storageKey,
          Body: buf,
          ContentType: "image/webp",
        }),
      );

      const [slot] = await db
        .insert(taskImageSlots)
        .values({
          taskId: params.taskId,
          ownerUserId,
          slotType: params.slotType,
          sortOrder: params.sortOrder,
          isCover: params.isCover,
          needsRecheck: false,
        })
        .returning();

      const [asset] = await db
        .insert(mediaAssets)
        .values({
          taskId: params.taskId,
          ownerUserId,
          slotId: slot!.id,
          storageKey,
          sha256: digest,
          mimeType: "image/webp",
          width: 750,
          height: 1000,
          fileSize: buf.byteLength,
          assetKind: params.slotType === "quote_generated" ? "quote_card" : "generated",
          boundQuoteVersion: params.boundQuoteVersion ?? null,
          fullImageConfirmedAt: params.confirmQuoteVersion ? new Date() : null,
          fullImageConfirmedQuoteVersion: params.confirmQuoteVersion ?? null,
        })
        .returning();

      await db
        .update(taskImageSlots)
        .set({ selectedAssetId: asset!.id })
        .where(eq(taskImageSlots.id, slot!.id));

      return { slot: slot!, asset: asset! };
    }

    // 5. Task 1 (editing): 鹿鸣全屋定制 — 3 real 3:4 photos + live copy + quotes
    const task1Title = "108平奶油风客厅毕业实拍｜不砸墙也能显大一倍的3个秘诀";
    const task1Body =
      "这套上海 108㎡（套内 92㎡）的三室两厅刚刚交付，业主是一对喜欢温暖极简氛围的年轻夫妻。\n\n① 客厅与南阳台彻底打通，全屋通铺 750×1500 暖灰柔光砖，取消过门石后视觉直接拉伸 2 米；\n② 墙面统一刷珍珠奶油白，放弃繁琐电视背景造型，只用双眼皮边吊藏住窗帘盒和防眩射灯，层高完全不压抑；\n③ 全屋定制一门到顶暖杏色收纳柜，把扫地机、行李箱和换季杂物统统藏起来，入住半年依然像样板间一样清爽。\n\n同城想参考这套透明硬装+定制预算清单的业主，欢迎在评论区留下你的户型面积，我按空间拆给你看～";
    const task1Tags = ["奶油风装修", "客厅设计", "全屋定制", "上海装修", "装修毕业照"];
    const task1Hash = sha256Hex(`${task1Title}\n${task1Body}\n${task1Tags.join(",")}`);

    const [task1] = await db
      .insert(tasks)
      .values({
        ownerUserId,
        platform: "xhs",
        accountId: accLuming.id,
        referencePostId: createdRefPosts[0]?.id ?? null,
        workStatus: "editing",
        accountProfileSnapshot: {
          city: accLuming.city,
          tradeRole: accLuming.tradeRole,
          defaultTone: accLuming.defaultTone,
        },
        topicAngle: "108平奶油风客厅实拍，拆解显大采光与透明预算清单",
        openingHook: "客厅显大的秘诀从来不是砸墙，而是这3处收口细节",
        mainSellingPoint: "自有固定老师傅施工 + 透明清单零增项",
        confirmedFacts: ["套内面积 92㎡", "750×1500 柔光砖通铺", "ENF 级定制衣柜"],
        mustKeepItems: ["上海同城可预约免费量房"],
        imageMode: "standalone",
        quoteVersion: 1,
        hasPrice: true,
      })
      .returning();

    await db.insert(taskCopyDrafts).values({
      taskId: task1!.id,
      ownerUserId,
      title: task1Title,
      body: task1Body,
      hashtags: task1Tags,
      contentHash: task1Hash,
      quoteVerifiedVersion: 1,
      revision: 3,
    });

    await db.insert(taskQuoteItems).values([
      {
        taskId: task1!.id,
        ownerUserId,
        itemName: "全屋立邦乳胶漆通刷",
        unit: "元/平",
        amount: "68",
        scopeNote: "含两遍腻子找平",
        sortOrder: 0,
      },
      {
        taskId: task1!.id,
        ownerUserId,
        itemName: "实木复合人字拼地板",
        unit: "元/平",
        amount: "245",
        scopeNote: "含防潮垫与安装",
        sortOrder: 1,
      },
      {
        taskId: task1!.id,
        ownerUserId,
        itemName: "ENF级一门到顶定制柜",
        unit: "元/投影平",
        amount: "980",
        scopeNote: "含缓冲铰链五金",
        sortOrder: 2,
      },
    ]);

    await attachRealDemoSlide({
      taskId: task1!.id,
      filename: "living-cream.webp",
      slotType: "standalone",
      sortOrder: 0,
      isCover: true,
    });
    await attachRealDemoSlide({
      taskId: task1!.id,
      filename: "wardrobe-custom.webp",
      slotType: "standalone",
      sortOrder: 1,
      isCover: false,
    });
    await attachRealDemoSlide({
      taskId: task1!.id,
      filename: "balcony-sunlit.webp",
      slotType: "standalone",
      sortOrder: 2,
      isCover: false,
    });

    // 6. Task 2 (pending_review): 栖木空间改造 — Ready in /review with passing checks & 2 real MinIO photos!
    const task2Title = "原木风开放式餐厨实景｜2.4米岛台+高柜收纳太香了";
    const task2Body =
      "杭州滨江 118㎡ 刚完工的日式原木风餐厨空间，今天带大家看真实交付细节！\n\n原本封闭的 U 型厨房采光差、动线挤，我们敲掉非承重隔墙做成开放式岛台餐厨一体。橱柜选用温润白橡木实木贴皮，搭配耐刮奶油白石英石台面，水槽区做 86cm 高低台面，洗菜切菜完全不弯腰。\n\n高柜整墙内嵌蒸烤箱和零嵌冰箱，台面杂物一键清零，每天下厨心情都变好了。喜欢这种自然治愈木质感的邻居，留言「餐厨」发你全套尺寸图与分项清单！";
    const task2Tags = ["原木风装修", "开放式厨房", "岛台餐桌一体", "杭州装修"];
    const task2Hash = sha256Hex(`${task2Title}\n${task2Body}\n${task2Tags.join(",")}`);

    const [task2] = await db
      .insert(tasks)
      .values({
        ownerUserId,
        platform: "xhs",
        accountId: accQimu.id,
        referencePostId: createdRefPosts[1]?.id ?? null,
        workStatus: "pending_review",
        accountProfileSnapshot: {
          city: accQimu.city,
          tradeRole: accQimu.tradeRole,
          defaultTone: accQimu.defaultTone,
        },
        topicAngle: "原木风开放式餐厨实景拆解与岛台尺寸指南",
        imageMode: "standalone",
        quoteVersion: 1,
        hasPrice: true,
      })
      .returning();

    await db.insert(taskCopyDrafts).values({
      taskId: task2!.id,
      ownerUserId,
      title: task2Title,
      body: task2Body,
      hashtags: task2Tags,
      contentHash: task2Hash,
      quoteVerifiedVersion: 1,
      revision: 2,
    });

    const [task2Ver] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: task2!.id,
        ownerUserId,
        versionNo: 1,
        versionKind: "submitted_review",
        isCurrent: true,
        title: task2Title,
        body: task2Body,
        hashtags: task2Tags,
        contentHash: task2Hash,
        submittedAt: new Date(Date.now() - 25 * 60 * 1000),
      })
      .returning();

    await db.insert(taskQuoteItems).values([
      {
        taskId: task2!.id,
        ownerUserId,
        itemName: "白橡木实木贴皮橱柜",
        unit: "元/延米",
        amount: "2680",
        scopeNote: "含石英石台面与五金",
        sortOrder: 0,
      },
      {
        taskId: task2!.id,
        ownerUserId,
        itemName: "奶油石岩板中岛餐桌",
        unit: "元/套",
        amount: "6800",
        scopeNote: "2.4米一体定制含轨道插座",
        sortOrder: 1,
      },
    ]);

    await db.insert(checkRuns).values([
      {
        ownerUserId,
        taskId: task2!.id,
        copyVersionId: task2Ver!.id,
        contentHash: task2Hash,
        checkType: "builtin",
        status: "passed",
        charCount: task2Body.length,
        placeholderHits: [],
        riskHits: [],
        dupNumerator: 4,
        dupDenominator: task2Body.length,
        dupRatio: "0.018",
        dupMatches: [],
        sanitizedResult: { charLimit: 900 },
      },
      {
        ownerUserId,
        taskId: task2!.id,
        copyVersionId: task2Ver!.id,
        contentHash: task2Hash,
        checkType: "lingke_manual",
        status: "passed",
        sanitizedResult: { manualNote: "已通过零客敏感词复查（演示数据）" },
      },
    ]);

    await attachRealDemoSlide({
      taskId: task2!.id,
      filename: "kitchen-wood.webp",
      slotType: "standalone",
      sortOrder: 0,
      isCover: true,
    });
    await attachRealDemoSlide({
      taskId: task2!.id,
      filename: "wardrobe-custom.webp",
      slotType: "standalone",
      sortOrder: 1,
      isCover: false,
    });

    // 7. Task 3 (ready_to_publish): 极简厨卫实验室 — Active Release V1 ready in /m!
    const task3Title = "4.5平暗卫改造毕业照｜微水泥+悬空柜彻底告别潮湿";
    const task3Body =
      "老小区 4.5㎡ 无窗暗卫翻新，记住这 3 个落地细节，小卫生间也能住出精品酒店质感：\n\n1. 墙地通铺防滑微水泥哑光砖，同色环氧彩砂美缝不发黑；\n2. 悬空原木浴室柜配背光圆镜，底部留空 25cm 扫地机自由进出；\n3. 淋浴区做极窄超白玻璃隔断，48 小时闭水验收合格才贴砖，十几年都不担心渗水返潮。\n\n南京同城老房卫浴翻新欢迎留言户型，发你透明工期与报价表～";
    const task3Tags = ["卫生间改造", "干湿分离", "暗卫装修", "微水泥卫浴"];
    const task3Hash = sha256Hex(`${task3Title}\n${task3Body}\n${task3Tags.join(",")}`);

    const [task3] = await db
      .insert(tasks)
      .values({
        ownerUserId,
        platform: "xhs",
        accountId: accChuwei.id,
        referencePostId: createdRefPosts[2]?.id ?? null,
        workStatus: "ready_to_publish",
        accountProfileSnapshot: {
          city: accChuwei.city,
          tradeRole: accChuwei.tradeRole,
          defaultTone: accChuwei.defaultTone,
        },
        topicAngle: "4.5平老房暗卫干湿分离翻新实拍",
        imageMode: "standalone",
        quoteVersion: 1,
        hasPrice: false,
      })
      .returning();

    await db.insert(taskCopyDrafts).values({
      taskId: task3!.id,
      ownerUserId,
      title: task3Title,
      body: task3Body,
      hashtags: task3Tags,
      contentHash: task3Hash,
      revision: 2,
    });

    const [task3Ver] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: task3!.id,
        ownerUserId,
        versionNo: 1,
        versionKind: "released",
        isCurrent: true,
        title: task3Title,
        body: task3Body,
        hashtags: task3Tags,
        contentHash: task3Hash,
        submittedAt: new Date(Date.now() - 40 * 60 * 1000),
      })
      .returning();

    const slide3a = await attachRealDemoSlide({
      taskId: task3!.id,
      filename: "bath-minimal.webp",
      slotType: "standalone",
      sortOrder: 0,
      isCover: true,
    });
    const slide3b = await attachRealDemoSlide({
      taskId: task3!.id,
      filename: "bedroom-vintage.webp",
      slotType: "standalone",
      sortOrder: 1,
      isCover: false,
    });

    const releaseId = randomUUID();
    await db.insert(taskReleases).values({
      id: releaseId,
      ownerUserId,
      platform: "xhs",
      accountId: accChuwei.id,
      taskId: task3!.id,
      releaseNo: 1,
      copyVersionId: task3Ver!.id,
      contentHash: task3Hash,
      titleSnapshot: task3Title,
      bodySnapshot: task3Body,
      hashtagsSnapshot: task3Tags,
      quoteSnapshot: { quoteVersion: 1, hasPrice: false, items: [] },
      quoteVersion: 1,
      hasPrice: false,
      releaseStatus: "active",
      wasEverClaimable: true,
      approvedDateBj: todayBj,
    });

    await db.insert(releaseAssets).values([
      {
        releaseId,
        ownerUserId,
        taskId: task3!.id,
        assetId: slide3a.asset.id,
        sortOrder: 0,
        isCover: true,
        auditSnapshot: { slotType: "standalone" },
      },
      {
        releaseId,
        ownerUserId,
        taskId: task3!.id,
        assetId: slide3b.asset.id,
        sortOrder: 1,
        isCover: false,
        auditSnapshot: { slotType: "standalone" },
      },
    ]);

    await db
      .update(tasks)
      .set({ activeReleaseId: releaseId })
      .where(eq(tasks.id, task3!.id));

    // 8. Daily Schedules for today
    await db.insert(dailySchedules).values([
      {
        ownerUserId,
        accountId: accLuming.id,
        platform: "xhs",
        scheduleDate: todayBj,
        taskId: task1!.id,
        sourceType: "new_today",
        status: "planned",
      },
      {
        ownerUserId,
        accountId: accQimu.id,
        platform: "xhs",
        scheduleDate: todayBj,
        taskId: task2!.id,
        sourceType: "new_today",
        status: "planned",
      },
      {
        ownerUserId,
        accountId: accChuwei.id,
        platform: "xhs",
        scheduleDate: todayBj,
        taskId: task3!.id,
        sourceType: "new_today",
        status: "planned",
      },
    ]);

    console.log(
      "OK: Seeded rich local interior-design demo studio data (6 accounts, 11 reference posts, 3 tasks with 7 real MinIO 3:4 images, 1 active mobile release, today schedules & verified backup).",
    );
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  console.error("Failed to seed demo studio data:", err);
  process.exit(1);
});
