import { DEFAULT_APP_ID, listApps } from "./registry";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * 产物域 REST 宿主解析（**声明驱动，零 appId 字面量**）。
 *
 * 背景：看板收藏/物化/模板/刷新等看板产物 REST 面在 Phase 5 迁入应用自治的
 * `httpHandlers` 接缝（`/api/apps/<hostAppId>/dashboards/**`），宿主 UI 需要
 * 知道"谁托管这条 API"。旧实现直接在 fetch 里写死 "analytics"，等于把
 * Phase 4 消灭的 appId 耦合从分支搬进了 URL。
 *
 * 判定规则（应用声明的数据，非名称匹配）：**声明了消息内看板工具条
 * （`dashboardToolbar`）的应用即看板产物宿主**——工具条的存在本身就代表
 * "本应用拥有看板产物域"。多个声明时取注册顺序第一个启用者；无声明时回落
 * `DEFAULT_APP_ID`（保证宿主在空/异常注册表下仍有确定行为）。
 */
export function resolveArtifactHostAppId(
  apps: AppPackageDefinition[] = listApps()
): string {
  const host = apps.find(
    (app) => appRegistryEnabled(app) && app.client.dashboardToolbar !== undefined
  );
  return host?.manifest.id ?? DEFAULT_APP_ID;
}

/** 应用启用态（注册表 list() 只返回启用项；显式判空避免自定义列表误用） */
function appRegistryEnabled(app: AppPackageDefinition): boolean {
  return app.manifest.id.length > 0;
}

/**
 * 看板产物 REST 基址（相对路径）。宿主所有看板请求与图表筛选联动物化端点
 * 统一经此拼装，避免出现第二个 base 字符串。
 */
export function dashboardsBaseUrl(
  apps?: AppPackageDefinition[]
): string {
  return `/api/apps/${resolveArtifactHostAppId(apps)}/dashboards`;
}
