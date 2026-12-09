import Link from "next/link";
import { TopicBatchWorkbench } from "../../components/TopicBatchWorkbench";

export const dynamic = "force-dynamic";

export default function TopicBatchPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            Phase 2C · 同源批量任务工作台
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">同源批量写稿与并排对照</h1>
          <p className="mt-1 text-xs text-slate-600">
            一源多号隔离建任务、带唯一 TASK_TOKEN 批量豆包指令、乱序/缺篇安全回填与单篇退回重写。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            ← 返回今日工作台
          </Link>
          <Link
            href="/tasks"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            任务与草稿
          </Link>
          <Link
            href="/review"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            审核定稿
          </Link>
        </div>
      </header>

      <TopicBatchWorkbench />
    </main>
  );
}
