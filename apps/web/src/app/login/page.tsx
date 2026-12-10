import Link from "next/link";
import { LoginForm } from "../../components/LoginForm";

export default function LoginPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-xs">
        <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
          work-image · 私人工作台登录
        </p>
        <h1 className="mt-2 text-xl font-semibold text-slate-900">装修账号内容工作台</h1>
        <p className="mt-1 text-xs text-slate-500">
          使用 Argon2id 校验与 HttpOnly 同站会话 Cookie；工作台账号独立于小红书发布账号。
        </p>

        <div className="mt-6">
          <LoginForm />
        </div>

        <div className="mt-6 border-t border-slate-100 pt-4 text-center">
          <Link href="/" className="text-xs text-slate-500 hover:text-slate-800">
            返回系统健康状态页
          </Link>
        </div>
      </div>
    </main>
  );
}
