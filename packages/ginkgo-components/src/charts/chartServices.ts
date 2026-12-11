/**
 * 图表服务端点注入（组件包不感知宿主路由）。
 *
 * 历史缺陷：`SpecChart` 的筛选联动物化端点曾把 `/api/dashboards/preview-query`
 * 写死为默认值——该命名空间随 analytics REST 面迁入应用 `httpHandlers` 后被
 * 删除，组件却继续向死端点 POST 并静默 catch（筛选"没反应"）。
 *
 * 因此组件包**不再内置任何端点**：端点由承载方（宿主 / 应用 client-runtime）
 * 在启动时注入；未注入时筛选联动整体禁用（不发请求、开发态留一次告警），
 * 绝不去猜一个可能 404 的路径。
 */
let previewQueryUrl: string | null = null;
let warnedNotConfigured = false;

/** 注入联动物化端点（传 null 关闭）。宿主/应用在启动时各注入自己那份实例。 */
export function setPreviewQueryUrl(url: string | null): void {
  previewQueryUrl = url && url.trim().length > 0 ? url : null;
}

/** 当前注入的端点（未注入为 null） */
export function getPreviewQueryUrl(): string | null {
  return previewQueryUrl;
}

/**
 * 取端点；未注入时开发态告警一次并返回 null（调用方据此跳过联动）。
 * 生产态不刷日志：这是"承载方未接线"的装配问题，不属于用户可见错误。
 */
export function resolvePreviewQueryUrl(): string | null {
  if (previewQueryUrl) return previewQueryUrl;
  if (!warnedNotConfigured && process.env.NODE_ENV !== "production") {
    warnedNotConfigured = true;
    console.warn(
      "[charts] 未注入筛选联动物化端点（setPreviewQueryUrl）——筛选联动已禁用；" +
        "宿主/应用 client-runtime 应在启动时注入。"
    );
  }
  return null;
}

/** 测试用：重置注入与告警状态 */
export function resetChartServicesForTesting(): void {
  previewQueryUrl = null;
  warnedNotConfigured = false;
}
