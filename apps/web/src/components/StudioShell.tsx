"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  todayBeijingDate,
} from "@work-image/shared";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import {
  BookSparkIcon,
  BrandLogoIcon,
  CalendarIcon,
  CheckSealIcon,
  CloseIcon,
  DevicesGroupIcon,
  HomeStudioIcon,
  LayersBatchIcon,
  MenuIcon,
  PenEditIcon,
  ShieldRulesIcon,
  SmartphoneIcon,
  SparklesTemplateIcon,
  UsersCardIcon,
} from "./StudioIcons";

interface NavItem {
  href: string;
  label: string;
  caption?: string;
  icon: (props: { className?: string }) => ReactNode;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "每日运营",
    items: [
      { href: "/", label: "今日工作台", icon: HomeStudioIcon },
      { href: "/schedules", label: "今日排期", icon: CalendarIcon },
    ],
  },
  {
    title: "选题与创作",
    items: [
      { href: "/reference-posts", label: "参考作品库", icon: BookSparkIcon },
      { href: "/tasks", label: "笔记创作台", icon: PenEditIcon },
      { href: "/batch", label: "同源批量", icon: LayersBatchIcon },
    ],
  },
  {
    title: "审核与发布",
    items: [
      { href: "/review", label: "审核定稿", icon: CheckSealIcon },
      { href: "/m", label: "手机取稿", icon: SmartphoneIcon },
    ],
  },
  {
    title: "资产与配置",
    items: [
      { href: "/accounts", label: "账号资料卡", icon: UsersCardIcon },
      { href: "/devices", label: "手机与分组", icon: DevicesGroupIcon },
      { href: "/templates", label: "模板与 Skill", icon: SparklesTemplateIcon },
      { href: "/rules", label: "风险词库", icon: ShieldRulesIcon },
    ],
  },
];

export interface StudioPageHeaderProps {
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
}

