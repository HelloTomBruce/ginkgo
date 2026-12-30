"use client";

/**
 * DatePicker 日期选择（领域中立，零运行时依赖，自绘弹层）：
 * 不用原生 <input type="date">——弹层由浏览器接管，外观与设计语言割裂且
 * 无法主题化；也不用 Radix DatePicker（无此包且会引入 Portal 依赖）。实现为
 * 受控触发按钮 + in-place 月历面板（无 Portal，弹出方向按视口自动翻转）：
 * - **i18n 经 Intl 原生驱动**：月标题/星期表头/触发器日期文案全部由
 *   Intl.DateTimeFormat 按 `locale` 生成（不内置任何语言字符串）；周起始日
 *   优先读 Intl.Locale#weekInfo.firstDay，不可用时按 locale 分区回退
 *   （zh/de/fr 等周一起始，en-US 等周日起始）；
 * - min/max 边界日期禁选（含端点可选）；点击外部 / Escape 关闭（Escape 经
 *   overlayDismiss 挂 window 捕获层，可安全嵌入外层 Radix overlay 不连坐）；
 * - 颜色全部走主题 token，亮暗跟随宿主；日期值恒为 "YYYY-MM-DD" 字符串。
 */
import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "cn";
import { attachOverlayEsc } from "./overlayDismiss";

export interface DatePickerProps {
  /** 受控值："YYYY-MM-DD"；空串 = 未选择 */
  value: string;
  onChange: (next: string) => void;
  /** ISO 日期下限（含端点可选） */
  min?: string;
  /** ISO 日期上限（含端点可选） */
  max?: string;
  disabled?: boolean;
  /** 未选择时触发器占位文案 */
  placeholder?: string;
  /** BCP-47；缺省 navigator.language（SSR 回退 zh-CN，宿主应显式传入） */
  locale?: string;
  className?: string;
  ariaLabel?: string;
  testId?: string;
}

