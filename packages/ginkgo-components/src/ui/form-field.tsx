"use client";

/**
 * FormField 表单字段包装槽（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * label + 控件 + 描述/错误文案的统一排印。契约：
 * - 控件经 children 传入（input/textarea/select/switch 均可）——必须是
 *   单个控件元素（Fragment/多元素时 aria 注入静默跳过，label 不关联）；
 * - `error` 存在时：错误文案接管辅助行（role="alert" 播报），并向唯一
 *   控件子元素自动注入 aria-invalid + aria-describedby——消费侧无需
 *   手动对齐 id；控件不是单个合法 ReactElement 时回退为仅文案呈现；
 * - `required` 只在 label 后加视觉星号（aria-hidden），必填语义由控件
 *   自身的 required/aria-required 承载，避免读屏器重复播报。
 */
import * as React from "react";
import { cn } from "cn";

export interface FormFieldProps {
  /** 字段标签；缺省则不渲染 label 行 */
  label?: React.ReactNode;
  /** 辅助说明（error 存在时被错误文案接管） */
  description?: React.ReactNode;
  /** 错误文案；存在即进入错误态并注入 aria-invalid/aria-describedby */
  error?: React.ReactNode;
  /** label 后展示必填星号（纯视觉） */
  required?: boolean;
  /** 覆盖自动生成的关联 id（label htmlFor / aria-describedby 的锚点） */
  id?: string;
  className?: string;
  children: React.ReactNode;
}

export function FormField({
  label,
  description,
  error,
  required,
  id,
  className,
  children,
}: FormFieldProps) {
  const autoId = React.useId();
  const fieldId = id ?? autoId;
  const messageId = `${fieldId}-message`;
  const hasError = error != null && error !== false;

  // 向唯一控件子元素注入 id / aria-invalid / aria-describedby；
  // 控件自身已声明 id 时尊重之（label htmlFor 以控件实际 id 为准）
  let control = children;
  let controlId = fieldId;
  if (React.isValidElement(children)) {
    const childProps = children.props as {
      id?: string;
      "aria-invalid"?: boolean | "true" | "false";
      "aria-describedby"?: string;
    };
    controlId = childProps.id ?? fieldId;
    control = React.cloneElement(children, {
      id: controlId,
      "aria-invalid": hasError ? true : childProps["aria-invalid"],
      "aria-describedby":
        hasError || description
          ? [messageId, childProps["aria-describedby"]].filter(Boolean).join(" ")
          : childProps["aria-describedby"],
    } as Partial<typeof childProps>);
  }

  return (
    <div data-slot="form-field" className={cn("flex flex-col gap-1.5", className)}>
      {label != null && (
        <label
          htmlFor={controlId}
          className="text-xs font-medium text-foreground-subtle select-none"
        >
          {label}
          {required && (
            <span aria-hidden className="ml-0.5 text-danger-fg">
              *
            </span>
          )}
        </label>
      )}
      {control}
      {hasError ? (
        <p id={messageId} role="alert" className="text-xs text-danger-fg">
          {error}
        </p>
      ) : description != null ? (
        <p id={messageId} className="text-xs text-foreground-faint">
          {description}
        </p>
      ) : null}
    </div>
  );
}
