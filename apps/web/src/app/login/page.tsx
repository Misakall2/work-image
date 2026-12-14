import Link from "next/link";
import { LoginForm } from "../../components/LoginForm";
import { BrandLogoIcon } from "../../components/StudioIcons";

const STUDIO_PILLARS = [
  {
    step: "01",
    title: "每日巡查与爆款发现",
    desc: "覆盖多账号日常表现，自动标出「高于平时」与「旧帖回流」选题。",
  },
  {
    step: "02",
    title: "豆包协同与一键查重",
    desc: "同源多号批量出稿，实时核验字数、风险词与跨作品重复区间。",
  },
  {
    step: "03",
    title: "前后对比图与报价清单",
    desc: "空间图与透明报价清单绑定版本，改价自动提醒同步复查。",
  },
  {
    step: "04",
    title: "不可变定稿与多手机取稿",
    desc: "手机按分组领取最新原图与文案，修订即刻隔离旧版本。",
  },
];

export default function LoginPage() {
  return (
    <main className="grid min-h-screen bg-[#f7f4ef] lg:grid-cols-12">
      {/* Left Warm Editorial Brand Showcase */}
      <section className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-[#2a221d] via-[#342923] to-[#231c18] p-12 text-[#faf6f0] lg:col-span-7 lg:flex">
        <div
          className="pointer-events-none absolute -top-24 -right-24 h-96 w-96 rounded-full opacity-25 blur-3xl"
          style={{ background: "radial-gradient(circle, #e86b52 0%, transparent 70%)" }}
        />
        <div
          className="pointer-events-none absolute -bottom-24 -left-24 h-80 w-80 rounded-full opacity-20 blur-3xl"
          style={{ background: "radial-gradient(circle, #e5a96b 0%, transparent 70%)" }}
        />

        <div className="relative z-10 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#e0533c] text-white shadow-md">
            <BrandLogoIcon className="h-5 w-5" />
          </span>
          <div>
            <p className="text-base font-semibold tracking-tight text-white">匠图工坊</p>
            <p className="text-xs text-[#cbbeb1]">装修账号内容创作工作台</p>
          </div>
        </div>

        <div className="relative z-10 my-auto max-w-xl py-10">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-[#f7c8bc]">
            多账号矩阵 · 图文生产与交付闭环
          </span>
          <h1 className="mt-5 text-4xl leading-[1.2] font-semibold tracking-tight text-white">
            把琐碎的装修内容运营，
            <br />
            变成从容顺手的创作台。
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-[#cfc3b7]">
            从早间爆款巡查、豆包写稿、风险查重、报价图渲染到多部发布手机按序取图，每一篇笔记的版本与原图都井井有条。
          </p>

          <div className="mt-9 grid grid-cols-2 gap-3.5">
            {STUDIO_PILLARS.map((item) => (
              <div
                key={item.step}
                className="rounded-2xl border border-white/10 bg-white/[0.05] p-4 backdrop-blur-xs"
              >
                <span className="font-mono text-xs font-semibold text-[#f18872]">{item.step}</span>
                <p className="mt-1.5 text-sm font-medium text-white">{item.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-[#bfb2a5]">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>

        <p className="relative z-10 text-xs text-[#9c8e80]">
          私人工作台账号独立于小红书 / 抖音发布账号 · 数据私有隔离
        </p>
      </section>

      {/* Right Clean Login Card */}
      <section className="flex flex-col items-center justify-center px-6 py-12 lg:col-span-5">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#e0533c] text-white">
              <BrandLogoIcon className="h-5 w-5" />
            </span>
            <div>
              <p className="text-base font-semibold text-[#231f1c]">匠图工坊</p>
              <p className="text-xs text-[#7d7267]">装修账号内容创作工作台</p>
            </div>
          </div>

          <div className="studio-card p-8">
            <p className="text-xs font-medium text-[#c9432d]">欢迎回来</p>
            <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#231f1c]">
              登录创作工作台
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#7d7267]">
              输入工作台账号与密码，进入今日巡查候选与笔记生产流程。
            </p>

            <div className="mt-6">
              <LoginForm />
            </div>

            <div className="mt-6 border-t border-[#efe8de] pt-4 text-center">
              <Link
                href="/"
                className="text-xs font-medium text-[#7d7267] transition-colors hover:text-[#e0533c]"
              >
                先返回今日工作台首页 →
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
