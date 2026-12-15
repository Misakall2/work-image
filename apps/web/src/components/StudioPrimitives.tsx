"use client";

import { type ReactNode, useEffect } from "react";
import { CloseIcon } from "./StudioIcons";

export interface StudioDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: "md" | "lg" | "xl";
  children: ReactNode;
  footer?: ReactNode;
}

const DRAWER_WIDTH: Record<NonNullable<StudioDrawerProps["size"]>, string> = {
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-3xl",
};

export function StudioDrawer({
  open,
  onClose,
  title,
  subtitle,
  size = "lg",
  children,
  footer,
}: StudioDrawerProps) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-[#231f1c]/40 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative z-10 flex h-full w-full ${DRAWER_WIDTH[size]} flex-col border-l border-[#e6ddd0] bg-[#faf7f2] shadow-[0_24px_80px_-16px_rgba(24,18,14,0.45)]`}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e8e0d5] bg-white px-6 py-5">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-[#231f1c]">{title}</h2>
            {subtitle ? (
              <p className="mt-1 text-xs leading-relaxed text-[#756a5f]">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#e6ddd0] bg-[#faf7f2] text-[#6b6158] transition hover:bg-[#f0e9df] hover:text-[#231f1c]"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer ? (
          <footer className="shrink-0 border-t border-[#e8e0d5] bg-white px-6 py-4">{footer}</footer>
        ) : null}
      </aside>
    </div>
  );
}

export interface StudioSegmentTabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

export function StudioSegmentTabs<T extends string>({
  items,
  active,
  onChange,
  className = "",
}: {
  items: StudioSegmentTabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex flex-wrap items-center gap-1 rounded-2xl border border-[#e6ddd0] bg-[#f1ece4] p-1 ${className}`}
    >
      {items.map((item) => {
        const isActive = item.id === active;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium transition-all ${
              isActive
                ? "bg-white text-[#231f1c] shadow-[0_2px_8px_-3px_rgba(35,31,28,0.18)]"
                : "text-[#6b6158] hover:text-[#231f1c]"
            }`}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" ? (
              <span
                className={`rounded-full px-1.5 py-0.2 font-mono text-[10.5px] ${
                  isActive ? "bg-[#fdf1ee] text-[#c9432d]" : "bg-[#e5ddd2] text-[#6b6158]"
                }`}
              >
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export type StudioTone = "coral" | "amber" | "emerald" | "stone" | "rose" | "ink";

const TONE_CLASS: Record<StudioTone, string> = {
  coral: "bg-[#fdf1ee] text-[#c44530] ring-1 ring-[#f3cfc6]",
  amber: "bg-[#fef6e7] text-[#9b5b10] ring-1 ring-[#f1dab0]",
  emerald: "bg-[#edf7f1] text-[#1c6642] ring-1 ring-[#c5e5d2]",
  stone: "bg-[#f3eee7] text-[#5c5249] ring-1 ring-[#e2d9cd]",
  rose: "bg-[#fef1f2] text-[#be123c] ring-1 ring-[#f7cbd2]",
  ink: "bg-[#231f1c] text-white",
};

export function StudioPill({
  tone = "stone",
  children,
  className = "",
}: {
  tone?: StudioTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${TONE_CLASS[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StudioLightbox({
  src,
  alt,
  caption,
  onClose,
}: {
  src: string | null;
  alt?: string;
  caption?: string;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!src) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#181412]/80 p-6 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative max-h-[90vh] max-w-3xl overflow-hidden rounded-3xl bg-[#231f1c] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭大图预览"
          className="absolute top-3.5 right-3.5 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-xs transition hover:bg-black/75"
        >
          <CloseIcon className="h-4 w-4" />
        </button>
        <img src={src} alt={alt ?? "预览原图"} className="max-h-[82vh] w-auto object-contain" />
        {caption ? (
          <div className="border-t border-white/10 bg-[#231f1c] px-5 py-3 text-xs text-[#e5ddd2]">
            {caption}
          </div>
        ) : null}
      </div>
    </div>
  );
}
