import Link from "next/link";
import { TasksWorkbench } from "../../components/TasksWorkbench";

export default function TasksPage() {
  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1B-03 任务与双层草稿
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            图文任务编辑、双端冲突保护与跨账号选题复用
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            创建任务时自动快照账号资料并锁定参考文修订版本；草稿高频保存启用乐观锁，并发冲突自动落库
            conflict_backup 绝不丢稿。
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
            href="/templates"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            模板与指令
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

      <TasksWorkbench />
    </main>
  );
}
