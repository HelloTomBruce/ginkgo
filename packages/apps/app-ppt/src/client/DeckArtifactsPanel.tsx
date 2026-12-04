"use client";

/**
 * 产物视图：左侧 deck 清单（三件套状态投影）+ 右侧 iframe 放映投影 + .pptx 主交付物下载。
 *
 * 纯展示组件：数据与选中态由上层（usePptWorkspaceData）注入，本组件不发请求。
 */
import React from "react";
import { Download, Loader2, MonitorPlay, Presentation } from "lucide-react";
import type { DeckStatusItem } from "./usePptWorkspaceData";

interface DeckArtifactsPanelProps {
  decks: DeckStatusItem[];
  selectedDeckId: string | null;
  onSelectDeck: (deckId: string) => void;
  selectedDeck: DeckStatusItem | null;
  htmlContent: string;
  htmlLoading: boolean;
  isLayoutsPreview?: boolean;
  onDownloadPptx?: () => void;
  downloadingPptx?: boolean;
  downloadError?: string | null;
}

export const DeckArtifactsPanel: React.FC<DeckArtifactsPanelProps> = ({
  decks,
  selectedDeckId,
  onSelectDeck,
  selectedDeck,
  htmlContent,
  htmlLoading,
  isLayoutsPreview = false,
  onDownloadPptx,
  downloadingPptx = false,
  downloadError = null,
}) => {
  const selectedHtmlPath =
    selectedDeck?.html?.path ?? selectedDeck?.preview?.path ?? null;

  return (
    <>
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
                  onClick={() => onSelectDeck(deck.deckId)}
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
                    {!deck.html && deck.preview && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-brand-soft text-brand-fg">
                        版式预览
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
            <div className="px-4 py-2 border-b border-border bg-muted/10 flex items-center justify-between gap-2 text-xs text-foreground-subtle">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-foreground font-medium truncate">
                  {selectedHtmlPath}
                </span>
                {isLayoutsPreview && (
                  <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg font-medium">
                    版式预览
                  </span>
                )}
              </div>
              {selectedDeck.pptx && (
                <div className="flex items-center gap-2 shrink-0">
                  {downloadError && (
                    <span className="text-[11px] text-danger-fg">{downloadError}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => onDownloadPptx?.()}
                    disabled={downloadingPptx}
                    title={`下载主交付物 ${selectedDeck.pptx.path}（可在 PowerPoint / WPS 打开继续编辑）`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-brand-solid text-brand-on-solid hover:bg-brand-solid-hover text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {downloadingPptx ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    <span>下载 .pptx</span>
                  </button>
                </div>
              )}
            </div>
            <div className="flex-1 min-h-0 bg-surface-sunken">
              {htmlLoading ? (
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
              {isLayoutsPreview
                ? "版式预览投影：确认版式后让 agent 逐页填充并调用 compile_deck 生成正式产物。"
                : "只读投影：翻页/备注在预览内用 ←→ 与 S 键；修改请回到左侧对话让 agent 页级修订并重编译。"}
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
    </>
  );
};
