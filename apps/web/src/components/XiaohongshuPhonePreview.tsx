"use client";

import { useEffect, useState } from "react";

export interface PreviewSlide {
  id: string;
  src: string;
  label?: string;
  isCover?: boolean;
}

export interface XiaohongshuPhonePreviewProps {
  accountNickname?: string;
  accountCode?: string;
  cityLabel?: string;
  platform?: "xiaohongshu" | "douyin";
  title: string;
  body: string;
  hashtags: string[];
  slides: PreviewSlide[];
  quoteSummary?: string[];
  dateLabel?: string;
}

export function XiaohongshuPhonePreview({
  accountNickname = "匠图样板间",
  accountCode,
  cityLabel = "上海",
  platform = "xiaohongshu",
  title,
  body,
  hashtags,
  slides,
  quoteSummary = [],
  dateLabel = "刚刚",
}: XiaohongshuPhonePreviewProps) {
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (activeIndex >= slides.length) {
      setActiveIndex(0);
    }
  }, [slides.length, activeIndex]);

  const currentSlide = slides[activeIndex] ?? null;
  const initials = (accountNickname || "匠").slice(0, 2);

  return (
    <div className="mx-auto w-full max-w-[344px]">
      <div className="relative overflow-hidden rounded-[38px] border-[7px] border-[#26211d] bg-white shadow-[0_28px_70px_-24px_rgba(35,31,28,0.42)]">
        {/* Phone Top Status Bar */}
        <div className="flex items-center justify-between bg-white px-6 pt-2.5 pb-1.5 text-[11px] font-semibold text-[#231f1c]">
          <span>9:41</span>
          <div className="h-4 w-20 rounded-full bg-[#1e1a17]" />
          <div className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-[#231f1c]" />
            <span className="inline-block h-2.5 w-4 rounded-xs border border-[#231f1c] p-[1px]">
              <span className="block h-full w-3/4 bg-[#231f1c]" />
            </span>
          </div>
        </div>

        {/* Xiaohongshu Author Navigation Header */}
        <div className="flex items-center justify-between border-b border-[#f3eee8] bg-white px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-sm text-[#6b6158]">‹</span>
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#e8644c] to-[#c9432d] text-[10px] font-semibold text-white">
              {initials}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[#231f1c]">{accountNickname}</p>
              {accountCode ? (
                <p className="truncate font-mono text-[9.5px] text-[#9a8e82]">{accountCode}</p>
              ) : null}
            </div>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-[10.5px] font-semibold ${
              platform === "xiaohongshu"
                ? "border border-[#ff4d4f]/40 text-[#e04238]"
                : "bg-[#231f1c] text-white"
            }`}
          >
            {platform === "xiaohongshu" ? "关注" : "+ 关注"}
          </span>
        </div>

        {/* 3:4 Image Carousel Stage */}
        <div className="relative aspect-[3/4] w-full overflow-hidden bg-[#f4efe8]">
          {currentSlide ? (
            <>
              <img
                src={currentSlide.src}
                alt={currentSlide.label ?? `配图 ${activeIndex + 1}`}
                className="h-full w-full object-cover transition-opacity duration-200"
              />
              {slides.length > 1 ? (
                <>
                  <button
                    type="button"
                    aria-label="上一张"
                    onClick={() =>
                      setActiveIndex((prev) => (prev - 1 + slides.length) % slides.length)
                    }
                    className="absolute top-1/2 left-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/35 text-sm text-white backdrop-blur-xs transition hover:bg-black/55"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    aria-label="下一张"
                    onClick={() => setActiveIndex((prev) => (prev + 1) % slides.length)}
                    className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/35 text-sm text-white backdrop-blur-xs transition hover:bg-black/55"
                  >
                    ›
                  </button>
                  <span className="absolute top-3 right-3 rounded-full bg-black/45 px-2.5 py-0.5 font-mono text-[10px] font-medium text-white backdrop-blur-xs">
                    {activeIndex + 1}/{slides.length}
                  </span>
                </>
              ) : null}
              {currentSlide.isCover || activeIndex === 0 ? (
                <span className="absolute top-3 left-3 rounded-full bg-[#e0533c]/90 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                  封面图
                </span>
              ) : null}
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#c7b9a9] shadow-xs">
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <circle cx="8.5" cy="9.5" r="1.5" />
                  <path d="m21 16-5-5-6 6-2.5-2.5L3 19" />
                </svg>
              </div>
              <p className="mt-3 text-xs font-medium text-[#6b6158]">暂未添加配图</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#9b8f83]">
                在左侧「配图与报价卡片」上传或生图后，这里将实时呈现 3:4 笔记封面轮播
              </p>
            </div>
          )}
        </div>

        {/* Dots Indicator */}
        {slides.length > 1 ? (
          <div className="flex items-center justify-center gap-1.5 bg-white pt-2.5">
            {slides.map((slide, idx) => (
              <button
                key={slide.id}
                type="button"
                aria-label={`切换到第 ${idx + 1} 张`}
                onClick={() => setActiveIndex(idx)}
                className={`h-1.5 rounded-full transition-all ${
                  idx === activeIndex ? "w-4 bg-[#e0533c]" : "w-1.5 bg-[#dfd6ca]"
                }`}
              />
            ))}
          </div>
        ) : null}

        {/* Scrollable Editorial Body Preview */}
        <div className="max-h-[240px] space-y-2 overflow-y-auto bg-white px-4 pt-3 pb-4">
          <h3 className="text-[14.5px] leading-snug font-semibold text-[#1f1b18]">
            {title.trim() || "这里会实时显示你的小红书笔记标题"}
          </h3>

          <p className="whitespace-pre-wrap text-[12.5px] leading-[1.65] text-[#3d3630]">
            {body.trim() ||
              "在左侧输入正文文案，或者应用豆包生成的成稿，右侧手机屏将同步呈现真实排版效果与话题标签。"}
          </p>

          {quoteSummary.length > 0 ? (
            <div className="rounded-xl border border-[#f0dfd4] bg-[#fdf7f3] px-3 py-2">
              <p className="text-[10px] font-semibold tracking-wide text-[#c44530]">
                已附结构化报价卡
              </p>
              <ul className="mt-1 space-y-0.5 text-[11px] text-[#574d44]">
                {quoteSummary.slice(0, 3).map((line, idx) => (
                  <li key={`${line}-${idx}`} className="truncate">
                    · {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {hashtags.length > 0 ? (
            <div className="flex flex-wrap gap-x-1.5 gap-y-1 pt-0.5">
              {hashtags.map((tag) => {
                const clean = tag.replace(/^#+/, "");
                if (!clean) return null;
                return (
                  <span key={tag} className="text-[12px] font-medium text-[#2f5b96]">
                    #{clean}
                  </span>
                );
              })}
            </div>
          ) : null}

          <p className="pt-1 text-[10.5px] text-[#a5998d]">
            {dateLabel} · {cityLabel}
          </p>
        </div>

        {/* Bottom Engagement Bar */}
        <div className="flex items-center justify-between gap-2 border-t border-[#f0e9e1] bg-white px-3.5 py-2.5">
          <div className="flex-1 rounded-full bg-[#f5f1ec] px-3 py-1.5 text-[11px] text-[#9b8f83]">
            说点什么...
          </div>
          <div className="flex items-center gap-3 text-[11px] text-[#574d44]">
            <span className="inline-flex items-center gap-0.5">
              <span className="text-[#e0533c]">♥</span> 328
            </span>
            <span className="inline-flex items-center gap-0.5">
              <span className="text-[#d99326]">★</span> 196
            </span>
            <span className="inline-flex items-center gap-0.5">💬 42</span>
          </div>
        </div>
      </div>

      <p className="mt-2.5 text-center text-[11px] text-[#8d8176]">
        实时模拟 {platform === "xiaohongshu" ? "小红书" : "抖音图文"} 3:4 笔记展示效果
      </p>
    </div>
  );
}
