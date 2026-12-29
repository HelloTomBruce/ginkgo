"use client";

/**
 * Popover 可交互浮层原语（领域中立，零 Radix 依赖，自绘）：
 * 与 tooltip 的分工——tooltip 纯展示（只读提示），popover 承载表单/
 * 按钮等交互内容。实现为受控触发 + in-place 绝对定位面板（无 Portal，
 * 插件 IIFE 可用）：
 * - 点击触发开合；点击外部 / Escape 关闭（overlayDismiss 捕获层，嵌入
 *   外层 Radix overlay 只关自己不连坐）；
 * - 弹出方位按视口剩余空间自动翻转（下→上），开启期间随 resize/scroll
 *   重算；align 控制水平对齐；
 * - 面板获得 role=dialog + aria-label（作为轻量对话窗语义）；
 * - 内容完全交给调用方（children）。
 */
import React from "react";
import { attachOverlayEsc } from "./overlayDismiss";

export interface PopoverProps {
  /** 触发器内容（任意节点；通常是小按钮/图标钮） */
  trigger: React.ReactNode;
  /** 面板内容 */
  children: React.ReactNode;
  /** 面板 aria-label（必填——role=dialog 不能无名） */
  ariaLabel: string;
  /** 面板附加类（控制宽度等；默认 w-64） */
  panelClassName?: string;
  /** 面板水平对齐：end（默认，右对齐触发器）/ start / center */
  align?: "start" | "end" | "center";
  /** 受控开启态；不传则内部自管 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  testId?: string;
}

const PANEL_MAX_H = 320;

export function Popover({
  trigger,
  children,
  ariaLabel,
  panelClassName,
  align = "end",
  open: controlledOpen,
  onOpenChange,
  disabled,
  testId,
}: PopoverProps) {
  const [uncontrolled, setUncontrolled] = React.useState(false);
  const open = controlledOpen ?? uncontrolled;
  const setOpen = React.useCallback(
    (v: boolean) => {
      setUncontrolled(v);
      onOpenChange?.(v);
    },
    [onOpenChange]
  );

  const [flip, setFlip] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);

  const computeFlip = React.useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom;
    setFlip(below < PANEL_MAX_H && rect.top > below);
  }, []);

  // 点击外部关闭
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, setOpen]);

  // Escape 经捕获层关闭（不连坐外层 Radix overlay）
  React.useEffect(() => {
    if (!open) return;
    return attachOverlayEsc(() => setOpen(false));
  }, [open, setOpen]);

  // 开启期间的视口跟随
  React.useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", computeFlip);
    window.addEventListener("scroll", computeFlip, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", computeFlip);
      window.removeEventListener("scroll", computeFlip, { capture: true });
    };
  }, [open, computeFlip]);

  const alignCls =
    align === "start" ? "left-0" : align === "center" ? "left-1/2 -translate-x-1/2" : "right-0";

  return (
    <div
      ref={rootRef}
      className="relative inline-flex"
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      {(() => {
        // 触发器两分支：元素（如 Button）→ asChild 克隆直挂（避免 <button>
        // 嵌套 <button> 的非法 HTML / hydration error）；其余 → 默认按钮包装
        const handleToggle = () => setOpen(!open);
        const control = {
          onClick: handleToggle,
          "aria-haspopup": "dialog",
          "aria-expanded": open,
          "data-testid": testId,
          disabled,
        } as React.HTMLAttributes<HTMLElement> & { disabled?: boolean; "data-testid"?: string };
        if (React.isValidElement(trigger)) {
          const t = trigger as React.ReactElement<React.HTMLAttributes<HTMLElement>>;
          // asChild 只挂状态驱动属性（haspopup/expanded/disabled），
          // 不覆盖调用方自带的 data-testid/aria-label 等静态属性
          return React.cloneElement(t, {
            onClick: (e: React.MouseEvent<HTMLElement>) => {
              t.props.onClick?.(e);
              handleToggle();
            },
            "aria-haspopup": "dialog",
            "aria-expanded": open,
            disabled,
          } as React.HTMLAttributes<HTMLElement> & { disabled?: boolean });
        }
        return (
          <button
            type="button"
            {...control}
            className="inline-flex items-center justify-center rounded-md text-current transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-40"
          >
            {trigger}
          </button>
        );
      })()}
      {open && (
        <div
          role="dialog"
          aria-modal={false}
          aria-label={ariaLabel}
          className={`absolute z-[var(--z-panel)] w-64 rounded-lg border border-border bg-popover p-3 text-sm shadow-md ${
            flip ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${alignCls} ${panelClassName ?? ""}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}
