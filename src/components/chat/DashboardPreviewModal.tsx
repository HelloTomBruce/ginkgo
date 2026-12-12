"use client";

import React, { useState } from "react";
import { X, RefreshCw, Edit3, Trash2, Check, Star, Download, Copy, Pin } from "lucide-react";
import { UiSpecRenderer } from "@ginkgolab/components";
import { Dialog, DialogContent, DialogTitle } from "@ginkgolab/components/ui/dialog";
import { Hint } from "@ginkgolab/components/ui/hint";
// 仅取类型（编译期擦除）
import type { DashboardRecord } from "@ginkgolab/app-analytics/server";
import type { RendererAction } from "@ginkgolab/app-sdk";
import { toast } from "@/lib/toast";
import { downloadDashboardSnapshot } from "@ginkgolab/app-analytics/isomorphic";
import { formatSessionTime } from "./SessionListItem";
import { useLocale } from "@/i18n";

/** 预览内刷新结果：成功附刷新后的完整记录与 stale 组件列表（由父层接线 get+refresh） */
export type PreviewRefreshResult =
  | { ok: true; record: DashboardRecord; stale: string[] }
  | { ok: false; error: string };

interface DashboardPreviewModalProps {
  /** 待预览的完整收藏记录；null 不渲染 */
  dashboard: DashboardRecord | null;
  onClose: () => void;
  /** 重新分析：把原始提问交回看板原会话（原会话已删除时父层报错终止；无来源记录回退当前会话），第二参为 origin.sessionId */
  onReanalyze: (prompt?: string, originSessionId?: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  /** 交互组件动作：注入 ChatInput（不自动发送、不迁移模式），由父层接线 */
  onAction: (action: RendererAction) => void;
  /** 活看板数据刷新（零 LLM 重放 queries）；父层负责回写最新记录到 dashboard prop */
  onRefresh: (id: string) => Promise<PreviewRefreshResult>;
  /** 钉选到协同画布 */
  onPinToCanvas?: (id: string, dsl: string, title?: string) => void;
  /** 当前应用声明的看板组件库（缺省由 UiSpecRenderer 回落 analyticsLibrary） */
  dashboardLibrary?: unknown;
}

/**
 * 收藏看板只读预览：全屏 Dialog 内以 UiSpecRenderer 渲染快照 DSL。
 * 头部支持行内重命名 / 重新分析 / 删除（二次确认）；Esc 与遮罩点击关闭由 Radix Dialog 提供。
 * 交互组件的动作经 onAction 注入输入框（不自动发送），与消息流看板行为区分。
 */
export function DashboardPreviewModal({
  dashboard,
  onClose,
  onReanalyze,
  onRename,
  onDelete,
  onAction,
  onRefresh,
  onPinToCanvas,
  dashboardLibrary,
}: DashboardPreviewModalProps) {
  const { t } = useLocale();
  // 行内重命名与删除确认的本地状态；换预览目标（id 变化）时在 render 期复位
  // （setState-during-render 官方模式，替代 effect 内同步 setState）
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lastId, setLastId] = useState(dashboard?.id);
  // 刷新进行中 / 部分组件过期（stale）徽标；换预览目标一并复位
  const [refreshing, setRefreshing] = useState(false);
  const [staleIds, setStaleIds] = useState<string[]>([]);

  if (dashboard && dashboard.id !== lastId) {
    setLastId(dashboard.id);
    setEditing(false);
    setConfirmDelete(false);
    setDraft(dashboard.title);
    setRefreshing(false);
    setStaleIds([]);
  }

  if (!dashboard) return null;

  // 活看板判定：带 queries 才能刷新（v0.1 旧快照只读）；derived 组件随主查询重算
  const canRefresh = (dashboard.queries?.length ?? 0) > 0;

