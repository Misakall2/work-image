import type { Metadata } from "next";
import type { ReactNode } from "react";
import { StudioShell } from "../components/StudioShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "匠图工坊 · 装修账号内容工作台",
  description: "面向装修多账号运营的内容巡查、选题创作、报价配图与多手机交付工作台",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-[#f7f4ef] text-[#231f1c] antialiased">
        <StudioShell>{children}</StudioShell>
      </body>
    </html>
  );
}
