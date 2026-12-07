import type { AppDeliverableContract } from "@ginkgolab/app-sdk";

/**
 * 应用交付物契约解析（领域中立机制）：
 * - 静态契约：单应用组合根，行为与历史上完全一致（零回归）；
 * - 按 appId 解析器函数：多应用共享编排——组合根按应用分发各自领域文案；
 * - 缺失/未注入：回落中立缺省文案 + 平台 DSL 证据标记。
 */
export function resolveAppDeliverable(
  deliverable:
    | AppDeliverableContract
    | ((appId: string) => AppDeliverableContract | undefined)
    | undefined,
  appId: string
): {
  evidenceMarkers: string[];
  planModeMarkers: string[];
  toolDescription: string;
  rejectReason: string;
  wrapUpWithArtifact: string;
  wrapUpPlainText: string;
} {
  const d = typeof deliverable === "function" ? deliverable(appId) : deliverable;
  return {
    evidenceMarkers: d?.evidenceMarkers ?? ["```ginkgo"],
    planModeMarkers: d?.planModeMarkers ?? ["PlanReviewCard"],
    toolDescription:
      d?.toolDescription ??
      "显式宣告任务已达成终态并闭环。当所需信息获取完毕、交付物（结论/报告/产物）已就绪时调用。调用此工具表示本轮工作全部结束，无需再发起其他查询。",
    rejectReason:
      d?.rejectReason ??
      "尚未输出任何实质性内容，不能宣告 completed。请先完成正式输出；若确属信息缺失或遇到阻塞，请改用 status=insufficient_data 或 status=blocked。",
    wrapUpWithArtifact:
      d?.wrapUpWithArtifact ??
      "任务已确认闭环。若交付物已输出，严禁重复输出，直接输出一句简要闭环致辞即可自然结束；若尚未输出，请基于已获取的信息完成正式交付。",
    wrapUpPlainText:
      d?.wrapUpPlainText ?? "任务已确认闭环。请直接自然结束当前回复，无需重复输出。",
  };
}

