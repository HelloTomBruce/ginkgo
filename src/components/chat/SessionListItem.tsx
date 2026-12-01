"use client";

import React from "react";
import { MessageSquare, Edit3, Trash2, Check } from "lucide-react";
import { Hint } from "@/components/ui/hint";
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
  isEditing: boolean;
  editingTitleText: string;
  onSelect: (sessionId: string) => void;
  onStartRename: (e: React.MouseEvent, session: SessionSummary) => void;
  onSaveRename: (sessionId: string) => void;
  onDelete: (e: React.MouseEvent, sessionId: string) => void;
  onEditTitleChange: (text: string) => void;
  onCancelEdit: () => void;
}

export function SessionListItem({
  session,
  isActive,
  isEditing,
  editingTitleText,
  onSelect,
  onStartRename,
  onSaveRename,
  onDelete,
  onEditTitleChange,
  onCancelEdit,
}: SessionListItemProps) {
  return (
    <div
      onClick={() => onSelect(session.id)}
      className={`group relative flex items-center justify-between py-1.5 px-2 rounded-lg text-xs cursor-pointer border transition-[background-color,border-color,color,box-shadow] duration-base ease-out-quint ${
        isActive
          ? "bg-brand-soft/90 border-brand-border text-brand-fg-strong font-medium before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2 before:h-3.5 before:w-[2.5px] before:rounded-full before:bg-gold-solid"
          : "border-transparent hover:bg-muted/80 hover:shadow-xs text-foreground-subtle"
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1 pr-1">
        <MessageSquare
          className={`w-3.5 h-3.5 shrink-0 ${
            isActive ? "text-brand-fg" : "text-foreground-faint"
          }`}
        />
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
            <div className="truncate text-xs leading-snug">{session.title}</div>
            <div className="text-[10px] text-foreground-faint leading-none mt-0.5 flex items-center gap-1">
              <span>{formatSessionTime(session.updatedAt)}</span>
              <span>·</span>
              <span>{session.messageCount ?? 1} 条消息</span>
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
            <Hint label="重命名">
              <button
                onClick={(e) => onStartRename(e, session)}
                aria-label="重命名会话"
                className="p-0.5 opacity-0 group-hover:opacity-100 hover:bg-surface-raised rounded text-foreground-faint hover:text-foreground-subtle transition-opacity"
              >
                <Edit3 className="w-3 h-3" />
              </button>
            </Hint>
            <Hint label="删除会话">
              <button
                onClick={(e) => onDelete(e, session.id)}
                aria-label="删除会话"
                className="p-0.5 opacity-0 group-hover:opacity-100 hover:bg-danger-soft rounded text-foreground-faint hover:text-danger-fg transition-opacity"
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
