"use client";

import React from "react";
import { MessageSquare, Edit3, Trash2, Check, Pin, Loader2 } from "lucide-react";
import { Hint } from "@ginkgolab/components/ui/hint";
import type { SessionSummary } from "@/lib/sessionStore";

export function formatSessionTime(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMinutes < 1) return "刚刚";
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
  if (diffHours < 24) return `${diffHours} 小时前`;
  if (diffDays === 1) return "昨天";
  if (diffDays < 7) return `${diffDays} 天前`;

  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

interface SessionListItemProps {
  session: SessionSummary;
  isActive: boolean;
  isStreaming?: boolean;
  isEditing: boolean;
  editingTitleText: string;
  onSelect: (sessionId: string) => void;
  onStartRename: (e: React.MouseEvent, session: SessionSummary) => void;
  onSaveRename: (sessionId: string) => void;
  onDelete: (e: React.MouseEvent, sessionId: string) => void;
  onTogglePin?: (e: React.MouseEvent, sessionId: string) => void;
  onEditTitleChange: (text: string) => void;
  onCancelEdit: () => void;
}

export function SessionListItem({
  session,
  isActive,
  isStreaming = false,
  isEditing,
  editingTitleText,
  onSelect,
  onStartRename,
  onSaveRename,
  onDelete,
  onTogglePin,
  onEditTitleChange,
  onCancelEdit,
}: SessionListItemProps) {
  const isPinned = Boolean(session.pinnedAt);

  const containerStateClass = isStreaming
    ? isActive
      ? "animate-sheen bg-brand-soft border-brand-border-strong text-brand-fg-strong font-medium shadow-glow-brand before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2 before:h-4 before:w-[3px] before:rounded-full before:bg-gold-solid"
      : "animate-sheen bg-gold-soft/75 border-gold-border text-foreground-strong font-medium shadow-2xs before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2 before:h-4 before:w-[3px] before:rounded-full before:bg-gold-solid"
    : isActive
      ? "bg-brand-soft/90 border-brand-border text-brand-fg-strong font-medium before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2 before:h-3.5 before:w-[2.5px] before:rounded-full before:bg-gold-solid"
      : "border-transparent hover:bg-muted/80 hover:shadow-xs text-foreground-subtle";

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={isActive ? "true" : undefined}
      onClick={() => onSelect(session.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(session.id);
        }
      }}
      data-streaming={isStreaming ? "true" : undefined}
      data-pinned={isPinned ? "true" : undefined}
      className={`group relative flex items-center justify-between py-1.5 px-2 rounded-lg text-xs cursor-pointer border transition-[background-color,border-color,color,box-shadow] duration-base ease-out-quint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${containerStateClass}`}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1 pr-1">
        {isStreaming ? (
          <span
            className="relative flex h-3.5 w-3.5 items-center justify-center shrink-0"
            aria-hidden="true"
          >
            <span className="animate-ping absolute inline-flex h-2.5 w-2.5 rounded-full bg-gold-solid opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-gold-solid" />
          </span>
        ) : (
          <MessageSquare
            className={`w-3.5 h-3.5 shrink-0 ${
              isActive ? "text-brand-fg" : "text-foreground-faint"
            }`}
          />
        )}
        {isEditing ? (
          <input
            type="text"
            value={editingTitleText}
            onChange={(e) => onEditTitleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSaveRename(session.id);
              if (e.key === "Escape") onCancelEdit();
            }}
            onClick={(e) => e.stopPropagation()}
            autoFocus
            className="flex-1 px-1.5 py-0.5 bg-card border border-brand-border-strong rounded text-xs focus:outline-none"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 min-w-0">
              <div className="truncate text-xs leading-snug">{session.title}</div>
              {isStreaming && (
                <span
                  data-testid={`session-streaming-badge-${session.id}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-2xs font-medium bg-gold-soft-strong text-gold-fg-strong border border-gold-border shrink-0 leading-none"
                >
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-gold-fg-strong" />
                  <span>输出中</span>
                </span>
              )}
            </div>
            <div className="text-2xs text-foreground-faint leading-none mt-0.5 flex items-center gap-1">
              {isStreaming ? (
                <span className="text-gold-fg-strong font-medium">正在生成回复…</span>
              ) : (
                <>
                  <span>{formatSessionTime(session.updatedAt)}</span>
                  <span>·</span>
                  <span>{session.messageCount ?? 1} 条消息</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 悬浮操作按钮 */}
      <div className="flex items-center gap-0.5 shrink-0">
        {isEditing ? (
          <Hint label="保存">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onSaveRename(session.id);
              }}
              aria-label="保存标题"
              className="p-1 text-success-fg hover:bg-success-soft rounded"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </Hint>
        ) : (
          <>
            {onTogglePin && (
              <Hint label={isPinned ? "取消置顶" : "置顶会话"}>
                <button
                  type="button"
                  onClick={(e) => onTogglePin(e, session.id)}
                  aria-label={isPinned ? "取消置顶会话" : "置顶会话"}
                  aria-pressed={isPinned}
                  className={`p-1.5 -m-1 rounded transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isPinned
                      ? "opacity-90 group-hover:opacity-100 group-focus-within:opacity-100 text-brand-fg hover:bg-brand-soft-hover"
                      : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-foreground-faint hover:text-foreground-subtle hover:bg-surface-raised"
                  }`}
                >
                  <Pin className={`w-3 h-3 ${isPinned ? "fill-current" : ""}`} />
                </button>
              </Hint>
            )}
            <Hint label="重命名">
              <button
                onClick={(e) => onStartRename(e, session)}
                aria-label="重命名会话"
                className="p-1.5 -m-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-surface-raised rounded text-foreground-faint hover:text-foreground-subtle transition-opacity"
              >
                <Edit3 className="w-3 h-3" />
              </button>
            </Hint>
            <Hint label="删除会话">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(e, session.id);
                }}
                aria-label="删除会话"
                className="p-1.5 -m-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-danger-soft rounded text-foreground-faint hover:text-danger-fg transition-opacity"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </Hint>
          </>
        )}
      </div>
    </div>
  );
}
