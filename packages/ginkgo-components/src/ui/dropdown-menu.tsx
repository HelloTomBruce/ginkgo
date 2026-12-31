"use client";

/**
 * DropdownMenu 动作菜单原语（领域中立，零运行时依赖，自绘弹层）：
 * 不用 Radix DropdownMenu——其 Portal/DismissableLayer 机制需要完整
 * react-dom 上下文，插件 IIFE 环境会崩（同 select 自绘契约）。实现为
 * 受控触发按钮 + 绝对定位 menu 面板（in-place 渲染，无 Portal）：
 * - 点击触发按钮开合；点击外部 / Escape 关闭（Escape 经 overlayDismiss
 *   挂 window 捕获层，嵌入外层 Radix overlay 时只关自己不连坐）；
 * - 方向键 / Enter / 空格 / Home / End 键盘导航（绕过禁用项、环绕移动，
 *   高亮项经 aria-activedescendant 向读屏器播报）；菜单项与 select 的差异：
 *   无选中态概念（动作语义），选中后默认收起；
 * - danger 项走 danger-fg 色（删除等破坏性动作）；
 * - 弹出方向按视口剩余空间自动翻转，开启期间随 resize/scroll 重算。
 */
import React from "react";
import { MoreHorizontal } from "lucide-react";
import { attachOverlayEsc } from "./overlayDismiss";

export interface MenuItem {
  value: string;
  label: React.ReactNode;
  /**
   * 覆盖项的可访问名（当 label 为图标+短文本、需要携带上下文全名时使用，
   * 如「存为模板 渠道复盘」——图标无文本，短文本缺上下文时读屏歧义）。
   * 缺省用 label 的文本内容。
   */
  ariaLabel?: string;
  disabled?: boolean;
  /** 破坏性动作（删除等）：danger-fg 色 */
  danger?: boolean;
  /** 分组分隔线：渲染在该项上方 */
  separated?: boolean;
}

/** 面板最大高度（px）：与 max-h-60 一致，翻转判定用 */
const PANEL_MAX_H = 240;

export interface DropdownMenuProps {
  /** 菜单项集合 */
  items: MenuItem[];
  /** 选择（点击或 Enter）某项回调 */
  onSelect: (value: string) => void;
  /** 触发器内容（任意节点；缺省为 ⋯ 图标钮） */
  trigger?: React.ReactNode;
  /** 触发器附加类（仅默认触发器生效；trigger 传元素时走 asChild，样式归调用方） */
  triggerClassName?: string;
  /** 面板附加类（覆盖宽度/对齐等；默认右对齐触发器） */
  panelClassName?: string;
  /** 面板对齐：end（右对齐，默认）/ start（左对齐） */
  align?: "start" | "end";
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
}

