import { listApps } from "./registry";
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
 * 迁移语义：无声明者返回空串（看板能力整体不可用），消费方短路请求
 * （v0.4.0 起：默认应用与看板宿主分离，不再回落）。
 */
export function resolveArtifactHostAppId(
  apps: AppPackageDefinition[] = listApps()
): string {
  const host = apps.find(
    (app) => appRegistryEnabled(app) && app.client.dashboardToolbar !== undefined
  );
  // 无声明者 = 看板能力整体不可用（返回空串，上层 dashboardsBaseUrl 判空）；
  // 不回落 DEFAULT_APP_ID——默认应用与看板宿主是两个概念（general 无看板能力）
  return host?.manifest.id ?? "";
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
): string | null {
  // 看板宿主 = 声明 `dashboardToolbar` 的启用应用；**无声明 = 看板能力整体
  // 不可用**（返回 null，消费方短路请求）——回落 DEFAULT_APP_ID 是历史包袱
  // （analytics 时代看板宿主与默认应用重合；general 无看板能力，回落会产生
  // 永久 404 噪音，v0.4.0 回归实测）。
  const hostId = resolveArtifactHostAppId(apps);
  if (!hostId) return null;
  return `/api/apps/${hostId}/dashboards`;
}
