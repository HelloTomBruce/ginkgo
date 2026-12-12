"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { appRegistry, DEFAULT_APP_ID } from "@/lib/apps/registry";
import { getInitialAppId, saveActiveAppId } from "@/lib/activeAppStorage";
import { useEnabledApps } from "./useEnabledApps";
import { useClientAppCatalog } from "./useClientAppCatalog";

/**
 * 当前活跃应用状态机（宿主组合根的唯一应用解析点）。
 *
 * 职责：活跃应用 ID 的两段式恢复（localStorage 非空乐观保留 + 服务端启用态
 * 就绪后统一回落修正）、服务端目录投影解析（非内置应用补注册）、渲染回落
 * 派生值与切换动作。零应用领域语义——一切应用区分都来自应用声明数据。
 *
 * 注意 activeAppId 被会话保存 / 看板 / chat body 直接消费，校正时 state
 * 必须一并更新，不能只修 localStorage。
 */
export function useActiveApp() {
  const [activeAppId, setActiveAppId] = useState<string>(getInitialAppId);
  // 启用态以服务端为准（客户端 registry 是打包期常量，无法反映运行期启停）
  const { ids: enabledAppIds, refresh: refreshEnabledApps } = useEnabledApps();
  // 客户端应用目录（含服务端补注册的第三方应用投影，见 useClientAppCatalog）
  const {
    apps: catalogApps,
    loaded: catalogLoaded,
    refresh: refreshAppCatalog,
  } = useClientAppCatalog();

  const handleSwitchApp = useCallback((appId: string) => {
    if (!appRegistry.has(appId)) return;
    setActiveAppId(appId);
    saveActiveAppId(appId);
  }, []);

  // 两段式恢复的第二段：getInitialAppId 首屏对 localStorage 非空乐观保留
  // （非内置应用此时尚未注册进客户端 registry，见 activeAppStorage 注释），
  // 服务端启用态就绪后统一判定——目标应用确已停用/卸载 → 切回默认应用并
  // 同步修正陈旧持久化（与 handleAppsChanged 的变更路径同款语义）。
  // setState 放进 promise 回调（仓库惯例，规避 effect 内同步 setState 级联）
  useEffect(() => {
    if (!enabledAppIds) return;
    if (enabledAppIds.has(activeAppId)) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) handleSwitchApp(DEFAULT_APP_ID);
    });
    return () => {
      cancelled = true;
    };
  }, [enabledAppIds, activeAppId, handleSwitchApp]);

  // 当前应用若已在服务端被停用/卸载 → 渲染时回落到默认应用
  // （派生值直接算，保证修正 effect 生效前首屏也不闪错应用；
  // 持久化修正由上方 effect 在服务端真相就绪后完成）
  const effectiveAppId =
    enabledAppIds && !enabledAppIds.has(activeAppId)
      ? DEFAULT_APP_ID
      : activeAppId;

  const activeApp = useMemo(
    () =>
      catalogApps.find((a) => a.manifest.id === effectiveAppId) ??
      appRegistry.getOrDefault(effectiveAppId),
    [catalogApps, effectiveAppId]
  );

  // 应用中心变更 → 重新拉取启用态与应用目录；若当前应用已被停用/卸载则立即切到默认应用
  const handleAppsChanged = useCallback(async () => {
    await refreshAppCatalog();
    const next = await refreshEnabledApps();
    if (next && !next.has(activeAppId)) {
      handleSwitchApp(DEFAULT_APP_ID);
    }
  }, [refreshAppCatalog, refreshEnabledApps, activeAppId, handleSwitchApp]);

  // 侧栏只展示已启用应用；未加载完成时保持目录全量（不闪空）
  const switcherApps = useMemo(() => {
    if (!enabledAppIds) return catalogApps;
    return catalogApps.filter((app) => enabledAppIds.has(app.manifest.id));
  }, [catalogApps, enabledAppIds]);

  return {
    activeAppId,
    effectiveAppId,
    activeApp,
    enabledAppIds,
    catalogApps,
    /** 目录是否已就绪：未就绪时不要渲染任何应用内容（会渲染兜底定义） */
    catalogLoaded,
    switcherApps,
    handleSwitchApp,
    handleAppsChanged,
  };
}
