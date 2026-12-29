"use client";

/**
 * Separator 分隔线原语（领域中立，纯展示）：
 * 水平/垂直两向（div[role=separator]），装饰性（默认不进可访问树——
 * 有语义分隔需求时传 aria-orientation 并移除 aria-hidden）。
 */
import * as React from "react";
import { cn } from "cn";

export interface SeparatorProps extends React.ComponentProps<"div"> {
  orientation?: "horizontal" | "vertical";
}

function Separator({
  className,
  orientation = "horizontal",
  ...props
}: SeparatorProps) {
  return (
    <div
      role="separator"
      aria-hidden={props["aria-hidden"] ?? true}
      data-slot="separator"
      data-orientation={orientation}
      className={cn(
        "shrink-0 bg-border",
        orientation === "horizontal" ? "h-px w-full" : "w-px self-stretch",
        className
      )}
      {...props}
    />
  );
}

export { Separator };
