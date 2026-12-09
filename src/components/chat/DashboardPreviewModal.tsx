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
            ? `已刷新，${res.stale.length} 个组件查询失败保留旧数据`
            : "数据已刷新",
          res.stale.length > 0 ? "info" : "success"
        );
      } else {
        setStaleIds([]);
        toast(res.error, "error");
      }
    } catch {
      // onRefresh 接线链路异常兜底：不让「刷新中…」态静默吞掉错误
      setStaleIds([]);
      toast("刷新失败，请稍后重试", "error");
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
      toast("已导出快照", "success");
    } catch {
      toast("导出失败", "error");
    }
  };

  // 复制 DSL：剪贴板（可粘贴到任意编辑器留存）
  const handleCopyDsl = async () => {
    try {
      await navigator.clipboard.writeText(dashboard.dsl);
      toast("已复制 DSL", "success");
    } catch {
      toast("复制失败", "error");
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-label={`看板预览：${dashboard.title}`}
        className="max-w-[calc(100%-2rem)] sm:max-w-6xl max-h-full h-full md:h-auto w-full p-0 gap-0 rounded-2xl bg-card border border-border shadow-2xl overflow-hidden flex flex-col"
      >
        <DialogTitle className="sr-only">看板预览：{dashboard.title}</DialogTitle>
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
                  aria-label="看板标题"
                  className="flex-1 min-w-0 px-2 py-1 text-sm bg-surface-sunken border border-brand-border-strong rounded-lg focus:outline-none focus:ring-1 focus:ring-ring"
                />
                <button
                  onClick={saveRename}
                  aria-label="保存标题"
                  className="p-1.5 rounded-lg text-success-fg hover:bg-success-soft"
                >
                  <Check className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <Star className="w-4 h-4 text-warning-fg fill-current shrink-0" />
                <h2 className="font-semibold text-sm truncate">{dashboard.title}</h2>
                <Hint label="重命名">
                  <button
                    onClick={startRename}
                    aria-label="重命名看板"
                    className="p-1 rounded text-foreground-faint hover:text-brand-fg hover:bg-brand-soft shrink-0"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </Hint>
              </div>
            )}
            <div className="mt-1 flex items-center gap-2 text-11 text-foreground-faint flex-wrap">
              <span>收藏于 {formatSessionTime(dashboard.updatedAt)}</span>
              {dashboard.dataUpdatedAt !== undefined && (
                <span title={new Date(dashboard.dataUpdatedAt).toLocaleString()}>
                  数据时间 {formatSessionTime(dashboard.dataUpdatedAt)}
                </span>
              )}
              {staleIds.length > 0 && (
                <span
                  data-testid="stale-badge"
                  title={`查询失败保留旧数据的组件：${staleIds.join("、")}`}
                  className="px-1.5 py-0.5 rounded bg-warning-soft-strong text-warning-fg-strong font-medium"
                >
                  ⚠ {staleIds.length} 个组件数据过期
                </span>
              )}
              {dashboard.sourceNames && dashboard.sourceNames.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-muted">
                  {dashboard.sourceNames.join(" / ")}
                </span>
              )}
              {dashboard.prompt && (
                <span className="truncate max-w-md" title={dashboard.prompt}>
                  原提问：{dashboard.prompt}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Hint
              label={
                canRefresh
                  ? "重放取数查询刷新组件数据（零 LLM 调用）"
                  : "旧版静态快照（无取数查询）不支持刷新，可重新分析取最新数据"
              }
            >
              <button
                onClick={handleRefresh}
                disabled={!canRefresh || refreshing}
                aria-label="刷新数据"
                data-testid="refresh-data"
                className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-success-border text-success-fg hover:bg-success-soft transition-colors disabled:opacity-40 disabled:pointer-events-none"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
                <span>{refreshing ? "刷新中…" : "刷新数据"}</span>
              </button>
            </Hint>
            <Hint
              label={
                dashboard.prompt
                  ? "用原始提问重新分析取最新数据（原会话仍在则回到原会话）"
                  : "该收藏未记录原始提问"
              }
            >
              <button
                onClick={() => onReanalyze(dashboard.prompt, dashboard.origin?.sessionId)}
                disabled={!dashboard.prompt}
                className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-brand-border text-brand-fg hover:bg-brand-soft transition-colors disabled:opacity-40 disabled:pointer-events-none"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重新分析</span>
              </button>
            </Hint>
            {onPinToCanvas && (
              <Hint label="钉选至右侧协同分析画布">
                <button
                  type="button"
                  onClick={() => {
                    onPinToCanvas(dashboard.id, dashboard.dsl, dashboard.title);
                    onClose();
                  }}
                  aria-label="钉选至画布"
                  className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-brand-border text-brand-fg hover:bg-brand-soft transition-colors"
                >
                  <Pin className="w-3.5 h-3.5" />
                  <span>钉选到画布</span>
                </button>
              </Hint>
            )}
            <Hint label="下载看板快照文件（可导入分享）">
              <button
                onClick={handleExportSnapshot}
                aria-label="导出快照"
                className="p-1.5 rounded-lg text-foreground-faint hover:text-brand-fg hover:bg-brand-soft transition-colors"
              >
                <Download className="w-4 h-4" />
              </button>
            </Hint>
            <Hint label="复制看板 DSL 到剪贴板">
              <button
                onClick={handleCopyDsl}
                aria-label="复制 DSL"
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
                确认删除
              </button>
            ) : (
              <Hint label="删除收藏">
                <button
                  onClick={() => setConfirmDelete(true)}
                  aria-label="删除收藏"
                  className="p-1.5 rounded-lg text-foreground-faint hover:text-danger-fg hover:bg-danger-soft transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </Hint>
            )}
            <Hint label="关闭（Esc）">
              <button
                onClick={onClose}
                aria-label="关闭预览"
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
