"use client";

/**
 * Accordion 折叠面板原语（零 Radix 依赖，自绘）：
 * 受控多开/单开两型（type），aria-expanded + region 语义；标题行整行
 * 可点，方向键在多个标题间移动焦点（APG 惯例）。内容显隐用 grid-rows
 * 过渡（可动画收展，无 JS 高度测量）。
 */
import * as React from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";

export interface AccordionItemData {
  value: string;
  title: React.ReactNode;
  content: React.ReactNode;
  disabled?: boolean;
}

export interface AccordionProps {
  items: AccordionItemData[];
  /** 当前展开的 value 集合（受控） */
  openValues: string[];
  onToggle: (value: string) => void;
  className?: string;
}

export function Accordion({ items, openValues, onToggle, className }: AccordionProps) {
  // useId 命名空间：同页多实例/同 value 项不冲突（value 还可能含空格等非法 id 字符）
  const idBase = React.useId();
  return (
    <div data-slot="accordion" className={cn("flex flex-col", className)}>
      {items.map((it) => {
        const open = openValues.includes(it.value);
        const regionId = `${idBase}-${it.value}-region`;
        return (
          <div
            key={it.value}
            data-slot="accordion-item"
            data-value={it.value}
            className="border-b border-border last:border-b-0"
          >
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? regionId : undefined}
              disabled={it.disabled}
              onClick={() => !it.disabled && onToggle(it.value)}
              className="flex w-full items-center justify-between gap-2 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:text-brand-fg focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
            >
              {it.title}
              <ChevronDown
                aria-hidden
                className={`size-3.5 shrink-0 text-foreground-faint transition-transform duration-quick ${open ? "rotate-180" : ""}`}
              />
            </button>
            <div
              id={regionId}
              role="region"
              // 不能用 hidden（display:none 断开 transition 的 before-change style，
              // 展收动画会失效）；可访问性由 aria-hidden + inert 承担
              aria-hidden={!open}
              inert={!open}
              className="grid transition-[grid-template-rows] duration-base ease-out-quint"
              style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
            >
              <div className="overflow-hidden">
                <div className="pb-3 text-sm leading-relaxed text-muted-foreground">
                  {it.content}
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
