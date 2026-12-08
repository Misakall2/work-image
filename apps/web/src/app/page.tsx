import { BEIJING_TIMEZONE, todayBeijingDate } from "@work-image/shared";
import Link from "next/link";
import { fetchApiHealth } from "../lib/health";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const apiBaseUrl = process.env.API_INTERNAL_URL ?? "http://localhost:4000";
  const probe = await fetchApiHealth(apiBaseUrl);
  const bjDate = todayBeijingDate();

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <header className="mb-8 flex items-start justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · Phase 1A Baseline
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-900">装修账号内容工作台</h1>
          <p className="mt-2 text-sm text-slate-600">
            已完成工程底座、共享契约、数据库迁移与会话认证；账号资料与内容任务页将在后续
            Issue（P1B ~ P1D）分批交付。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/accounts"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            账号资料卡
          </Link>
          <Link
            href="/devices"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            手机分组与设备
          </Link>
          <Link
            href="/schedules"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            今日排期
          </Link>
          <Link
            href="/reference-posts"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            参考作品库
          </Link>
          <Link
            href="/tasks"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            任务与草稿
          </Link>
          <Link
            href="/templates"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            模板与指令
          </Link>
          <Link
            href="/rules"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            风险词规则
          </Link>
          <Link
            href="/review"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            审核定稿
          </Link>
          <Link
            href="/m"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            手机取稿
          </Link>
          <Link
            href="/login"
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            电脑端登录
          </Link>
        </div>
      </header>

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium text-slate-900">基础服务健康状态</h2>
          <span className="text-xs text-slate-500">
            {BEIJING_TIMEZONE} · {bjDate}
          </span>
        </div>

        {probe.reachable ? (
          <div className="mt-4 space-y-3">
            <p className="text-sm">
              API 总体状态：
              <span className="ml-2 font-mono font-semibold">{probe.data.status}</span>
              <span className="ml-3 text-xs text-slate-500">
                requestId: {probe.data.requestId}
              </span>
            </p>
            <ul className="divide-y divide-slate-100 rounded border border-slate-100 text-sm">
              {Object.entries(probe.data.dependencies).map(([name, dep]) => (
                <li key={name} className="flex items-center justify-between px-4 py-2.5">
                  <span className="font-mono text-slate-700">{name}</span>
                  <span className="text-xs text-slate-600">
                    <strong className="font-mono">{dep.status}</strong> ({dep.latencyMs}ms)
                    {dep.detail ? ` · ${dep.detail}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="mt-4 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            暂未连接到 API 服务（{apiBaseUrl}/health）：{probe.detail}
          </div>
        )}
      </section>
    </main>
  );
}
