"use client";

/**
 * Select 下拉原语（领域中立，零运行时依赖，自绘弹层）：
 * 不用 Radix Select——其 listbox/Portal 机制需要完整 react-dom 上下文，插件
 * IIFE 环境会崩（同 hover-tooltip 契约）；也不用原生 <select>——弹层外观不可
 * 定制、与设计语言割裂。实现为受控触发按钮 + 绝对定位 listbox 面板
 * （in-place 渲染，无 Portal）：
 * - 弹出方向按视口剩余空间自动翻转（下方放不下且上方放得下则向上开），面板
 *   开启期间随 resize/scroll 重算；
 * - 点击外部 / Escape 关闭（Escape 经 overlayDismiss 挂 window 捕获层，
 *   **可安全嵌入 Radix Dialog/Popover 等外层 overlay**——只关自己不连坐）；
 * - 方向键 / Enter / 空格 / Home / End 键盘导航（绕过禁用项、环绕移动），
 *   高亮项 scrollIntoView 就近滚动并经 aria-activedescendant 向读屏器播报；
 * - 选中项打勾标记，触发器文字溢出省略；颜色全部走主题 token，亮暗跟随宿主。
 */
import React from "react";
import { Check, ChevronDown } from "lucide-react";
import { attachOverlayEsc } from "./overlayDismiss";

export interface SelectOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
}

/** 面板最大高度（px）：与 max-h-60 一致，翻转判定用 */
const PANEL_MAX_H = 240;

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /** 附加类（控制宽度等；容器恒为 relative inline-flex 以承载面板定位） */
  className?: string;
  /** 面板附加类（覆盖宽度/最大高度等） */
  panelClassName?: string;
  disabled?: boolean;
  /** 选中值为空时触发器显示的占位文案 */
  placeholder?: string;
  title?: string;
  ariaLabel?: string;
  testId?: string;
}

export function Select({
  value,
  onChange,
  options,
  className,
  panelClassName,
  disabled,
  placeholder,
  title,
  ariaLabel,
  testId,
}: SelectProps) {
  const [open, setOpen] = React.useState(false);
  const [flip, setFlip] = React.useState(false);
  // 键盘高亮下标（含禁用项的原始下标；-1 = 未高亮）
  const [highlight, setHighlight] = React.useState(-1);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  // aria 关联 id（combobox → listbox → option 链）
  const idBase = React.useId();
  const panelId = `${idBase}-listbox`;

  const selected = options.find((o) => o.value === value);
  const enabledIdx = React.useMemo(
    () => options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0),
    [options]
  );

  // 弹出方向：下方放不下且上方放得下则向上翻转（in-place 无 Portal，只能就近）。
  // openPanel 时判定一次；面板开启期间随 resize/scroll 重算（就近跟随视口）。
  const computeFlip = React.useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom;
    setFlip(below < PANEL_MAX_H && rect.top > below);
  }, []);

  const openPanel = React.useCallback(() => {
    computeFlip();
    // 打开时高亮当前选中项（无选中则首项）
    const cur = enabledIdx.indexOf(
      options.findIndex((o) => o.value === value)
    );
    setHighlight(cur >= 0 ? enabledIdx[cur] : (enabledIdx[0] ?? -1));
    setOpen(true);
  }, [computeFlip, enabledIdx, options, value]);

  // 点击外部关闭（mousedown：拖选文本等场景先于 click 判定）
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Escape 关闭：经 overlayDismiss 挂 window 捕获层（早于 Radix DismissableLayer
  // 的 document 捕获），嵌入外层 Radix overlay 时只关自己、不连坐宿主。
  React.useEffect(() => {
    if (!open) return;
    return attachOverlayEsc(() => setOpen(false));
  }, [open]);

  // 面板开启期间的视口变化跟随（翻转方向重算）；scroll 用捕获以覆盖任意滚动容器
  React.useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", computeFlip);
    window.addEventListener("scroll", computeFlip, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", computeFlip);
      window.removeEventListener("scroll", computeFlip, { capture: true });
    };
  }, [open, computeFlip]);

  // 高亮项就近滚动进可视区（scrollIntoView 可选调用：jsdom 等非布局环境未实现）
  React.useEffect(() => {
    if (!open || highlight < 0) return;
    const el = panelRef.current?.querySelector(`[data-index="${highlight}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [open, highlight]);

  const commit = (v: string) => {
    onChange(v);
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
      // 关闭态：方向键/Enter/空格均可拉起（原生 select 惯例）
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openPanel();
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
      const opt = options[highlight];
      if (opt && !opt.disabled) commit(opt.value);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`relative inline-flex ${className ?? ""}`}
      // 焦点移出组件（Tab 键走人）时收起面板，避免遗留悬空弹层
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-activedescendant={open && highlight >= 0 ? `${panelId}-opt-${highlight}` : undefined}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={onKeyDown}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        data-testid={testId}
        className={`flex w-full h-7 items-center justify-between gap-1.5 rounded-md border border-border bg-card px-2 text-xs text-foreground cursor-pointer hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 disabled:cursor-default transition-colors ${
          open ? "ring-2 ring-ring/50" : ""
        }`}
      >
        <span className="truncate">{selected?.label ?? placeholder ?? ""}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-foreground-faint shrink-0 transition-transform ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden
        />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="listbox"
          className={`absolute z-[var(--z-panel)] w-full max-h-60 overflow-auto rounded-md border border-border bg-card shadow-md py-1 ${
            flip ? "bottom-full mb-1" : "top-full mt-1"
          } ${panelClassName ?? ""}`}
        >
          {options.map((o, i) => (
            <button
              key={o.value}
              id={`${panelId}-opt-${i}`}
              type="button"
              role="option"
              aria-selected={o.value === value}
              data-index={i}
              disabled={o.disabled}
              onClick={() => {
                if (!o.disabled) commit(o.value);
              }}
              onMouseEnter={() => setHighlight(i)}
              className={`flex w-full items-center gap-1.5 px-2 py-1.5 text-xs text-left ${
                o.disabled ? "opacity-40 cursor-default" : "cursor-pointer"
              } ${
                i === highlight
                  ? "bg-brand-soft text-brand-fg"
                  : "text-foreground hover:bg-muted"
              } ${o.value === value ? "font-medium" : ""}`}
            >
              <span className="w-3.5 shrink-0" aria-hidden>
                {o.value === value && <Check className="w-3.5 h-3.5" />}
              </span>
              <span className="truncate">{o.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
