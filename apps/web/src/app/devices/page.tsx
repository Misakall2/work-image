import Link from "next/link";
import { DevicesWorkbench } from "../../components/DevicesWorkbench";

export const dynamic = "force-dynamic";

export default function DevicesPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            Phase 2A · Phone Groups &amp; Device Audit
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">手机分组、绑定码与设备审计</h1>
          <p className="mt-1 text-sm text-slate-600">
            电脑端维护手机分组与发帖账号归属、签发 10 分钟一次性绑定码（库内仅存哈希）、吊销遗失或停用手机，并全程留痕审计日志。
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
            账号资料卡
          </Link>
          <Link
            href="/m"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            手机待发页
          </Link>
        </div>
      </header>

      <DevicesWorkbench />
    </main>
  );
}
