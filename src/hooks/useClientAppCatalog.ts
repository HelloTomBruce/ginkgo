"use client";

import { useCallback, useEffect, useState } from "react";
import { appRegistry, listApps } from "@/lib/apps/registry";
import { registerWorkspaceAppsForClient } from "@/lib/apps/workspaceAppsClientDev";
import type { AppDefinition } from "@/types/app";

/**
 * 客户端应用目录（服务端事实来源）。
 *
 * 与 useEnabledApps 同理：客户端 `appRegistry` 是**打包期常量**，npm 安装的
 * 第三方应用只在服务端 bootstrap 注册（registerInstalledApps）——浏览器拿到
 * 它们的唯一通道是 `GET /api/apps` 的 `clientProjection`（纯数据客户端契约：
 * 组件引用与函数不可序列化，服务端投影时已剥离）。
 *
 * 本 hook 把缺失的第三方应用以「纯数据定义」补注册进客户端单例；**内置应用
 * 永远以本地 registry 定义为准**（含真实插槽组件，不被投影覆盖）。
 * 返回当前目录快照；`refresh` 供应用中心安装/启停/卸载后重新拉取。
 */
export function useClientAppCatalog(): {
  apps: AppDefinition[];
  /** 目录是否已完成首次拉取（成功或失败都算——失败时由宿主渲染"目录不可用"） */
  loaded: boolean;
  refresh: () => Promise<void>;
} {
  // dev 源码通道：客户端注册表先登记 workspace index 定义（含真实插槽组件），
  // 生产环境本调用立即返回（目录由投影 + clientEntry IIFE 驱动）
  registerWorkspaceAppsForClient();

  const [apps, setApps] = useState<AppDefinition[]>(() => listApps());
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/api/apps");
      if (!res.ok) return;
      const data = (await res.json()) as {
        apps?: Array<{
          enabled?: boolean;
          isRegistered?: boolean;
          manifest?: AppDefinition["manifest"];
          clientProjection?: AppDefinition["client"] | null;
        }>;
      };

      let changed = false;
      for (const item of data.apps ?? []) {
        if (!item?.manifest?.id || !item.clientProjection) continue;
        if (!item.enabled || !item.isRegistered) continue;
        // 已注册（内置种子 / 此前已补注册）：以本地定义为准，跳过
        if (appRegistry.has(item.manifest.id)) continue;
        appRegistry.registerProjection(
          {
            manifest: item.manifest,
            client: item.clientProjection,
            server: {},
          } as AppDefinition,
          { enabled: true }
        );
        changed = true;
      }
      if (changed) setApps(listApps());
    } catch {
      // 目录不可用：保持打包种子兜底（首屏不闪空）
    } finally {
      setLoaded(true);
    }
  }, []);

  // 首屏拉取：setState 只发生在 promise 回调里（避免 effect 内同步 setState）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await refresh();
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return { apps, loaded, refresh };
}
