import Link from "next/link";
import { TemplatesWorkbench } from "../../components/TemplatesWorkbench";

export default function TemplatesPage() {
  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1B-04 模板版本与豆包交接
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">写作模板与不可变版本管理</h1>
          <p className="mt-1 text-xs text-slate-600">
            维护写作/生图/Skill 模板与账号适用范围；每次修改生成不可变新版本，历史任务永久保留当时的指令与模板版本引用。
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
            href="/rules"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            风险词规则
          </Link>
          <Link
            href="/login"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            登录与会话
          </Link>
        </div>
      </header>

      <TemplatesWorkbench />
    </main>
  );
}
