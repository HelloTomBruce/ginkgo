"use client";

import { Bot, Settings, TrendingUp, PanelLeft, PanelLeftOpen } from "lucide-react";
import { useLocale } from "@/i18n";

type ViewMode = "chat-only" | "split" | "canvas-only";

/**
 * 顶部标题栏（纯展示 + 视图模式切换）。
 *
 * 零业务逻辑：「工作台」按钮的画板提取等逻辑经 onSelectSplitView 回调
 * 归宿主组合层；本组件只负责渲染与视图模式分发。
 */
export function ChatHeaderBar({
  isSidebarCollapsed,
  onToggleSidebar,
  appIcon,
  title,
  isStreaming,
  hasWorkspace,
  viewMode,
  onChangeViewMode,
  onSelectSplitView,
  workspaceView,
  hasCanvasData,
  onOpenSettings,
}: {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** 应用声明的图标名（缺省渲染 TrendingUp） */
  appIcon?: string;
  title: string;
  isStreaming: boolean;
  hasWorkspace: boolean;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  /** 切换双栏协同（宿主在回调内完成最新看板提取） */
  onSelectSplitView: () => void;
  workspaceView: "canvas" | "files";
  /** 画布全屏按钮的可用性（canvas 语义下无画布数据时禁用） */
  hasCanvasData: boolean;
  onOpenSettings: () => void;
}) {
  const { t } = useLocale();
  return (
    <header className="h-14 border-b border-border bg-card px-6 flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3 text-sm font-medium min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="p-1.5 -ml-2 rounded-lg text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
          title={isSidebarCollapsed ? t("sidebar.expand") : t("sidebar.collapse")}
          aria-label={isSidebarCollapsed ? t("sidebar.expand") : t("sidebar.collapse")}
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeft className="w-4 h-4" />
          )}
        </button>
        {appIcon === "Bot" ? (
          <Bot className="w-4 h-4 text-brand-fg shrink-0" />
        ) : (
          <TrendingUp className="w-4 h-4 text-brand-fg shrink-0" />
        )}
        <span className="font-semibold truncate max-w-md">{title}</span>
        {isStreaming && (
          <span
            data-testid="header-streaming-badge"
            className="animate-sheen inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-11 font-medium bg-gold-soft-strong text-gold-fg-strong border border-gold-border shrink-0"
          >
            <span className="relative flex h-2 w-2" aria-hidden="true">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-gold-solid opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-gold-solid" />
            </span>
            <span>{t("common.streaming")}</span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        {/* 视图模式调节：仅当当前应用声明需要工作台插槽时暴露 */}
        {hasWorkspace && (
          <div className="hidden md:flex items-center bg-surface-sunken p-0.5 rounded-lg border border-border text-xs mr-1">
            <button
              type="button"
              onClick={() => onChangeViewMode("chat-only")}
              className={`px-2 py-1 rounded-md transition-colors ${
                viewMode === "chat-only"
                  ? "bg-card text-foreground font-medium shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              title={t("header.view.chatHint")}
            >
              {t("header.view.chat")}
            </button>
            <button
              type="button"
              onClick={onSelectSplitView}
              className={`px-2 py-1 rounded-md transition-colors ${
                viewMode === "split"
                  ? "bg-card text-foreground font-medium shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              title={t("header.view.splitHint")}
            >
              {t("header.view.split")}
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode("canvas-only")}
              disabled={workspaceView === "canvas" && !hasCanvasData}
              className={`px-2 py-1 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                viewMode === "canvas-only"
                  ? "bg-card text-foreground font-medium shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              title={workspaceView === "canvas" ? t("header.view.canvasHint") : t("header.view.fullHint")}
            >
              {workspaceView === "canvas" ? t("header.view.canvas") : t("header.view.full")}
            </button>
          </div>
        )}
        <button
          onClick={onOpenSettings}
          className="text-xs text-foreground-subtle hover:text-foreground flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted"
        >
          <Settings className="w-3.5 h-3.5" />
          <span>{t("settings.title")}</span>
        </button>
      </div>
    </header>
  );
}
