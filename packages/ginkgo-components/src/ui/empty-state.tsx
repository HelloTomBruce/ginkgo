"use client";

/**
 * EmptyState 空态原语（领域中立，纯展示）：
 * 图标 + 标题 + 描述 + 引导动作（children）的居中排印。
 * 用于列表/搜索无结果、首次使用引导等场景；图标经 children 传 lucide
 * 组件即可（继承前景弱色，不内置具体图标——守领域中立）。
 */
import * as React from "react";
import { cn } from "cn";

export interface EmptyStateProps {
  /** 顶部图形（lucide 图标组件等；缺省不渲染图标位） */
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** 引导动作区（按钮组等） */
  children?: React.ReactNode;
  className?: string;
}

function EmptyState({ icon, title, description, children, className }: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-xl px-6 py-10 text-center",
        className
      )}
    >
      {icon != null && (
        <div
          aria-hidden
          data-slot="empty-state-icon"
          className="mb-1 flex size-10 items-center justify-center rounded-full bg-muted text-foreground-faint [&_svg]:size-5"
        >
          {icon}
        </div>
      )}
      <div data-slot="empty-state-title" className="text-sm font-medium text-foreground-subtle">
        {title}
      </div>
      {description != null && (
        <div
          data-slot="empty-state-description"
          className="max-w-xs text-xs leading-relaxed text-foreground-faint"
        >
          {description}
        </div>
      )}
      {children != null && <div className="mt-2 flex items-center gap-2">{children}</div>}
    </div>
  );
}

export { EmptyState };
