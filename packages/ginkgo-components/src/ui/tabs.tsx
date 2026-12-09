"use client";

/**
 * 工作台分段 Tab 切换原语（领域中立）：托盘容器（bg-surface-sunken）+ 激活片
 * （bg-card shadow-xs）的分段形态，与宿主多维工作台的 Tab 视觉一致。
 *
 * 零运行时依赖（无 Radix/Portal），插件 IIFE 与宿主均可安全内联/消费；
 * 颜色全部走主题 token，亮暗跟随宿主系统。
 *
 * 键盘模型（WAI-ARIA tabs 惯例）：roving tabindex——Tab 键只进激活片，
 * 左右方向键在启用项间移动（移动即选中），焦点用 data-value 属性定位
 * （不查 aria-selected：React 批处理下选中态 DOM 尚未提交，查到的是旧值）。
 * 面板关联：消费方自行渲染面板并以 aria-labelledby 指向对应 tab 的 id
 * （本原语不持有面板，不预置空转关联 API）。
 */
import React from "react";

export interface WorkspaceTabItem<T extends string = string> {
  /** Tab 标识（受控值） */
  value: T;
  /** 标签文案 */
  label: React.ReactNode;
  /** 可选图标（调用方传 lucide 组件渲染结果） */
  icon?: React.ReactNode;
  /** 可选徽标计数（如产物数） */
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface WorkspaceTabsProps<T extends string = string> {
  tabs: WorkspaceTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 附加到托盘容器的类 */
  className?: string;
}

export function WorkspaceTabs<T extends string = string>({
  tabs,
  value,
  onChange,
  className,
}: WorkspaceTabsProps<T>) {
  // 左右方向键在启用的 Tab 间移动（aria 设计惯例）：移动即选中并聚焦
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const enabled = tabs.filter((t) => !t.disabled);
    const idx = enabled.findIndex((t) => t.value === value);
    if (idx === -1 || enabled.length < 2) return;
    const delta = e.key === "ArrowRight" ? 1 : -1;
    const next = enabled[(idx + delta + enabled.length) % enabled.length];
    e.preventDefault();
    onChange(next.value);
    // 焦点跟随到目标片：按 data-value 定位（React 批处理下此刻 DOM 的
    // aria-selected 仍指向旧激活片，不可用作定位依据）
    const el = (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(
      `[role="tab"][data-value="${next.value}"]`
    );
    el?.focus();
  };
  return (
    <div
      role="tablist"
      onKeyDown={handleKeyDown}
      className={`flex items-center gap-1 bg-surface-sunken p-1 rounded-lg border border-border ${className ?? ""}`}
    >
      {tabs.map((tab) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-value={tab.value}
            // roving tabindex：仅激活片可 Tab 聚焦，方向键负责同级移动
            tabIndex={active ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => !tab.disabled && onChange(tab.value)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-40 cursor-pointer ${
              active
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-foreground-subtle hover:text-foreground"
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge != null && (
              <span className="text-[10px] bg-muted px-1 rounded-full text-foreground-subtle">{tab.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
