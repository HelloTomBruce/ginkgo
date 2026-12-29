"use client";

/**
 * 复制按钮 UI 原语：点击复制文本，成功后短暂切换为「已复制」反馈。
 * stopPropagation 防止嵌套在可点击容器（如折叠卡片头部）时触发父级交互。
 * variant="compact"：图标 + 文本标签（详情面板内）；variant="icon"：纯图标（工具栏）。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

export interface CopyButtonProps {
  /** 待复制文本（空串时按钮不渲染） */
  text: string;
  /** 无障碍标签与按钮文案（icon 变体仅作 aria-label） */
  label?: string;
  /** 复制成功后的反馈文案（i18n 归调用方；缺省「已复制」） */
  copiedLabel?: string;
  /** 纯图标工具栏变体（缺省 compact 图标+文本） */
  variant?: "compact" | "icon";
}

export function CopyButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  variant = "compact",
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  // 「已复制」反馈定时器：卸载清理 + 快速连点先清旧再起新，避免叠加闪烁
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!text || !navigator?.clipboard) return;
      navigator.clipboard.writeText(text).then(
        () => {
          setCopied(true);
          window.clearTimeout(copiedTimer.current);
          copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
        },
        () => {
          // 剪贴板写入失败（权限拒绝/非安全上下文等）：不弹成功反馈，
          // 静默吞掉 rejection，避免 unhandled rejection
        }
      );
    },
    [text]
  );

  if (!text) return null;

  if (variant === "icon") {
    return (
      <button
        type="button"
        onClick={handleCopy}
        className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors cursor-pointer"
        title={label}
        aria-label={label}
      >
        {copied ? <Check className="w-3.5 h-3.5 text-success-fg" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 text-foreground-subtle hover:text-foreground transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-surface-raised select-none"
      title={label}
      aria-label={label}
    >
      {copied ? (
        <>
          <Check className="w-3 h-3 text-success-fg" />
          <span className="text-2xs text-success-fg font-sans font-medium">{copiedLabel}</span>
        </>
      ) : (
        <>
          <Copy className="w-3 h-3" />
          <span className="text-2xs font-sans">{label}</span>
        </>
      )}
    </button>
  );
}