export function StudioPageHeader({
  eyebrow,
  title,
  description,
  actions,
}: StudioPageHeaderProps) {
  return (
    <header className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-[#e8e0d5] pb-5">
      <div className="min-w-0">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[#f2d3cb] bg-[#fdf2ef] px-2.5 py-0.5 text-[11px] font-medium text-[#c44530]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#e0533c]" />
          {eyebrow}
        </div>
        <h1 className="mt-2.5 text-2xl font-semibold tracking-tight text-[#231f1c] sm:text-[26px]">
          {title}
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-[#6b6158]">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
    </header>
  );
}

export function StudioShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [bjDate, setBjDate] = useState<string>("");

  const isAuthPage = pathname === "/login";
  const isMobileClaimPage = pathname === "/m";

  useEffect(() => {
    setBjDate(todayBeijingDate());
  }, []);

  useEffect(() => {
    if (isAuthPage) return;
    let active = true;
    async function loadMe() {
      try {
        const res = await fetch("/api/auth/me", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!active) return;
        if (res.ok) {
          const parsed = AuthSessionResponseSchema.safeParse(await res.json());
          if (parsed.success) {
            setSession(parsed.data);
          }
        } else {
          setSession(null);
        }
      } catch {
        // Ignore transient probe errors
      }
    }
    void loadMe();
    return () => {
      active = false;
    };
  }, [pathname, isAuthPage]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  // Full-bleed split showcase for login
  if (isAuthPage) {
    return <>{children}</>;
  }

  // Sleek lightweight studio chrome for mobile phone claiming (`/m`)
  if (isMobileClaimPage) {
    return (
      <div className="min-h-screen bg-[#f7f4ef]">
        <div className="sticky top-0 z-30 border-b border-[#e7dfd4] bg-[#faf7f2]/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3 sm:px-6">
            <Link href="/" className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#e0533c] text-white shadow-xs">
                <BrandLogoIcon className="h-4 w-4" />
              </span>
              <div>
                <p className="text-sm font-semibold text-[#231f1c]">匠图工坊 · 手机取稿</p>
                <p className="text-[11px] text-[#7d7267]">
                  {session ? `${session.user.username} · ${session.device.deviceName}` : "待发交付台"}
                </p>
              </div>
            </Link>
            <div className="flex items-center gap-2">
              <Link
                href="/"
                className="rounded-xl border border-[#ddd3c6] bg-white px-3 py-1.5 text-xs font-medium text-[#49413a] hover:bg-[#faf7f2]"
              >
                返回工作台
              </Link>
              <Link
                href="/review"
                className="hidden rounded-xl border border-[#ddd3c6] bg-white px-3 py-1.5 text-xs font-medium text-[#49413a] hover:bg-[#faf7f2] sm:inline-block"
              >
                审核定稿
              </Link>
            </div>
          </div>
        </div>
        <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    );
  }

  const sidebarContent = (
    <div className="flex h-full flex-col">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-5 pt-5 pb-3.5">
        <Link href="/" className="group flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#e8644c] to-[#d2462f] text-white shadow-sm transition-transform group-hover:scale-[1.03]">
            <BrandLogoIcon className="h-5 w-5" />
          </span>
          <div>
            <p className="text-[15px] font-semibold tracking-tight text-[#231f1c]">匠图工坊</p>
            <p className="text-[11px] text-[#7d7267]">装修内容创作工作台</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="关闭导航菜单"
          className="rounded-xl p-1.5 text-[#7d7267] hover:bg-[#e7dfd4]/60 lg:hidden"
        >
          <CloseIcon className="h-5 w-5" />
        </button>
      </div>

      {/* Grouped Navigation */}
      <nav className="flex-1 space-y-3.5 overflow-y-auto px-3.5 pb-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <p className="mb-1 px-3 text-[10.5px] font-medium tracking-wider text-[#92867a]">
              {group.title}
            </p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active =
                  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={`flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium transition-all ${
                        active
                          ? "bg-white text-[#c9432d] shadow-[0_2px_10px_-4px_rgba(45,34,24,0.16)] ring-1 ring-[#eadfd2]"
                          : "text-[#574d44] hover:bg-[#e9e1d6]/65 hover:text-[#231f1c]"
                      }`}
                    >
                      <span
                        className={`flex h-6 w-6 items-center justify-center rounded-lg transition-colors ${
                          active
                            ? "bg-[#fdf1ee] text-[#e0533c]"
                            : "text-[#85796e] group-hover:text-[#231f1c]"
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="truncate">{item.label}</span>
                      {active ? (
                        <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#e0533c]" />
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Bottom Operator & Status Card */}
      <div className="border-t border-[#e5dcd0] p-3">
        <div className="rounded-2xl border border-[#e6ddd0] bg-[#faf7f2] p-2.5">
          {session ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#e0533c] to-[#f08b6d] text-xs font-semibold text-white">
                {session.user.username.slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-[#231f1c]">
                  {session.user.username}
                </p>
                <p className="truncate text-[11px] text-[#7d7267]" title={bjDate ? `${session.device.deviceName} · ${bjDate}` : session.device.deviceName}>
                  {session.device.deviceName}
                </p>
              </div>
              <Link
                href="/login"
                className="shrink-0 rounded-lg border border-[#dfd5c8] bg-white px-2 py-1 text-[11px] font-medium text-[#574d44] hover:bg-[#f3eee7]"
              >
                切换
              </Link>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[#231f1c]">未登录工作台</p>
                <p className="text-[11px] text-[#7d7267]">登录后开始日常运营</p>
              </div>
              <Link
                href="/login"
                className="studio-btn-primary px-3 py-1.5 text-xs"
              >
                去登录
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#f7f4ef]">
      {/* Desktop Fixed Left Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[252px] border-r border-[#e5dcd0] bg-[#f1ece4]/95 backdrop-blur-sm lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#231f1c]/35 backdrop-blur-[2px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[264px] border-r border-[#e5dcd0] bg-[#f1ece4] shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      {/* Main Content Stage */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-[252px]">
        {/* Mobile Top Bar */}
        <div className="sticky top-0 z-20 flex items-center justify-between border-b border-[#e5dcd0] bg-[#faf7f2]/95 px-4 py-3 backdrop-blur-md lg:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="打开导航菜单"
            className="rounded-xl border border-[#ddd3c6] bg-white p-2 text-[#49413a]"
          >
            <MenuIcon className="h-4 w-4" />
          </button>
          <Link href="/" className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#e0533c] text-white">
              <BrandLogoIcon className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold text-[#231f1c]">匠图工坊</span>
          </Link>
          <Link
            href="/login"
            className="rounded-xl border border-[#ddd3c6] bg-white px-2.5 py-1.5 text-xs font-medium text-[#49413a]"
          >
            {session ? session.user.username : "登录"}
          </Link>
        </div>

        <main className="mx-auto w-full max-w-[1260px] flex-1 px-5 py-7 sm:px-8 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
