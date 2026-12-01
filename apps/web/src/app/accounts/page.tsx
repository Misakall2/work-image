import Link from "next/link";
import { AccountsWorkbench } from "../../components/AccountsWorkbench";

export default function AccountsPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1B-01 账号资料卡
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">装修账号资料管理</h1>
          <p className="mt-1 text-xs text-slate-600">
            手工维护每个装修工人/工长账号的昵称、平台账号号（文本）、城市、工种、默认语气与报价项目预设；同昵称不同号独立保留。
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link href="/" className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50">
            首页状态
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
          <Link href="/login" className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50">
            登录与会话
          </Link>
        </div>
      </header>

      <AccountsWorkbench />
    </main>
  );
}
