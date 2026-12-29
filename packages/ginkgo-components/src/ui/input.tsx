"use client";

/**
 * Input 文本输入原语（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * 原生 <input> 的语义 token 封装——颜色/焦点环/禁用/错误态全部走主题
 * token（亮暗跟随宿主），不引入任何硬编码色板。
 * - 错误态经 aria-invalid 驱动（border/ring 转 danger），与 form-field
 *   包装槽的 error 属性联动；
 * - 尺寸两档：default（h-8，对齐 button）/ sm（h-7，对齐 select 触发器）。
 */
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const inputVariants = cva(
  "flex w-full rounded-md border border-input bg-card px-2.5 text-sm text-foreground shadow-xs transition-colors outline-none placeholder:text-foreground-faint hover:border-border-strong focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger-fg aria-invalid:ring-3 aria-invalid:ring-danger-fg/20",
  {
    variants: {
      size: {
        default: "h-8",
        sm: "h-7 text-xs",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
);

function Input({
  className,
  size,
  type = "text",
  ...props
}: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size ?? "default"}
      className={cn(inputVariants({ size, className }))}
      {...props}
    />
  );
}

export { Input, inputVariants };
