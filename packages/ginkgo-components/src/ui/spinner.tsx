"use client";

/**
 * Spinner 加载指示原语（领域中立，纯展示，零 Radix 依赖）：
 * role=status + aria-label 向读屏器播报「进行中」；颜色继承
 * currentColor（消费侧用语义文字色指定，如 text-brand-fg），
 * 不内置任何硬编码色板。
 */
import * as React from "react";
import { cn } from "cn";

export interface SpinnerProps {
  /** 读屏器播报文案（必填——纯图形元素不能无名） */
  label: string;
  size?: "default" | "sm";
  className?: string;
}

const SIZE: Record<NonNullable<SpinnerProps["size"]>, string> = {
  default: "size-4",
  sm: "size-3.5",
};

export function Spinner({ label, size = "default", className }: SpinnerProps) {
  return (
    <span
      role="status"
      aria-label={label}
      data-slot="spinner"
      data-size={size}
      className={cn("inline-flex shrink-0 animate-spin", SIZE[size], className)}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden className="size-full">
        <circle
          cx="12"
          cy="12"
          r="10"
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeWidth="3"
        />
        <path
          d="M12 2a10 10 0 0 1 10 10"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
