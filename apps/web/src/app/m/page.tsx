import Link from "next/link";
import { MobileClaimWorkbench } from "../../components/MobileClaimWorkbench";

export default function MobileClaimPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            work-image · P1D-03 / P1D-04 手机取稿、发布包与发布确认
          </p>
          <h1 className="mt-1 text-xl font-semibold text-slate-900 sm:text-2xl">
            待发布取稿与发布确认台（手机 / 电脑同版）
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            所有复制、原图查看与发布包下载均受 ClaimGuard 实时守卫；电脑发起修订后旧版立即拦截。
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            首页
          </Link>
          <Link
            href="/review"
            className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            审核定稿
          </Link>
        </div>
      </header>

      <MobileClaimWorkbench />
    </main>
  );
}
