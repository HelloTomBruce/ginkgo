"use client";

/**
 * Badge 状态标签原语（领域中立，纯展示，零 Radix 依赖）：
 * 五个语义档全部走 *-soft 底 + *-fg-strong 文字 + *-border 描边的
 * 同族 token（无实心底——不引入 on-solid 文字配对问题），亮暗自适应：
 * - default：中性（muted 族）
 * - success / warning / danger / info：状态色（info 仅限纯信息提示用途）
 * - outline：无底描边，承载任意文字色
 */
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-border bg-muted text-muted-foreground",
        /** 品牌选中态（当前激活项标记等——brand=结构色的正当角色） */
        brand: "border-brand-border bg-brand-soft text-brand-fg-strong",
        success: "border-success-border bg-success-soft text-success-fg-strong",
        warning: "border-warning-border bg-warning-soft text-warning-fg-strong",
        danger: "border-danger-border bg-danger-soft text-danger-fg-strong",
        info: "border-info-border bg-info-soft text-info-fg-strong",
        outline: "border-border-strong text-foreground-subtle",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

type BadgeVariants = VariantProps<typeof badgeVariants>;

export interface BadgeProps
  extends React.ComponentProps<"span">,
    BadgeVariants {}

function Badge({ className, variant = "default", ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant, className }))}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
