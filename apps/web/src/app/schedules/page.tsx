import Link from "next/link";
import { DailySchedulesWorkbench } from "../../components/DailySchedulesWorkbench";

export const dynamic = "force-dynamic";

export default function SchedulesPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            Phase 2A · Daily Posting Schedules &amp; Audit
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">今日发帖排期与替换审计</h1>
          <p className="mt-1 text-sm text-slate-600">
            按北京时间维护每号每日唯一排期：固定发帖名单自动带出、当天临时加号与暂停次日自动恢复、跨天沿用旧定稿、双端冲突显式确认替换并全程留痕审计。
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            返回首页
          </Link>
          <Link
            href="/accounts"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            账号与发帖名单
          </Link>
          <Link
            href="/tasks"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            任务与草稿
          </Link>
          <Link
            href="/m"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            手机待发页
          </Link>
        </div>
      </header>

      <DailySchedulesWorkbench />
    </main>
  );
}
