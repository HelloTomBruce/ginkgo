"use client";

/**
 * 工作台插槽视图（宿主渲染分发，领域中立）：
 * 应用自带插槽组件优先 → 第三方客户端组件加载中占位 → 宿主通用文件产物工作台兜底。
 * 仅做渲染分发，不感知任何具体应用的产物语义。
 */
import React from "react";
import { WorkspaceErrorBoundary } from "@/components/chat/WorkspaceErrorBoundary";
import { FilesWorkbenchPanel } from "@/components/chat/FilesWorkbenchPanel";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";
import { useLocale } from "@/i18n";

export interface WorkspaceSlotProps extends AppWorkspaceProps {
  /** 当前应用展示名（错误边界标题 / 加载占位文案） */
  appName: string;
  /** 解析后的工作台插槽组件（内置本地定义 / 第三方插件组件） */
  workspaceComponent?: React.ComponentType<AppWorkspaceProps> | undefined;
  /** 第三方客户端组件仍在加载（避免闪现通用文件视图） */
  pluginClientLoading?: boolean;
  /** 工作台标题（通用文件视图的标题，来自应用 client 契约） */
  workspaceTitle?: string;
  /** 错误边界重置回调 */
  onBoundaryReset: () => void;
}

export function WorkspaceSlot({
  appName,
  workspaceComponent,
  pluginClientLoading = false,
  workspaceTitle,
  onBoundaryReset,
  data,
  sessionId,
  appId,
  workspace,
  request,
  messages,
  isStreaming,
  onClose,
  onAction,
  onRefresh,
  onPrint,
  isExpanded,
  onToggleExpand,
}: WorkspaceSlotProps) {
  const { t, locale } = useLocale();
  const slotProps: AppWorkspaceProps = {
    data,
    sessionId,
    appId,
    // 界面语言（i18n 评审 D4）：随基座切换更新，插件非 hook 上下文选字典用
    locale,
    workspace,
    ...(request ? { request } : {}),
    messages,
    isStreaming,
    onClose,
    onAction,
    onRefresh,
    onPrint,
    isExpanded,
    onToggleExpand,
  };

  if (workspaceComponent) {
    const Component = workspaceComponent;
    return (
      <WorkspaceErrorBoundary
        fallbackTitle={t("workbench.boundaryTitle", { name: appName })}
        onReset={onBoundaryReset}
      >
        <Component {...slotProps} />
      </WorkspaceErrorBoundary>
    );
  }

  if (pluginClientLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-foreground-subtle">
        <span className="w-4 h-4 rounded-full border-2 border-border border-t-brand-fg animate-spin" />
        {t("workbench.pluginLoading", { name: appName })}
      </div>
    );
  }

  return (
    <FilesWorkbenchPanel {...slotProps} workspaceTitle={workspaceTitle} />
  );
}