/** "YYYY-MM-DD" → 当地零时 Date（避免 UTC 偏移导致日期偏一天） */
function parseDay(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 周起始日（0=周日）：Intl.Locale#weekInfo 优先，分区回退 */
function weekStartOf(locale: string): number {
  try {
    const wi = (new Intl.Locale(locale) as unknown as { weekInfo?: { firstDay?: number } })
      .weekInfo;
    if (wi && typeof wi.firstDay === "number") {
      // weekInfo.firstDay: 1=周一 … 7=周日；转换为 getDay 语义（0=周日）
      return wi.firstDay === 7 ? 0 : wi.firstDay % 7;
    }
  } catch {
    // Intl.Locale 构造失败（非法 locale）走分区回退
  }
  // 分区回退：美式英语周日起始，其余（zh/de/fr…）周一起始
  return /^en-(US|CA)/i.test(locale) ? 0 : 1;
}

/** 面板最大高度近似值（px）：5~6 周网格 + 头部，翻转判定用 */
const PANEL_MAX_H = 320;

export function DatePicker({
  value,
  onChange,
  min,
  max,
  disabled = false,
  placeholder,
  locale,
  className,
  ariaLabel,
  testId,
}: DatePickerProps) {
  const resolvedLocale = locale ?? (typeof navigator !== "undefined" ? navigator.language : "zh-CN");
  const fmtTitle = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { year: "numeric", month: "long" }),
    [resolvedLocale]
  );
  const fmtTrigger = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { year: "numeric", month: "short", day: "numeric" }),
    [resolvedLocale]
  );
  const fmtWeekday = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { weekday: "short" }),
    [resolvedLocale]
  );
  const fmtDayAria = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { year: "numeric", month: "long", day: "numeric", weekday: "long" }),
    [resolvedLocale]
  );

  const [open, setOpen] = React.useState(false);
  const [flip, setFlip] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);

  const selected = parseDay(value);
  // 注意：state 初始化禁止读时钟（Next prerender 守卫——`new Date()` 在 SSR 期
  // 不稳定）。无选择时以 0 占位，真实时钟只在 openPanel（事件处理器）里对齐视图。
  const [viewYear, setViewYear] = React.useState(() => selected?.getFullYear() ?? 0);
  const [viewMonth, setViewMonth] = React.useState(() => selected?.getMonth() ?? 0);

  const minDate = React.useMemo(() => (min ? parseDay(min) : null), [min]);
  const maxDate = React.useMemo(() => (max ? parseDay(max) : null), [max]);
  const isDisabledDay = React.useCallback(
    (d: Date) => (minDate ? d < minDate : false) || (maxDate ? d > maxDate : false),
    [minDate, maxDate]
  );

  // 周表头：以一个确定的周日起锚定一周，按周起始日旋转
  const weekHeader = React.useMemo(() => {
    const start = weekStartOf(resolvedLocale);
    const anchor = new Date(2024, 0, 7 + start); // 2024-01-07 是周日
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(anchor);
      d.setDate(anchor.getDate() + i);
      return fmtWeekday.format(d);
    });
  }, [resolvedLocale, fmtWeekday]);

  // 月网格：当月天数 + 首日按周起始的空位
  const monthGrid = React.useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const lead = (first.getDay() - weekStartOf(resolvedLocale) + 7) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ iso: string; day: number; aria: string; disabled: boolean } | null> = [];
    for (let i = 0; i < lead; i++) cells.push(null);
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(viewYear, viewMonth, day);
      cells.push({ iso: toIso(d), day, aria: fmtDayAria.format(d), disabled: isDisabledDay(d) });
    }
    return cells;
  }, [viewYear, viewMonth, resolvedLocale, isDisabledDay, fmtDayAria]);

  // 月份导航（统一在一条路径里算年月，避免双 setState 联动错位）
  const gotoMonth = React.useCallback((delta: number) => {
    setViewMonth((m) => {
      const t = m + delta;
      if (t < 0) {
        setViewYear((y) => y - 1);
        return 11;
      }
      if (t > 11) {
        setViewYear((y) => y + 1);
        return 0;
      }
      return t;
    });
  }, []);

  // 视图层级：day 日历 ← 点标题上钻 month 月选 ← 点年份上钻 year 年选；
  // 选中月/年后逐级回落，效率优先（跨年/跨月选择不再逐月点箭头）。
  const [viewMode, setViewMode] = React.useState<"day" | "month" | "year">("day");
  const [decadeBase, setDecadeBase] = React.useState(() => Math.floor((selected?.getFullYear() ?? 0) / 12) * 12);

  const fmtMonthShort = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { month: "short" }),
    [resolvedLocale]
  );
  const fmtYear = React.useMemo(
    () => new Intl.DateTimeFormat(resolvedLocale, { year: "numeric" }),
    [resolvedLocale]
  );
  const monthNames = React.useMemo(
    () => Array.from({ length: 12 }, (_, m) => fmtMonthShort.format(new Date(viewYear, m, 1))),
    [viewYear, fmtMonthShort]
  );

  /** 月份整体是否可选：月末 ≥ min 且月初 ≤ max（与日格 isDisabledDay 同口径） */
  const isMonthDisabled = React.useCallback(
    (m: number) => {
      const first = new Date(viewYear, m, 1);
      const last = new Date(viewYear, m + 1, 0);
      return (minDate ? last < minDate : false) || (maxDate ? first > maxDate : false);
    },
    [viewYear, minDate, maxDate]
  );
  const isYearDisabled = React.useCallback(
    (y: number) => (maxDate ? y > maxDate.getFullYear() : false) || (minDate ? y < minDate.getFullYear() : false),
    [minDate, maxDate]
  );

  const pickMonth = (m: number) => {
    setViewMonth(m);
    setViewMode("day");
  };
  const pickYear = (y: number) => {
    setViewYear(y);
    setViewMode("month");
  };
  const gotoDecade = (delta: number) => setDecadeBase((b) => b + delta * 12);

  const computeFlip = React.useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom;
    setFlip(below < PANEL_MAX_H && rect.top > below);
  }, []);

  const openPanel = React.useCallback(() => {
    if (disabled) return;
    computeFlip();
    // 打开时视图对齐已选日期（无选择则对齐当月）
    const base = selected ?? new Date();
    setViewYear(base.getFullYear());
    setViewMonth(base.getMonth());
    setDecadeBase(Math.floor(base.getFullYear() / 12) * 12);
    setViewMode("day");
    setOpen(true);
  }, [computeFlip, disabled, selected]);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    return attachOverlayEsc(() => setOpen(false));
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", computeFlip);
    window.addEventListener("scroll", computeFlip, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", computeFlip);
      window.removeEventListener("scroll", computeFlip, { capture: true });
    };
  }, [open, computeFlip]);

  const pick = (iso: string) => {
    onChange(iso);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className={cn("relative inline-flex w-full", className)}>
      <button
        type="button"
        data-slot="date-picker-trigger"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open || undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        className={cn(
          "flex h-8 w-full items-center justify-between gap-1.5 rounded-md border border-input bg-card px-2.5 text-sm text-foreground shadow-xs transition-colors duration-quick outline-none",
          "hover:border-border-strong focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "disabled:cursor-not-allowed disabled:opacity-50",
          !value && "text-foreground-faint"
        )}
      >
        <span className="truncate">
          {value && selected ? fmtTrigger.format(selected) : (placeholder ?? "")}
        </span>
        <ChevronRight
          className={cn("h-3.5 w-3.5 shrink-0 text-foreground-faint transition-transform duration-quick", open && "rotate-90")}
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={ariaLabel}
          data-slot="date-picker-panel"
          className={cn(
            "absolute z-[var(--z-panel)] rounded-lg border border-border bg-popover p-2 shadow-lg",
            flip ? "bottom-full mb-1" : "top-full mt-1",
            "w-[17rem]"
          )}
        >
          <div className="mb-1 flex items-center justify-between">
            <button
              type="button"
              aria-label="prev"
              data-testid="date-picker-prev"
              onClick={() =>
                viewMode === "day" ? gotoMonth(-1) : viewMode === "month" ? gotoMonth(-12) : gotoDecade(-1)
              }
              className="rounded-md p-1 text-foreground-subtle transition-colors duration-quick hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            {viewMode === "day" ? (
              <button
                type="button"
                data-testid="date-picker-title"
                aria-label="选择月份"
                onClick={() => setViewMode("month")}
                className="rounded-md px-2 py-0.5 text-xs font-medium text-foreground transition-colors duration-quick hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {fmtTitle.format(new Date(viewYear, viewMonth, 1))}
              </button>
            ) : viewMode === "month" ? (
              <button
                type="button"
                data-testid="date-picker-title"
                aria-label="选择年份"
                onClick={() => {
                  setDecadeBase(Math.floor(viewYear / 12) * 12);
                  setViewMode("year");
                }}
                className="rounded-md px-2 py-0.5 text-xs font-medium text-foreground transition-colors duration-quick hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {fmtYear.format(new Date(viewYear, 0, 1))}
              </button>
            ) : (
              <span data-testid="date-picker-title" className="px-2 py-0.5 text-xs font-medium text-foreground">
                {decadeBase} – {decadeBase + 11}
              </span>
            )}
            <button
              type="button"
              aria-label="next"
              data-testid="date-picker-next"
              onClick={() =>
                viewMode === "day" ? gotoMonth(1) : viewMode === "month" ? gotoMonth(12) : gotoDecade(1)
              }
              className="rounded-md p-1 text-foreground-subtle transition-colors duration-quick hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {viewMode === "month" ? (
            <div className="grid grid-cols-3 gap-1" role="listbox" aria-label="选择月份">
              {monthNames.map((label, m) => {
                const disabled = isMonthDisabled(m);
                const checked = m === viewMonth;
                return (
                  <button
                    key={label + m}
                    type="button"
                    role="option"
                    aria-selected={checked || undefined}
                    disabled={disabled}
                    data-checked={checked || undefined}
                    onClick={() => pickMonth(m)}
                    className={cn(
                      "rounded-md py-1.5 text-center text-xs transition-colors duration-quick outline-none",
                      "text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                      "disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
                      "data-checked:bg-brand-solid data-checked:font-medium data-checked:text-primary-foreground data-checked:hover:bg-brand-solid"
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : viewMode === "year" ? (
            <div className="grid grid-cols-3 gap-1" role="listbox" aria-label="选择年份">
              {Array.from({ length: 12 }, (_, i) => decadeBase + i).map((y) => {
                const disabled = isYearDisabled(y);
                return (
                  <button
                    key={y}
                    type="button"
                    role="option"
                    aria-selected={y === viewYear || undefined}
                    disabled={disabled}
                    data-checked={y === viewYear || undefined}
                    onClick={() => pickYear(y)}
                    className={cn(
                      "rounded-md py-1.5 text-center text-xs transition-colors duration-quick outline-none",
                      "text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                      "disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
                      "data-checked:bg-brand-solid data-checked:font-medium data-checked:text-primary-foreground data-checked:hover:bg-brand-solid"
                    )}
                  >
                    {y}
                  </button>
                );
              })}
            </div>
          ) : (
          <div className="grid grid-cols-7 gap-0.5" role="grid">
            {weekHeader.map((label, i) => (
              <span
                key={`wh-${i}`}
                className="py-0.5 text-center text-2xs font-medium text-foreground-faint"
              >
                {label}
              </span>
            ))}
            {monthGrid.map((cell, i) =>
              cell === null ? (
                <span key={`lead-${i}`} />
              ) : (
                <button
                  key={cell.iso}
                  type="button"
                  role="gridcell"
                  aria-selected={cell.iso === value || undefined}
                  aria-disabled={cell.disabled || undefined}
                  aria-label={cell.aria}
                  disabled={cell.disabled}
                  data-checked={cell.iso === value || undefined}
                  onClick={() => pick(cell.iso)}
                  className={cn(
                    "rounded-md py-1 text-center text-xs transition-colors duration-quick outline-none",
                    "text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                    "disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
                    "data-checked:bg-brand-solid data-checked:font-medium data-checked:text-primary-foreground data-checked:hover:bg-brand-solid"
                  )}
                >
                  {cell.day}
                </button>
              )
            )}
          </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
