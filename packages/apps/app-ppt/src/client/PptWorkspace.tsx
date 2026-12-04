"use client";

/**
 * 演示工坊工作台：幻灯片产物的只读投影（薄壳：工具栏 + 视图切换 + 组合）。
 *
 * agent 姿态：写操作永远走「对话 → agent」（spec 页级编辑 + compile_deck 编译），
 * 本组件只读投影沙箱产物——deck_status 经应用动作网关聚合三件套状态，
 * 已编译 HTML 经宿主通用 /api/workspace 只读端点读取后以 iframe srcdoc 放映。
 *
 * 拆分边界（原 623 行单文件 → 四个模块）：
 * - usePptWorkspaceData：数据获取与选中态（不渲染）；
 * - DeckArtifactsPanel：产物清单 + 放映投影；
 * - StyleLibraryPanel：风格库网格 + 详情弹窗；
 * - 本文件：工具栏与视图切换。
 */
import React, { useState } from "react";
import {
  ExternalLink,
  Maximize2,
  Minimize2,
  MonitorPlay,
  Palette,
  RefreshCw,
  X,
} from "lucide-react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";
import { DeckArtifactsPanel } from "./DeckArtifactsPanel";
import { StyleLibraryPanel } from "./StyleLibraryPanel";
import { usePptWorkspaceData } from "./usePptWorkspaceData";

type WorkbenchView = "decks" | "styles";

export function PptWorkspace({
  onClose,
  sessionId,
  appId = "ppt",
  isExpanded,
  onToggleExpand,
  isStreaming,
  request,
}: AppWorkspaceProps) {
  const sid = typeof sessionId === "string" ? sessionId : "default";
  const [view, setView] = useState<WorkbenchView>("decks");

  const data = usePptWorkspaceData(
    String(appId),
    sid,
    isStreaming,
    view === "styles",
    request
  );
  const readyCount = data.decks.filter((d) => d.html && d.pptx).length;

  // 新窗口放映：内容已是自包含单文件 HTML，Blob URL 即开即用
  const handleOpenInNewTab = () => {
    if (!data.htmlContent) return;
    const blob = new Blob([data.htmlContent], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="flex flex-col h-full bg-card border-l border-border select-none min-w-0">
      {/* 顶部工具栏 */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/40 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {view === "decks" ? (
            <MonitorPlay className="w-4 h-4 text-brand-fg shrink-0" />
          ) : (
            <Palette className="w-4 h-4 text-brand-fg shrink-0" />
          )}
          <div
            className="flex items-center bg-surface-sunken rounded-md p-0.5 gap-0.5 shrink-0"
            role="tablist"
          >
            <button
              type="button"
              onClick={() => setView("decks")}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${view === "decks" ? "bg-card text-foreground shadow-xs" : "text-foreground-subtle hover:text-foreground"}`}
            >
              产物
            </button>
            <button
              type="button"
              onClick={() => setView("styles")}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${view === "styles" ? "bg-card text-foreground shadow-xs" : "text-foreground-subtle hover:text-foreground"}`}
            >
              风格库
            </button>
          </div>
          <span className="text-xs font-semibold text-foreground truncate">
            {view === "decks" ? "幻灯片产物" : "风格库"}
          </span>
          {data.decks.length > 0 && (
            <span className="text-[10px] bg-muted px-1.5 rounded-full text-foreground-subtle shrink-0">
              {readyCount}/{data.decks.length} 已编译
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleOpenInNewTab}
            disabled={!data.htmlContent}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors disabled:opacity-30"
            title="在新窗口放映网页版"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void data.refreshDecks()}
            disabled={data.decksLoading}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
            title="刷新产物列表"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${data.decksLoading ? "animate-spin" : ""}`} />
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
              title={isExpanded ? "还原工作台" : "全屏最大化"}
            >
              {isExpanded ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
            title="关闭工作台"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {view === "styles" ? (
          <StyleLibraryPanel styles={data.styles} />
        ) : (
          <DeckArtifactsPanel
            decks={data.decks}
            selectedDeckId={data.selectedDeckId}
            onSelectDeck={data.selectDeck}
            selectedDeck={data.selectedDeck}
            htmlContent={data.htmlContent}
            htmlLoading={data.htmlLoading}
            isLayoutsPreview={data.isLayoutsPreview}
            onDownloadPptx={() => void data.downloadPptx()}
            downloadingPptx={data.downloadingPptx}
            downloadError={data.downloadError}
          />
        )}
      </div>
    </div>
  );
}
