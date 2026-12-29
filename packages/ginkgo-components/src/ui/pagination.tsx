"use client";

/**
 * Pagination 页码导航原语（领域中立，纯展示）：
 * role=navigation + aria-label；页码窗口自动收缩（当前页居中，最多
 * 5 个数字页 + 首尾 + 省略号）；当前页 aria-current="page" 且不可点。
 * 上一页/下一页文案由调用方注入（i18n 归消费侧），默认「上一页/下一页」。
 */
import * as React from "react";
import { cn } from "cn";

export interface PaginationProps {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  prevLabel?: string;
  nextLabel?: string;
  /** nav 的 aria-label */
  ariaLabel?: string;
  className?: string;
}

/** 数字页码窗口：最多 5 个，当前页尽量居中，首尾恒显 */
function pageWindow(page: number, pageCount: number): (number | "ellipsis-left" | "ellipsis-right")[] {
  if (pageCount <= 5) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const windowStart = Math.min(Math.max(page - 2, 2), pageCount - 3);
  const pages = [windowStart, windowStart + 1, windowStart + 2, windowStart + 3].filter(
    (p) => p >= 2 && p <= pageCount - 1
  );
  const out: (number | "ellipsis-left" | "ellipsis-right")[] = [1];
  if (pages[0] > 2) out.push("ellipsis-left");
  out.push(...pages);
  if (pages[pages.length - 1] < pageCount - 1) out.push("ellipsis-right");
  out.push(pageCount);
  return out;
}

const BTN =
  "inline-flex size-7 items-center justify-center rounded-md text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";

export function Pagination({
  page,
  pageCount,
  onChange,
  prevLabel = "上一页",
  nextLabel = "下一页",
  ariaLabel = "分页",
  className,
}: PaginationProps) {
  const clamped = Math.min(Math.max(1, page), Math.max(1, pageCount));
  if (pageCount <= 1) return null;

  return (
    <nav
      role="navigation"
      aria-label={ariaLabel}
      data-slot="pagination"
      className={cn("flex items-center gap-1", className)}
    >
      <button
        type="button"
        disabled={clamped <= 1}
        onClick={() => onChange(clamped - 1)}
        aria-label={prevLabel}
        className={cn(BTN, "px-2 w-auto text-foreground-subtle hover:bg-muted disabled:opacity-40")}
      >
        {prevLabel}
      </button>
      {pageWindow(clamped, pageCount).map((p) =>
        p === "ellipsis-left" || p === "ellipsis-right" ? (
          <span key={p} aria-hidden className="px-1 text-xs text-foreground-faint">
            …
          </span>
        ) : (
          <button
            key={p}
            type="button"
            aria-label={`第 ${p} 页`}
            aria-current={p === clamped ? "page" : undefined}
            disabled={p === clamped}
            onClick={() => onChange(p)}
            className={cn(
              BTN,
              p === clamped
                ? "bg-brand-soft font-medium text-brand-fg"
                : "text-foreground-subtle hover:bg-muted"
            )}
          >
            {p}
          </button>
        )
      )}
      <button
        type="button"
        disabled={clamped >= pageCount}
        onClick={() => onChange(clamped + 1)}
        aria-label={nextLabel}
        className={cn(BTN, "px-2 w-auto text-foreground-subtle hover:bg-muted disabled:opacity-40")}
      >
        {nextLabel}
      </button>
    </nav>
  );
}
