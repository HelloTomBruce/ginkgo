import type { EnvCheckItem, EnvCheckReport } from "./types";

/**
 * 环境校验聚合规则（协议层纯函数，零依赖）。
 *
 * 聚合语义与 EnvCheckReport 的文档契约一致：
 * - 任一项 `missing` 且 `required` → `missing_deps`（安装面板红色强提示）；
 * - 否则任一项 `missing`（非 required）或 `degraded` → `degraded`（黄色可继续）；
 * - 全部 `ready` → `ready`。
 *
 * 与 `diffUnacknowledgedPermissions` 同属「纯契约助手住 sdk、底座调用」模式：
 * 安装器（TASK 底座接入）与健康检查委托方共用本函数，避免聚合规则在
 * 两处消费点间漂移。
 */
export function aggregateEnvCheckStatus(
  items: readonly EnvCheckItem[]
): EnvCheckReport["status"] {
  let degraded = false;
  for (const item of items) {
    if (item.status === "missing" && item.required) return "missing_deps";
    if (item.status === "missing" || item.status === "degraded") degraded = true;
  }
  return degraded ? "degraded" : "ready";
}

/**
 * 由逐项探测结果组装完整报告（status 经 aggregateEnvCheckStatus 聚合）。
 * 应用侧 checkEnvironment / 底座安装器均可使用，保证 meta 字段不参与聚合。
 */
export function buildEnvCheckReport(
  items: readonly EnvCheckItem[],
  meta?: EnvCheckReport["meta"]
): EnvCheckReport {
  return { status: aggregateEnvCheckStatus(items), items: [...items], meta };
}
