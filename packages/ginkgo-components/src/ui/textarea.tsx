"use client";

/**
 * Textarea 多行文本原语（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * 与 input 同一套语义 token 契约（边框/焦点环/错误态/禁用态），默认
 * 三行高、纵向可拉伸；需要自适应高度时在消费侧组合，不预置。
 */
import * as React from "react";
import { cn } from "cn";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex min-h-16 w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm text-foreground shadow-xs transition-colors outline-none placeholder:text-foreground-faint hover:border-border-strong focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger-fg aria-invalid:ring-3 aria-invalid:ring-danger-fg/20",
        className
      )}
      {...props}
    />
  );
}

export { Textarea };
