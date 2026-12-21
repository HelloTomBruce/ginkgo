import { useSyncExternalStore } from "react";
import type { AppMessageExtensions } from "@ginkgolab/app-sdk";
import { getLocale, getOutputLocale, subscribeLocale } from "@/i18n";

/**
 * planConfirm 触发短语解析（评审 D1，输出语言轴）。
 *
 * **解析语义**：patterns 匹配的是模型输出文本（跟随 AI 输出语言轴）——
 * `patternsByOutputLocale[输出语言] ?? patterns ?? []`，空数组 = 显式关闭
 * 该语言匹配（`??` nullish 语义，区别于回落）。
 */
export function resolvePlanConfirmPatterns(
  planConfirm: AppMessageExtensions["planConfirm"]
): string[] {
  if (!planConfirm) return [];
  const outputLocale = getOutputLocale() ?? getLocale();
  return (
    planConfirm.patternsByOutputLocale?.[outputLocale] ??
    planConfirm.patterns ??
    []
  );
}

/**
 * 响应式 hook（评审 R1）：在 MessageItem 内调用——**双轴任一切换**
 * （UI locale 或 outputLocale）都会触发重渲染并重新解析，修「渲染期读
 * localStorage 无订阅」的静默失效。快照为 join 后字符串（useSyncExternalStore
 * 按值比较，未变化时不重渲染）。
 */
export function usePlanConfirmPatterns(
  planConfirm: AppMessageExtensions["planConfirm"]
): string[] {
  const snapshot = useSyncExternalStore(
    subscribeLocale,
    () => resolvePlanConfirmPatterns(planConfirm).join("\u0000"),
    () => ""
  );
  return snapshot ? snapshot.split("\u0000") : [];
}
