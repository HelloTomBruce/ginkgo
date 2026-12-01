"use client";

/**
 * 演示工坊工作台：幻灯片产物的只读投影。
 *
 * agent 姿态：写操作永远走「对话 → agent」（spec 页级编辑 + compile_deck 编译），
 * 本组件只读投影沙箱产物——deck_status 经应用动作网关聚合三件套状态，
 * 已编译 HTML 经宿主通用 /api/workspace 只读端点读取后以 iframe srcdoc 放映。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MonitorPlay,
  Presentation,
  RefreshCw,
  Maximize2,
  Minimize2,
  X,
  ExternalLink,
  FileJson,
} from "lucide-react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";

interface DeckArtifactFile {
  path: string;
  updatedAt: number;
}

interface DeckStatusItem {
  deckId: string;
  spec: DeckArtifactFile | null;
  html: DeckArtifactFile | null;
  pptx: DeckArtifactFile | null;
  needsCompile: boolean;
}

export function PptWorkspace({
  onClose,
  sessionId,
  appId = "ppt",
  isExpanded,
  onToggleExpand,
  isStreaming,
}: AppWorkspaceProps) {
  const sid = typeof sessionId === "string" ? sessionId : "default";

  const [decks, setDecks] = useState<DeckStatusItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [htmlContent, setHtmlContent] = useState<string>("");
  const [contentLoading, setContentLoading] = useState(false);

  const fetchDeckStatus = useCallback(async () => {
    // 微任务边界后才开始 setState（effect 内同步 setState 会触发级联渲染告警）
    await Promise.resolve();
    try {
      setLoading(true);
      const res = await fetch(
        `/api/apps/${encodeURIComponent(String(appId))}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "deck_status", payload: {}, sessionId: sid }),
        }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.decks)) {
        setDecks(data.decks);
        setSelectedDeckId((prev) =>
          prev && data.decks.some((d: DeckStatusItem) => d.deckId === prev)
            ? prev
            : (data.decks[0]?.deckId ?? null)
        );
      }
    } catch (err) {
      console.error("[PptWorkspace] 加载幻灯片产物失败:", err);
    } finally {
      setLoading(false);
    }
  }, [sid, appId]);

  // 初始化加载
  useEffect(() => {
    let isCancelled = false;
    void (async () => {
      if (!isCancelled) await fetchDeckStatus();
    })();
    return () => {
      isCancelled = true;
    };
  }, [fetchDeckStatus]);

  // 流式完成瞬间（isStreaming true -> false）自动对账刷新（agent 刚编译完产物）
  const prevStreamingRef = useRef(Boolean(isStreaming));
  useEffect(() => {
    let isCancelled = false;
    void (async () => {
      if (!isCancelled && prevStreamingRef.current && !isStreaming) {
        await fetchDeckStatus();
      }
      prevStreamingRef.current = Boolean(isStreaming);
    })();
    return () => {
      isCancelled = true;
    };
  }, [isStreaming, fetchDeckStatus]);

  const selectedDeck = useMemo(
    () => decks.find((d) => d.deckId === selectedDeckId) ?? null,
    [decks, selectedDeckId]
  );
  const selectedHtmlPath = selectedDeck?.html?.path ?? null;

  // 读取选中 deck 的已编译 HTML（宿主通用只读端点，路径安全由宿主收敛）
  useEffect(() => {
    const htmlPath = selectedHtmlPath;
    let isCancelled = false;
    void (async () => {
      await Promise.resolve();
      if (isCancelled) return;
      if (!htmlPath) {
        setHtmlContent("");
        return;
      }
      try {
        setContentLoading(true);
        const res = await fetch(
          `/api/workspace?appId=${encodeURIComponent(String(appId))}&sessionId=${encodeURIComponent(sid)}&filePath=${encodeURIComponent(htmlPath)}`
        );
        const data = res.ok ? await res.json() : null;
        if (!isCancelled && data && typeof data.content === "string") {
          setHtmlContent(data.content);
        }
      } catch (err) {
        if (!isCancelled) console.error("[PptWorkspace] 读取 deck HTML 失败:", err);
      } finally {
        if (!isCancelled) setContentLoading(false);
      }
    })();
    return () => {
      isCancelled = true;
    };
  }, [selectedHtmlPath, sid, appId]);

  // 新窗口放映：内容已是自包含单文件 HTML，Blob URL 即开即用
  const handleOpenInNewTab = () => {
    if (!htmlContent) return;
    const blob = new Blob([htmlContent], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const readyCount = decks.filter((d) => d.html && d.pptx).length;

  return (
    <div className="flex flex-col h-full bg-card border-l border-border select-none min-w-0">
      {/* 顶部工具栏 */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/40 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Presentation className="w-4 h-4 text-brand-fg shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate">幻灯片产物</span>
          {decks.length > 0 && (
            <span className="text-[10px] bg-muted px-1.5 rounded-full text-foreground-subtle shrink-0">
              {readyCount}/{decks.length} 已编译
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleOpenInNewTab}
            disabled={!htmlContent}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors disabled:opacity-30"
            title="在新窗口放映网页版"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void fetchDeckStatus()}
            disabled={loading}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
            title="刷新产物列表"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
              title={isExpanded ? "还原工作台" : "全屏最大化"}
            >
              {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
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
        {/* 左侧 deck 清单（三件套状态投影） */}
        <div className="w-56 border-r border-border flex flex-col bg-muted/20 shrink-0">
          <div className="px-3 py-2 text-[11px] font-medium text-foreground-subtle uppercase tracking-wider border-b border-border">
            decks/
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
            {decks.length === 0 ? (
              <div className="text-center py-8 text-xs text-foreground-subtle px-2">
                暂无幻灯片产物
              </div>
            ) : (
              decks.map((deck) => {
                const isSelected = deck.deckId === selectedDeckId;
                return (
                  <div
                    key={deck.deckId}
                    onClick={() => setSelectedDeckId(deck.deckId)}
                    className={`px-2.5 py-2 rounded-md text-xs cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-brand-soft text-brand-fg font-medium"
                        : "hover:bg-muted text-foreground-subtle hover:text-foreground"
                    }`}
                    title={deck.deckId}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <MonitorPlay className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{deck.deckId}</span>
                    </div>
                    <div className="flex items-center gap-1 mt-1 flex-wrap">
                      {deck.needsCompile && (
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-warning-soft text-warning-fg">
                          待重编译
                        </span>
                      )}
                      {deck.html && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-success-soft text-success-fg">
                          html
                        </span>
                      )}
                      {deck.pptx ? (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-success-soft text-success-fg">
                          pptx
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-muted text-foreground-subtle">
                          未出 pptx
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 右侧：deck 放映投影 */}
        <div className="flex-1 flex flex-col min-w-0 bg-card overflow-hidden">
          {selectedDeck && selectedHtmlPath ? (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="px-4 py-2 border-b border-border bg-muted/10 flex items-center justify-between text-xs text-foreground-subtle">
                <span className="font-mono text-foreground font-medium truncate">
                  {selectedHtmlPath}
                </span>
                {selectedDeck.pptx && (
                  <span
                    className="flex items-center gap-1 shrink-0 text-foreground-subtle"
                    title={`PPTX 与网页版同目录：${selectedDeck.pptx.path}（可在 PowerPoint / WPS 打开继续编辑）`}
                  >
                    <FileJson className="w-3.5 h-3.5" />
                    {selectedDeck.pptx.path}
                  </span>
                )}
              </div>
              <div className="flex-1 min-h-0 bg-surface-sunken">
                {contentLoading ? (
                  <div className="flex items-center justify-center h-full text-xs text-foreground-subtle">
                    加载幻灯片中...
                  </div>
                ) : (
                  <iframe
                    key={`${selectedHtmlPath}-${htmlContent.length}`}
                    title={`幻灯片预览：${selectedDeck.deckId}`}
                    srcDoc={htmlContent}
                    sandbox="allow-scripts"
                    className="w-full h-full border-0"
                  />
                )}
              </div>
              <div className="px-4 py-1.5 border-t border-border bg-muted/10 text-[11px] text-foreground-faint">
                只读投影：翻页/备注在预览内用 ←→ 与 S 键；修改请回到左侧对话让 agent 页级修订并重编译。
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-foreground-subtle">
              <Presentation className="w-12 h-12 stroke-[1.2] mb-3 text-foreground-faint" />
              {selectedDeck && !selectedHtmlPath ? (
                <>
                  <p className="text-sm font-medium text-foreground mb-1">
                    「{selectedDeck.deckId}」的 spec 已就绪，尚未编译
                  </p>
                  <p className="text-xs max-w-sm text-foreground-subtle">
                    回到左侧对话让 agent 调用 compile_deck 生成网页版与 PPTX 产物。
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-foreground mb-1">幻灯片工作台就绪</p>
                  <p className="text-xs max-w-sm text-foreground-subtle">
                    在左侧对话描述你的演示场景，agent 会先规划叙事大纲，确认后逐页设计并编译出
                    .pptx 与可放映网页版；产物会实时投影在这里。
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
