"use client";

/**
 * AlertDialog 确认对话框（领域中立，基于 Radix dialog 复合——宿主形态）：
 * 删除/不可逆操作的确认场景。复合件只做「排印 + 动作编排」：
 * - 标题 + 描述 + 取消/确认动作一键成型，调用方给 onConfirm 即可；
 * - 焦点管理：打开时焦点落在「取消」（APG 惯例——初始焦点给破坏性
 *   最小的动作），经 onOpenAutoFocus preventDefault 显式指定，行为确定；
 * - 确认键 tone="danger" 时走 danger-solid 实心底（配 *-on-solid 文字，
 *   对比度由 theme-contrast 守卫兜底），普通场景走 brand 主按钮；
 * - busy：确认进行中禁用按钮并标记 aria-busy，防重复提交；
 * - 关闭权在调用方：确认后是否关窗由消费侧 onOpenChange 决定
 *   （便于失败时留在弹窗内展示错误）。
 */
import * as React from "react";
import { cn } from "cn";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

export interface AlertDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** 确认按钮文案（默认「确认」；i18n 由调用方注入） */
  confirmLabel?: string;
  /** 取消按钮文案（默认「取消」） */
  cancelLabel?: string;
  /** 确认键语义：default = 品牌主按钮；danger = danger 实心底 */
  tone?: "default" | "danger";
  /** 点击确认（不自动关窗——关闭由调用方经 onOpenChange 控制） */
  onConfirm: () => void;
  /** 确认进行中：按钮禁用 + aria-busy */
  busy?: boolean;
  /** 确认按钮的 data-testid（回归测试定位用） */
  confirmTestId?: string;
  /** 标题/描述之外的自定义内容（如错误提示行） */
  children?: React.ReactNode;
  className?: string;
}

export function AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  tone = "default",
  onConfirm,
  busy,
  confirmTestId,
  children,
  className,
}: AlertDialogProps) {
  const cancelRef = React.useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={className}
        onOpenAutoFocus={(e) => {
          // 初始焦点给「取消」：不可逆操作的确认弹窗，回车误触应落在安全侧
          e.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description != null && (
            <DialogDescription>{description}</DialogDescription>
          )}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button
            ref={cancelRef}
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
            data-testid={confirmTestId}
            className={cn(
              tone === "danger" &&
                "bg-danger-solid text-danger-on-solid hover:bg-danger-solid-hover focus-visible:border-danger-fg/40 focus-visible:ring-danger-fg/20"
            )}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
