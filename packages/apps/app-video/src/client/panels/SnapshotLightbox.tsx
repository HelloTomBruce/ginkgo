"use client";

/**
 * 关键帧大图预览灯箱（全屏遮罩）：Esc / 点击遮罩关闭，‹ › 键与按钮切换。
 * 键盘监听自含（挂载即生效，卸载清理）；下标状态归父组件（单一状态源），
 * 导航经 onNavigate 委托（越界裁剪在本组件完成）。
 */
import { useCallback, useEffect } from "react";
import { workspaceFileUrl, type SnapshotItem } from "../workspaceTypes";

export function SnapshotLightbox({
  snapshots,
  index,
  onNavigate,
  onClose,
  appId,
  sessionId,
}: {
  snapshots: SnapshotItem[];
  /** 当前查看下标（父组件保证 0 ≤ index < snapshots.length 时才渲染本组件） */
  index: number;
  onNavigate: (next: number) => void;
  onClose: () => void;
  appId: string;
  sessionId: string;
}) {
  const go = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(snapshots.length - 1, next));
      if (clamped !== index) onNavigate(clamped);
    },
    [index, onNavigate, snapshots.length]
  );

  // 打开时支持 Esc 关闭与 ‹ › 键切换
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") go(index - 1);
      if (e.key === "ArrowRight") go(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, onClose]);

  const current = snapshots[index];
  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-surface-inverse/90 flex items-center justify-center p-8"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`截图预览：${current.name}（${index + 1}/${snapshots.length}）`}
      data-testid="snapshot-preview"
    >
      <div
        className="relative flex flex-col items-center gap-3 max-w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={workspaceFileUrl(appId, sessionId, current.path)}
          alt={current.name}
          className="max-w-[90vw] max-h-[78vh] rounded-lg border border-border"
        />
        {/* 常暗面板语义：surface-inverse 恒暗，前景/悬停都走配对 token，亮暗双模一致 */}
        <div className="flex items-center gap-4 text-xs text-surface-inverse-foreground/85">
          <button
            type="button"
            onClick={() => go(index - 1)}
            disabled={index === 0}
            className="px-2 py-1 rounded-md hover:bg-surface-inverse-foreground/10 disabled:opacity-30 transition-colors"
          >
            ‹ 上一张
          </button>
          <span>
            {index + 1} / {snapshots.length} · {current.name}
          </span>
          <button
            type="button"
            onClick={() => go(index + 1)}
            disabled={index === snapshots.length - 1}
            className="px-2 py-1 rounded-md hover:bg-surface-inverse-foreground/10 disabled:opacity-30 transition-colors"
          >
            下一张 ›
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-2 py-1 rounded-md hover:bg-surface-inverse-foreground/10 transition-colors"
          >
            关闭 (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
