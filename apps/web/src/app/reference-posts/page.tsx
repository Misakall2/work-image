import Link from "next/link";
import { ReferencePostsWorkbench } from "../../components/ReferencePostsWorkbench";

export default function ReferencePostsPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1B-02 参考作品库
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            参考作品人工收录与不可变修订历史
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            支持为自有来源账号人工收录参考文、先建条后补录正文，每次补录或校对均生成带 SHA-256
            哈希的不可变修订版本，确保后续跨账号/跨平台引用与 5% 查重基准永久可追溯。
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
          <Link
            href="/login"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            登录与会话
          </Link>
        </div>
      </header>

      <ReferencePostsWorkbench />
    </main>
  );
}