  const handleRefresh = async () => {
    if (!canRefresh || refreshing) return;
    setRefreshing(true);
    try {
      const res = await onRefresh(dashboard.id);
      if (res.ok) {
        // stale 组件保留旧值 → 头部徽标提示；全部成功则清除
        setStaleIds(res.stale);
        toast(
          res.stale.length > 0
            ? t("dashboardPreview.toastRefreshedStale", { count: res.stale.length })
            : t("dashboardPreview.toastRefreshed"),
          res.stale.length > 0 ? "info" : "success"
        );
      } else {
        setStaleIds([]);
        toast(res.error, "error");
      }
    } catch {
      // onRefresh 接线链路异常兜底：不让「刷新中…」态静默吞掉错误
      setStaleIds([]);
      toast(t("dashboardPreview.toastRefreshFailed"), "error");
    } finally {
      setRefreshing(false);
    }
  };

  const startRename = () => {
    setDraft(dashboard.title);
    setEditing(true);
  };

  const saveRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== dashboard.title) onRename(dashboard.id, trimmed);
    setEditing(false);
  };

  // 导出快照：下载 <title>.ginkgo.json（记录完整 JSON）
  const handleExportSnapshot = async () => {
    try {
      await downloadDashboardSnapshot(dashboard);
      toast(t("dashboardPreview.toastExported"), "success");
    } catch {
      toast(t("dashboardPreview.toastExportFailed"), "error");
    }
  };

  // 复制 DSL：剪贴板（可粘贴到任意编辑器留存）
  const handleCopyDsl = async () => {
    try {
      await navigator.clipboard.writeText(dashboard.dsl);
      toast(t("dashboardPreview.toastCopied"), "success");
    } catch {
      toast(t("dashboardPreview.toastCopyFailed"), "error");
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-label={t("dashboardPreview.aria", { title: dashboard.title })}
        className="max-w-[calc(100%-2rem)] sm:max-w-6xl max-h-full h-full md:h-auto w-full p-0 gap-0 rounded-2xl bg-card border border-border shadow-2xl overflow-hidden flex flex-col"
      >
        <DialogTitle className="sr-only">
          {t("dashboardPreview.aria", { title: dashboard.title })}
        </DialogTitle>
        {/* 头部：标题（行内重命名）+ 元信息 + 操作 */}
        <div className="flex items-start justify-between gap-3 p-4 border-b border-border shrink-0">
          <div className="min-w-0 flex-1">
            {editing ? (
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveRename();
                    if (e.key === "Escape") setEditing(false);
                  }}
                  aria-label={t("dashboardPreview.titleAria")}
                  className="flex-1 min-w-0 px-2 py-1 text-sm bg-surface-sunken border border-brand-border-strong rounded-lg focus:outline-none focus:ring-1 focus:ring-ring"
                />
                <button
                  onClick={saveRename}
                  aria-label={t("sidebar.saveTitle")}
                  className="p-1.5 rounded-lg text-success-fg hover:bg-success-soft"
                >
                  <Check className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <Star className="w-4 h-4 text-warning-fg fill-current shrink-0" />
                <h2 className="font-semibold text-sm truncate">{dashboard.title}</h2>
                <Hint label={t("common.rename")}>
                  <button
                    onClick={startRename}
                    aria-label={t("dashboardPreview.renameAria")}
                    className="p-1 rounded text-foreground-faint hover:text-brand-fg hover:bg-brand-soft shrink-0"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </Hint>
              </div>
            )}
            <div className="mt-1 flex items-center gap-2 text-11 text-foreground-faint flex-wrap">
              <span>
                {t("sidebar.dashboards.favoritedAt", {
                  time: formatSessionTime(dashboard.updatedAt),
                })}
              </span>
              {dashboard.dataUpdatedAt !== undefined && (
                <span title={new Date(dashboard.dataUpdatedAt).toLocaleString()}>
                  {t("dashboardPreview.dataTime", {
                    time: formatSessionTime(dashboard.dataUpdatedAt),
                  })}
                </span>
              )}
              {staleIds.length > 0 && (
                <span
                  data-testid="stale-badge"
                  title={t("dashboardPreview.staleTitle", {
                    names: staleIds.join(t("datasource.file.listSep")),
                  })}
                  className="px-1.5 py-0.5 rounded bg-warning-soft-strong text-warning-fg-strong font-medium"
                >
                  {t("dashboardPreview.staleBadge", { count: staleIds.length })}
                </span>
              )}
              {dashboard.sourceNames && dashboard.sourceNames.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-muted">
                  {dashboard.sourceNames.join(" / ")}
                </span>
              )}
              {dashboard.prompt && (
                <span className="truncate max-w-md" title={dashboard.prompt}>
                  {t("dashboardPreview.prompt", { prompt: dashboard.prompt })}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Hint
              label={
                canRefresh
                  ? t("dashboardPreview.refreshHint")
                  : t("dashboardPreview.refreshHintStatic")
              }
            >
              <button
                onClick={handleRefresh}
                disabled={!canRefresh || refreshing}
                aria-label={t("dashboardPreview.refreshData")}
                data-testid="refresh-data"
                className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-success-border text-success-fg hover:bg-success-soft transition-colors disabled:opacity-40 disabled:pointer-events-none"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
                <span>
                  {refreshing
                    ? t("dashboardPreview.refreshing")
                    : t("dashboardPreview.refreshData")}
                </span>
              </button>
            </Hint>
            <Hint
              label={
                dashboard.prompt
                  ? t("dashboardPreview.reanalyzeHint")
                  : t("dashboardPreview.reanalyzeNoPrompt")
              }
            >
              <button
                onClick={() => onReanalyze(dashboard.prompt, dashboard.origin?.sessionId)}
                disabled={!dashboard.prompt}
                className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-brand-border text-brand-fg hover:bg-brand-soft transition-colors disabled:opacity-40 disabled:pointer-events-none"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t("sidebar.dashboards.reanalyze")}</span>
              </button>
            </Hint>
            {onPinToCanvas && (
              <Hint label={t("dashboardPreview.pinHint")}>
                <button
                  type="button"
                  onClick={() => {
                    onPinToCanvas(dashboard.id, dashboard.dsl, dashboard.title);
                    onClose();
                  }}
                  aria-label={t("dashboardPreview.pinAria")}
                  className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-brand-border text-brand-fg hover:bg-brand-soft transition-colors"
                >
                  <Pin className="w-3.5 h-3.5" />
                  <span>{t("dashboardPreview.pin")}</span>
                </button>
              </Hint>
            )}
            <Hint label={t("dashboardPreview.downloadHint")}>
              <button
                onClick={handleExportSnapshot}
                aria-label={t("sidebar.dashboards.export")}
                className="p-1.5 rounded-lg text-foreground-faint hover:text-brand-fg hover:bg-brand-soft transition-colors"
              >
                <Download className="w-4 h-4" />
              </button>
            </Hint>
            <Hint label={t("dashboardPreview.copyHint")}>
              <button
                onClick={handleCopyDsl}
                aria-label={t("dashboardPreview.copyAria")}
                className="p-1.5 rounded-lg text-foreground-faint hover:text-brand-fg hover:bg-brand-soft transition-colors"
              >
                <Copy className="w-4 h-4" />
              </button>
            </Hint>
            {confirmDelete ? (
              <button
                onClick={() => onDelete(dashboard.id)}
                className="text-xs px-2.5 py-1.5 rounded-lg bg-danger-solid hover:bg-danger-solid-hover text-danger-on-solid font-medium transition-colors"
              >
                {t("sidebar.confirmDelete")}
              </button>
            ) : (
              <Hint label={t("sidebar.dashboards.deleteFavorite")}>
                <button
                  onClick={() => setConfirmDelete(true)}
                  aria-label={t("sidebar.dashboards.deleteFavorite")}
                  className="p-1.5 rounded-lg text-foreground-faint hover:text-danger-fg hover:bg-danger-soft transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </Hint>
            )}
            <Hint label={t("dashboardPreview.closeHint")}>
              <button
                onClick={onClose}
                aria-label={t("dashboardPreview.closeAria")}
                className="p-1.5 rounded-lg text-foreground-faint hover:text-foreground-subtle hover:bg-muted transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </Hint>
          </div>
        </div>

        {/* 快照看板本体（只读渲染；动作注入输入框不自动发送） */}
        <div className="flex-1 overflow-y-auto p-5 bg-surface-sunken/60">
          <UiSpecRenderer
            content={dashboard.dsl}
            isStreaming={false}
            onAction={onAction}
            library={dashboardLibrary}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
