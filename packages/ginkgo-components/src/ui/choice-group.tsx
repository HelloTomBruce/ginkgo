"use client";

/**
 * ChoiceGroup 选项组（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * InteractionSpec 的 choice 控件渲染原语——字符串选项数组驱动的
 * 单选/多选按钮组（chip 形态），选中态走语义 token（亮暗跟随宿主）。
 * 零领域语义：选项即纯文本，语义（哪个是"确认"哪个是"取消"）由消费方解释。
 */
import * as React from "react";
import { cn } from "cn";

/** 选项：纯文本或带图标的对象形态（icon 渲染在文本前，尺寸由调用方类控制） */
export interface ChoiceGroupOption {
  label: React.ReactNode;
  icon?: React.ReactNode;
}

export interface ChoiceGroupProps {
  /** 选项列表（字符串或对象形态；≤6 项，契约上限由消费方 schema 保证） */
  options: Array<string | ChoiceGroupOption>;
  /** 选中值（单选时至多 1 个；多选时为已选集合） */
  value: string[];
  /** 多选模式（缺省单选：点击即替换为该选项） */
  multiple?: boolean;
  /** 选中集合变化回调（含完整新集合，单选点击已选项可取消选中） */
  onChange: (next: string[]) => void;
  disabled?: boolean;
  className?: string;
  /** 无障碍名（选项组语义名） */
  "aria-label"?: string;
}

export function ChoiceGroup({
  options,
  value,
  multiple = false,
  onChange,
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: ChoiceGroupProps) {
  const toggle = (option: string) => {
    if (disabled) return;
    if (multiple) {
      onChange(
        value.includes(option) ? value.filter((v) => v !== option) : [...value, option]
      );
    } else {
      // 单选：点击已选项不取消（confirm 语义场景至少留一个有效选择）
      onChange(value.includes(option) ? value : [option]);
    }
  };

  return (
    <div
      role={multiple ? "group" : "radiogroup"}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      data-slot="choice-group"
      className={cn("flex w-full flex-wrap gap-1.5", className)}
    >
      {options.map((option) => {
        const isObj = typeof option !== "string";
        const label = isObj ? (option as ChoiceGroupOption).label : option;
        const icon = isObj ? (option as ChoiceGroupOption).icon : undefined;
        const checked = value.includes(label as string);
        return (
          <button
            key={label as string}
            type="button"
            role={multiple ? "checkbox" : "radio"}
            aria-checked={checked}
            disabled={disabled}
            data-slot="choice-group-item"
            data-checked={checked || undefined}
            onClick={() => toggle(label as string)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-quick outline-none",
              "border-border bg-card text-foreground-subtle hover:border-border-strong hover:text-foreground",
              "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
              "disabled:cursor-not-allowed disabled:opacity-50",
              "data-checked:border-brand-border data-checked:bg-brand-soft data-checked:text-brand-fg-strong data-checked:hover:border-brand-solid data-checked:hover:text-brand-fg-strong"
            )}
          >
            {icon}
            {label}
          </button>
        );
      })}
    </div>
  );
}
