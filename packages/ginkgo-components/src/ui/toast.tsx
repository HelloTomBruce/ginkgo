"use client";

/**
 * Toast 轻提示体系（领域中立，零 Radix 依赖，插件 IIFE 可用）：
 * - 模块级 pub/sub store：clientTools 等非 React 上下文可直接调用
 *   `toast()` / `toast.success()` / `toast.error()` / `toast.info()`；
 * - `<Toaster/>` 渲染层经 useSyncExternalStore 订阅 store，挂载一次于
 *   宿主组合根（原宿主 src/lib/toast.ts + src/components/Toaster.tsx
 *   的实现下沉统一维护，宿主与应用包不得自持拷贝）；
 * - 三态配色走语义 token（success/danger/info soft 族，亮暗自适应）；
 * - 消隐计时常量是 JS setTimeout，不受动效分级约束（该守卫拦的是
 *   `duration-<数字>` CSS 类）；入场动画用 animate-surface-appear；
 * - 可达性：容器 aria-live="polite"，条目 role="status"；关闭按钮
 *   文案由宿主经 dismissLabel 注入（i18n 归宿主，包内不持词条）。
 */
import * as React from "react";
import { useSyncExternalStore } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

type Listener = () => void;

let toasts: ToastItem[] = [];
const listeners = new Set<Listener>();
let seq = 0;
/** 每条目自动消隐定时器（手动关闭时撤销，避免到点空 emit 一次无谓重渲） */
const timers = new Map<number, ReturnType<typeof setTimeout>>();
/** 同屏条目上限：异常循环调用时不无限堆叠（超出挤掉最旧的） */
const MAX_TOASTS = 5;

const TOAST_DURATION_MS = 3000;

function emit() {
  for (const l of listeners) l();
}

export function toast(message: string, kind: ToastKind = "info"): void {
  const item: ToastItem = { id: ++seq, kind, message };
  toasts = toasts.length >= MAX_TOASTS ? [...toasts.slice(-(MAX_TOASTS - 1)), item] : [...toasts, item];
  emit();
  timers.set(
    item.id,
    setTimeout(() => {
      timers.delete(item.id);
      dismissToast(item.id);
    }, TOAST_DURATION_MS)
  );
}

toast.success = (message: string) => toast(message, "success");
toast.error = (message: string) => toast(message, "error");
toast.info = (message: string) => toast(message, "info");

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToastsSnapshot(): ToastItem[] {
  return toasts;
}

/** SSR 用快照（useSyncExternalStore 第三参必需；引用恒定避免无限重渲） */
const EMPTY_TOASTS: ToastItem[] = [];
export function getToastsServerSnapshot(): ToastItem[] {
  return EMPTY_TOASTS;
}

const KIND_STYLE: Record<ToastKind, string> = {
  success: "bg-success-soft border-success-border text-success-fg-strong",
  error: "bg-danger-soft border-danger-border text-danger-fg-strong",
  info: "bg-info-soft border-info-border text-info-fg-strong",
};

const KIND_ICON: Record<ToastKind, React.ReactNode> = {
  success: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
  error: <AlertCircle className="w-3.5 h-3.5 shrink-0" />,
  info: <Info className="w-3.5 h-3.5 shrink-0" />,
};

export interface ToasterProps {
  /** 关闭按钮的 aria-label / hover 提示文案（i18n 由宿主注入） */
  dismissLabel?: string;
}

/**
 * 全局 toast 渲染层：宿主组合根挂载一次，订阅本模块 store。
 * 无条目时不渲染任何 DOM（含 aria-live 容器）。
 */
export function Toaster({ dismissLabel = "关闭" }: ToasterProps) {
  const items = useSyncExternalStore(
    subscribeToasts,
    getToastsSnapshot,
    getToastsServerSnapshot
  );

  // 常驻 live region：容器恒渲染（无条目时为空），首条 toast 插入时
  // 读屏器才能可靠播报（live region 与内容同帧插入时部分读屏器不播报）
  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-[var(--z-toast)] flex flex-col gap-2 max-w-sm"
    >
      {items.map((t) => (
        <div
          key={t.id}
          role="status"
          data-testid={`toast-${t.id}`}
          className={`flex items-start gap-2 px-3 py-2.5 rounded-xl border text-xs shadow-lg animate-surface-appear ${KIND_STYLE[t.kind]}`}
        >
          {KIND_ICON[t.kind]}
          <span className="flex-1 leading-relaxed">{t.message}</span>
          <button
            onClick={() => dismissToast(t.id)}
            aria-label={dismissLabel}
            title={dismissLabel}
            className="shrink-0 opacity-60 hover:opacity-100 transition-opacity"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
