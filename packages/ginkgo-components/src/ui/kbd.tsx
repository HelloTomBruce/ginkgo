"use client";

/**
 * Kbd 键盘键位原语（领域中立，纯展示）：
 * 语义 <kbd> 元素 + 键帽样式（弱底细描边等宽），用于快捷键提示。
 */
import * as React from "react";
import { cn } from "cn";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted px-1 font-mono text-2xs font-medium text-foreground-subtle",
        className
      )}
      {...props}
    />
  );
}

export { Kbd };
