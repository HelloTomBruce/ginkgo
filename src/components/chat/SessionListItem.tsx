"use client";

import React from "react";
import { MessageSquare, Edit3, Trash2, Check, Pin } from "lucide-react";
import { Hint } from "@ginkgolab/components/ui/hint";
import type { SessionSummary } from "@/lib/sessionStore";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { t, useLocale } from "@/i18n";

export function formatSessionTime(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMinutes < 1) return t("sidebar.time.justNow");
  if (diffMinutes < 60) return t("sidebar.time.minutesAgo", { count: diffMinutes });
  if (diffHours < 24) return t("sidebar.time.hoursAgo", { count: diffHours });
  if (diffDays === 1) return t("sidebar.time.yesterday");
  if (diffDays < 7) return t("sidebar.time.daysAgo", { count: diffDays });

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
  const { t } = useLocale();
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
                  <Spinner label={t("common.loading")} size="sm" className="size-3 text-gold-fg-strong" />
                  <span>{t("common.streaming")}</span>
                </span>
              )}
            </div>
            <div className="text-2xs text-foreground-faint leading-none mt-0.5 flex items-center gap-1">
              {isStreaming ? (
                <span className="text-gold-fg-strong font-medium">{t("sidebar.session.generating")}</span>
              ) : (
                <>
                  <span>{formatSessionTime(session.updatedAt)}</span>
                  <span>·</span>
                  <span>{t("sidebar.session.messageCount", { count: session.messageCount ?? 1 })}</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 悬浮操作按钮 */}
      <div className="flex items-center gap-0.5 shrink-0">
        {isEditing ? (
          <Hint label={t("common.save")}>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onSaveRename(session.id);
              }}
              aria-label={t("sidebar.saveTitle")}
              className="p-1 text-success-fg hover:bg-success-soft rounded"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </Hint>
        ) : (
          <>
            {onTogglePin && (
              <Hint label={isPinned ? t("sidebar.session.unpinShort") : t("sidebar.session.pin")}>
                <button
                  type="button"
                  onClick={(e) => onTogglePin(e, session.id)}
                  aria-label={isPinned ? t("sidebar.session.unpin") : t("sidebar.session.pin")}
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
            <Hint label={t("common.rename")}>
              <button
                onClick={(e) => onStartRename(e, session)}
                aria-label={t("sidebar.session.rename")}
                className="p-1.5 -m-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-surface-raised rounded text-foreground-faint hover:text-foreground-subtle transition-opacity"
              >
                <Edit3 className="w-3 h-3" />
              </button>
            </Hint>
            <Hint label={t("sidebar.session.delete")}>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(e, session.id);
                }}
                aria-label={t("sidebar.session.delete")}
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