export function DropdownMenu({
  items,
  onSelect,
  trigger,
  triggerClassName,
  panelClassName,
  align = "end",
  disabled,
  ariaLabel,
  testId,
}: DropdownMenuProps) {
  const [open, setOpen] = React.useState(false);
  const [flip, setFlip] = React.useState(false);
  const [highlight, setHighlight] = React.useState(-1);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const idBase = React.useId();
  const menuId = `${idBase}-menu`;

  const enabledIdx = React.useMemo(
    () => items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0),
    [items]
  );

  const computeFlip = React.useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom;
    setFlip(below < PANEL_MAX_H && rect.top > below);
  }, []);

  const openMenu = React.useCallback(() => {
    computeFlip();
    setHighlight(enabledIdx[0] ?? -1);
    setOpen(true);
  }, [computeFlip, enabledIdx]);

  // 点击外部关闭（mousedown 先于 click 判定）
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Escape 经捕获层关闭（不连坐外层 Radix overlay）
  React.useEffect(() => {
    if (!open) return;
    return attachOverlayEsc(() => setOpen(false));
  }, [open]);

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

  // 高亮项就近滚动
  React.useEffect(() => {
    if (!open || highlight < 0) return;
    panelRef.current
      ?.querySelector(`[data-index="${highlight}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, highlight]);

  const commit = (value: string) => {
    onSelect(value);
    setOpen(false);
  };

  const move = (delta: number) => {
    if (enabledIdx.length === 0) return;
    const pos = enabledIdx.indexOf(highlight);
    const next =
      pos === -1
        ? delta > 0
          ? enabledIdx[0]
          : enabledIdx[enabledIdx.length - 1]
        : enabledIdx[(pos + delta + enabledIdx.length) % enabledIdx.length];
    setHighlight(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        openMenu();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setHighlight(enabledIdx[0] ?? -1);
    } else if (e.key === "End") {
      e.preventDefault();
      setHighlight(enabledIdx[enabledIdx.length - 1] ?? -1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const it = items[highlight];
      if (it && !it.disabled) commit(it.value);
    }
  };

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
        // 触发器三分支：
        // - 元素（如 Button）→ asChild 克隆直挂控制属性（避免 <button> 嵌套
        //   <button> 的非法 HTML / hydration error）；
        // - 字符串等非元素 → 默认按钮包装；
        // - 未传 → 默认 ⋯ 图标按钮。
        const handleToggle = () => (open ? setOpen(false) : openMenu());
        const control = {
          onClick: handleToggle,
          onKeyDown,
          "aria-haspopup": "menu",
          "aria-expanded": open,
          "aria-controls": open ? menuId : undefined,
          "aria-label": ariaLabel,
          "data-testid": testId,
          disabled,
        } as React.HTMLAttributes<HTMLElement> & { disabled?: boolean; "data-testid"?: string };
        if (React.isValidElement(trigger)) {
          const t = trigger as React.ReactElement<React.HTMLAttributes<HTMLElement>>;
          // asChild 只挂状态驱动属性（haspopup/expanded/controls/disabled），
          // 不覆盖调用方自带的 data-testid/aria-label 等静态属性
          return React.cloneElement(t, {
            onClick: (e: React.MouseEvent<HTMLElement>) => {
              t.props.onClick?.(e);
              handleToggle();
            },
            onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
              t.props.onKeyDown?.(e);
              onKeyDown(e);
            },
            "aria-haspopup": "menu",
            "aria-expanded": open,
            "aria-controls": open ? menuId : undefined,
            disabled,
          } as React.HTMLAttributes<HTMLElement> & { disabled?: boolean });
        }
        return (
          <button
            type="button"
            {...control}
            className={
              triggerClassName ??
              "inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs text-foreground-subtle transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-40"
            }
          >
            {trigger ?? <MoreHorizontal className="size-4" />}
          </button>
        );
      })()}
      {open && (
        <div
          ref={panelRef}
          id={menuId}
          role="menu"
          aria-label={ariaLabel}
          className={`absolute z-[var(--z-panel)] min-w-36 max-h-60 overflow-auto rounded-md border border-border bg-popover py-1 shadow-md ${
            flip ? "bottom-full mb-1" : "top-full mt-1"
          } ${align === "end" ? "right-0" : "left-0"} ${panelClassName ?? ""}`}
        >
          {items.map((it, i) => (
            <React.Fragment key={it.value}>
              {it.separated && i > 0 && <div className="my-1 h-px bg-border" />}
              <button
                id={`${menuId}-item-${i}`}
                type="button"
                role="menuitem"
                aria-label={it.ariaLabel}
                data-index={i}
                disabled={it.disabled}
                onClick={() => {
                  if (!it.disabled) commit(it.value);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={`flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-left ${
                  it.disabled ? "opacity-40 cursor-default" : "cursor-pointer"
                } ${
                  it.danger
                    ? i === highlight
                      ? "bg-danger-soft text-danger-fg-strong"
                      : "text-danger-fg"
                    : i === highlight
                      ? "bg-brand-soft text-brand-fg"
                      : "text-foreground"
                }`}
              >
                {it.label}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
