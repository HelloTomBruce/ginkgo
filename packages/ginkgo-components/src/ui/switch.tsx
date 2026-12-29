"use client";

/**
 * Switch 开关原语（领域中立，零 Radix 依赖，自绘——插件 IIFE 可用）：
 * 受控 button[role=switch] 实现：
 * - 键盘：Enter/空格切换（原生 button 行为），焦点环走 --ring token；
 * - 状态：checked 经 aria-checked 承载并向读屏器播报；disabled 降透明度；
 * - 颜色全走语义 token（checked = brand solid + on-solid 滑块），亮暗跟随宿主；
 * - 尺寸两档：default（h-5 w-9）/ sm（h-4 w-7）。
 */
import * as React from "react";
import { cn } from "cn";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: "default" | "sm";
  className?: string;
  ariaLabel?: string;
  /** 供 FormField / 外层 label 关联的 id */
  id?: string;
  /** FormField error 态注入的错误标记（透传到原生 button） */
  "aria-invalid"?: boolean | "true" | "false";
  /** FormField 注入的描述关联 */
  "aria-describedby"?: string;
  /** 原生 title 悬停提示（sighted 用户的禁用原因等说明） */
  title?: string;
  testId?: string;
}

const TRACK: Record<NonNullable<SwitchProps["size"]>, string> = {
  default: "h-5 w-9",
  sm: "h-4 w-7",
};

const THUMB: Record<NonNullable<SwitchProps["size"]>, string> = {
  default: "size-3.5 data-[checked=true]:translate-x-4",
  sm: "size-3 data-[checked=true]:translate-x-3",
};

export function Switch({
  checked,
  onChange,
  disabled,
  size = "default",
  className,
  ariaLabel,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedby,
  title,
  testId,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedby}
      title={title}
      data-slot="switch"
      data-size={size}
      data-checked={checked}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-brand-solid" : "bg-muted border-border-strong",
        TRACK[size],
        className
      )}
    >
      <span
        aria-hidden
        data-checked={checked}
        className={cn(
          "pointer-events-none block rounded-full shadow-xs transition-transform translate-x-0.5",
          checked ? "bg-brand-on-solid" : "bg-foreground-faint",
          THUMB[size]
        )}
      />
    </button>
  );
}
