import Link from "next/link";
import { ReviewWorkbench } from "../../components/ReviewWorkbench";

export default function ReviewPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1D-01 审核与不可变 Release
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">对照审核与定稿发布版</h1>
          <p className="mt-1 text-xs text-slate-600">
            校验文案检查、零客查词、报价一致与按序选图；只有有效版本可冻结为不可变 Release，发起修订立即挂起旧定稿。
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            首页状态
          </Link>
          <Link
            href="/tasks"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            任务与草稿
          </Link>
          <Link
            href="/rules"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            风险词规则
          </Link>
          <Link
            href="/templates"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            模板与指令
          </Link>
          <Link
            href="/m"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            待发取稿 (/m)
          </Link>
        </div>
      </header>

      <ReviewWorkbench />
    </main>
  );
}
