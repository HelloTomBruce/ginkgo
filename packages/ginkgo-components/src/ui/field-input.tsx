"use client";

/**
 * FieldInput 字段输入（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * InteractionSpec 的 text/textarea/password 控件统一渲染原语——label + 输入体
 * 的受控组合。password 型输入遮蔽；必填校验只做 required 空值检查（前端
 * 级别，深度校验归消费方）。错误态经 aria-invalid 驱动（复用 Input 的
 * danger 边框/焦点环）。
 */
import * as React from "react";
import { cn } from "cn";
import { Input } from "./input";
import { Textarea } from "./textarea";
import { DatePicker } from "./date-picker";

export type FieldType = "text" | "textarea" | "password" | "date" | "number";

export interface FieldInputProps {
  /** 字段标识（回填 values 的键；透传给 input 的 name） */
  name: string;
  label: string;
  type?: FieldType;
  placeholder?: string;
  required?: boolean;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** 外部校验错误（覆盖内置 required 空值错误展示） */
  error?: string;
  className?: string;
  /** number/date 型边界（date 为 ISO 日期、number 透传 input 原生语义） */
  min?: string | number;
  max?: string | number;
  /** number 型步进（缺省 1） */
  step?: number;
  /** date 型月历 locale（BCP-47；由消费方传入，组件不内置语言字符串） */
  locale?: string;
  /** datalist 关联（自动补全候选项；透传 input 原生 list 语义） */
  list?: string;
}

/** 内置 required 空值错误 i18n 缺省文案（消费方可经 error 覆盖） */
const REQUIRED_HINT = "此项为必填";

export function FieldInput({
  name,
  label,
  type = "text",
  placeholder,
  required = true,
  value,
  onChange,
  disabled = false,
  error,
  className,
  min,
  max,
  step,
  locale,
  list,
}: FieldInputProps) {
  const [touched, setTouched] = React.useState(false);
  const emptyInvalid = required && touched && value.trim() === "";
  const invalid = Boolean(error) || emptyInvalid;

  return (
    <div
      data-slot="field-input"
      data-invalid={invalid || undefined}
      className={cn("flex w-full flex-col gap-1", className)}
    >
      <label htmlFor={`field-${name}`} className="text-xs font-medium text-foreground-subtle">
        {label}
        {required ? <span aria-hidden="true" className="ml-0.5 text-danger-fg">*</span> : null}
      </label>
      {type === "textarea" ? (
        <Textarea
          id={`field-${name}`}
          name={name}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          required={required}
          aria-invalid={invalid || undefined}
          rows={3}
          onBlur={() => setTouched(true)}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : type === "date" ? (
        <DatePicker
          value={value}
          onChange={onChange}
          min={typeof min === "string" ? min : undefined}
          max={typeof max === "string" ? max : undefined}
          disabled={disabled}
          placeholder={placeholder}
          locale={locale}
          ariaLabel={label}
          testId={`field-${name}-date`}
        />
      ) : (
        <Input
          id={`field-${name}`}
          name={name}
          type={type === "password" ? "password" : type === "number" ? "number" : "text"}
          min={min}
          max={max}
          step={type === "number" ? (step ?? 1) : undefined}
          list={list}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          required={required}
          autoComplete={type === "password" ? "off" : undefined}
          aria-invalid={invalid || undefined}
          onBlur={() => setTouched(true)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {invalid ? (
        <p role="alert" data-slot="field-input-error" className="text-2xs text-danger-fg">
          {error ?? REQUIRED_HINT}
        </p>
      ) : null}
    </div>
  );
}
