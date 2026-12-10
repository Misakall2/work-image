import Link from "next/link";
import { RiskWordRulesWorkbench } from "../../components/RiskWordRulesWorkbench";

export default function RulesPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1C-01 个人风险词规则
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">个人风险词表与版本管理</h1>
          <p className="mt-1 text-xs text-slate-600">
            维护「必须修改」与「提醒看上下文」词条，每次发布生成不可变规则版本供文案检查追溯。
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link
            href="/"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            首页状态
          </Link>
          <Link
            href="/accounts"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            账号资料卡
          </Link>
          <Link
            href="/reference-posts"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            参考作品库
          </Link>
          <Link
            href="/tasks"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            任务与草稿
          </Link>
          <Link
            href="/templates"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            模板与指令
          </Link>
        </div>
      </header>

      <RiskWordRulesWorkbench />
    </main>
  );
}
