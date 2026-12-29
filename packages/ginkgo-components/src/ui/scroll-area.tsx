"use client";

/**
 * ScrollArea 滚动容器原语（领域中立，纯展示）：
 * overflow-auto 容器 + 统一细滚动条样式（webkit + firefox 双通道），
 * 不用 JS 自定义滚动条（无消费者之前不引入复杂度）。唯一价值是让
 * 各处滚动条观感一致、颜色走 token（亮暗自适应）。
 */
import * as React from "react";
import { cn } from "cn";

function ScrollArea({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="scroll-area"
      className={cn(
        "overflow-auto [scrollbar-width:thin] [scrollbar-color:var(--border-strong)_transparent] [&::-webkit-scrollbar]:size-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-strong",
        className
      )}
      {...props}
    />
  );
}

export { ScrollArea };
