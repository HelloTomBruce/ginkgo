"use client";

/**
 * Alert 页内常驻提示条（领域中立，纯展示，零 Radix 依赖）：
 * 与 toast 的分工——toast 是瞬时反馈（自动消隐），alert 是常驻状态
 * 说明（用户关闭或条件解除）。四态全走同族 soft/border/fg token：
 * info 仅限纯信息提示（色彩角色分工），danger 用于错误/危险警示。
 */
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Info, CheckCircle2, AlertTriangle, AlertCircle, X } from "lucide-react";

const alertVariants = cva(
  "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      tone: {
        info: "border-info-border bg-info-soft text-info-fg-strong",
        success: "border-success-border bg-success-soft text-success-fg-strong",
        warning: "border-warning-border bg-warning-soft text-warning-fg-strong",
        danger: "border-danger-border bg-danger-soft text-danger-fg-strong",
      },
    },
    defaultVariants: {
      tone: "info",
    },
  }
);

const TONE_ICON: Record<NonNullable<VariantProps<typeof alertVariants>["tone"]>, React.ReactNode> = {
  info: <Info />,
  success: <CheckCircle2 />,
  warning: <AlertTriangle />,
  danger: <AlertCircle />,
};

export interface AlertProps
  extends Omit<React.ComponentProps<"div">, "title">,
    VariantProps<typeof alertVariants> {
  /** 警示级别（读屏器播报策略）：danger/warning 用 role=alert 立即播报 */
  tone?: "info" | "success" | "warning" | "danger";
  /** 加粗标题行（与原生 title 属性无关，已从基类 Omit） */
  title?: React.ReactNode;
  /** 关闭按钮回调；不传则不渲染关闭钮 */
  onDismiss?: () => void;
  /** 关闭按钮 aria-label（i18n 归调用方） */
  dismissLabel?: string;
}

function Alert({
  className,
  tone = "info",
  title,
  children,
  onDismiss,
  dismissLabel = "关闭",
  ...props
}: AlertProps) {
  const urgent = tone === "danger" || tone === "warning";
  return (
    <div
      role={urgent ? "alert" : "status"}
      data-slot="alert"
      data-tone={tone}
      className={cn(alertVariants({ tone, className }))}
      {...props}
    >
      {TONE_ICON[tone]}
      <div className="flex-1 leading-relaxed">
        {title != null && <div className="font-medium">{title}</div>}
        {children}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="shrink-0 opacity-60 transition-opacity hover:opacity-100"
        >
          <X className="size-3!" />
        </button>
      )}
    </div>
  );
}

export { Alert, alertVariants };
