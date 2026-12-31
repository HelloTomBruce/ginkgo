"use client";

/**
 * PlainDialog —— 零 Radix 依赖的模态弹层原语。
 *
 * 为什么存在：插件 IIFE 插槽组件不能用 Radix compound 形态（见 AGENTS.md），
 * 此前各应用包手搓 `fixed inset-0` 遮罩，普遍缺焦点陷阱 / 初始焦点 / 滚动锁
 * （设计评审 F7）。本原语把这三件补齐，语义与 ./dialog（Radix 版）对齐：
 *
 *   - Escape 关闭、点击遮罩关闭（scrimClassName 可覆盖浓度，默认 bg-black/25
 *     与 Radix 版一致；lightbox 类重遮罩场景显式传 bg-black/80）；
 *   - 焦点陷阱：Tab/Shift+Tab 在面板内循环，不会穿透到背景内容；
 *   - 初始焦点：initialFocusSelector 优先，否则面板内第一个可聚焦元素，
 *     再否则面板本身（tabIndex=-1），确保读屏可感知「模态已打开」；
 *   - body 滚动锁：打开锁 body overflow，关闭还原；
 *   - 焦点归还：关闭后焦点回到打开前的元素。
 *
 * 宿主环境（非插件插槽）请优先用 ./dialog（Radix 版）。
 */
import React, { useCallback, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";

export interface PlainDialogProps {
  open: boolean;
  onClose: () => void;
  /** 无障碍名称（aria-label），必填——模态必须有可访问名 */
  label: string;
  children: React.ReactNode;
  /** 面板类名；默认居中卡片（bg-card 圆角边框阴影，最大 88vh 内滚） */
  panelClassName?: string;
  /** 遮罩类名；默认 bg-black/25（与 Radix dialog 一致） */
  scrimClassName?: string;
  /** 初始焦点选择器（CSS selector），缺省取面板内第一个可聚焦元素 */
  initialFocusSelector?: string;
  /**
   * 内置关闭钮的可访问名（提供即渲染面板右上角 X 钮）。
   * 缺省不渲染关闭钮——消费方自带头部关闭钮（或依赖 Escape/scrim）时不传，
   * 避免 chrome 重复。
   */
  closeLabel?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function PlainDialog({
  open,
  onClose,
  label,
  children,
  panelClassName = "bg-card border border-border rounded-xl shadow-xl max-w-lg w-full max-h-[88vh] overflow-y-auto",
  scrimClassName = "bg-black/25",
  initialFocusSelector,
  closeLabel,
}: PlainDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // 打开前的焦点元素与 body overflow，关闭时还原
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const prevOverflowRef = useRef<string>("");

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      // 焦点陷阱：Tab 循环限制在面板内
      // 可见性用 checkVisibility 探测（jsdom 无此 API 时视为可见，保证测试可跑）
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((el) => (typeof el.checkVisibility === "function" ? el.checkVisibility() : true));
      if (focusables.length === 0) {
        e.preventDefault();
        panelRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    },
    [onClose]
  );

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    prevOverflowRef.current = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // 初始焦点：指定选择器 > 面板内第一个可聚焦 > 面板本身
    // 同步执行：React 提交后 effect 运行时 portal DOM 已就绪（jsdom 下 rAF 不可靠）
    const focusInitial = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const target =
        (initialFocusSelector && panel.querySelector<HTMLElement>(initialFocusSelector)) ||
        panel.querySelector<HTMLElement>(FOCUSABLE) ||
        panel;
      target.focus();
    };
    focusInitial();

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.body.style.overflow = prevOverflowRef.current;
      restoreFocusRef.current?.focus?.();
    };
  }, [open, handleKeyDown, initialFocusSelector]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4 ${scrimClassName}`}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`relative focus:outline-none ${panelClassName}`}
      >
        {closeLabel ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="absolute right-3 top-3 z-[var(--z-panel)] rounded-lg p-1.5 text-foreground-faint hover:text-foreground-subtle hover:bg-muted transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
        {children}
      </div>
    </div>,
    document.body
  );
}
