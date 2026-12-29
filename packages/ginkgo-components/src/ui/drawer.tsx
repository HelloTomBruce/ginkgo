"use client";

/**
 * Drawer 侧滑面板原语（零 Radix 依赖）：
 * PlainDialog 的侧滑形态——同一套模态基建（Portal + 焦点陷阱 +
 * body 滚动锁 + 焦点归还），面板从 right/left 滑入，入场动画
 * animate-surface-appear。用于设置面板、详情侧栏等非居中模态场景。
 */
import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { attachOverlayEsc } from "./overlayDismiss";

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** 无障碍名称（aria-label），必填 */
  label: string;
  /** 面板标题（h2）；与 label 可同值 */
  title?: React.ReactNode;
  /** 滑出侧：right（默认）/ left */
  side?: "right" | "left";
  children: React.ReactNode;
  /** 面板类名（控制宽度等；默认 w-80 max-w-[85vw] 全高） */
  panelClassName?: string;
  /** 关闭按钮 aria-label（i18n 归调用方） */
  closeLabel?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Drawer({
  open,
  onClose,
  label,
  title,
  side = "right",
  children,
  panelClassName,
  closeLabel = "关闭",
}: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const prevOverflowRef = useRef<string>("");

  // Escape 走 overlayDismiss 统一管道（约定：自绘弹层必须经本助手）；
  // Tab 焦点陷阱单独挂。onClose 经 ref 读取，effect 只依赖 open——
  // 父组件传 inline arrow 时避免 cleanup→重建导致焦点反复归还/拉回。
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    prevOverflowRef.current = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const panel = panelRef.current;
    if (panel) {
      const target = panel.querySelector<HTMLElement>(FOCUSABLE) || panel;
      target.focus();
    }
    const offEsc = attachOverlayEsc(() => onCloseRef.current());
    const handleTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((el) =>
        typeof el.checkVisibility === "function" ? el.checkVisibility() : true
      );
      if (focusables.length === 0) {
        e.preventDefault();
        panelRef.current!.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panelRef.current!.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panelRef.current!.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleTab, true);
    return () => {
      offEsc();
      window.removeEventListener("keydown", handleTab, true);
      document.body.style.overflow = prevOverflowRef.current;
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[var(--z-modal)] bg-black/25 ${side === "right" ? "flex justify-end" : "flex justify-start"}`}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`flex h-full flex-col bg-card shadow-xl outline-none animate-surface-appear ${
          panelClassName ?? "w-80 max-w-[85vw]"
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="text-sm font-medium">{title ?? label}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="shrink-0 rounded-md p-1 text-foreground-faint transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 text-sm">{children}</div>
      </div>
    </div>,
    document.body
  );
}
