"use client";

/**
 * Progress 进度条原语（领域中立，纯展示，零 Radix 依赖）：
 * role=progressbar + aria-valuemin/max/now 语义齐备；轨道 bg-muted、
 * 填充 bg-brand-solid（brand = 结构色，进度/图表主序列的既定角色）。
 * 只做确定态——不确定态等出现真实消费者再建（不预置空转 API）。
 */
import * as React from "react";
import { cn } from "cn";

export interface ProgressProps {
  /** 当前进度 0-100（越界自动钳制） */
  value: number;
  /** 读屏器播报文案（必填） */
  label: string;
  className?: string;
}

export function Progress({ value, label, className }: ProgressProps) {
  const clamped = Math.min(100, Math.max(0, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      data-slot="progress"
      className={cn(
        "h-1 w-full overflow-hidden rounded-full bg-muted",
        className
      )}
    >
      <div
        className="h-full rounded-full bg-brand-solid transition-all duration-base"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}
