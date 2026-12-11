"use client";

import type { AppPackageDefinition } from "@ginkgolab/app-sdk";
import analyticsIndex from "@ginkgolab/app-analytics";
import generalIndex from "@ginkgolab/app-general";
import designIndex from "@ginkgolab/app-design";
import pptIndex from "@ginkgolab/app-ppt";
import videoIndex from "@ginkgolab/app-video";
import { appRegistry } from "./registry";
import { DEFAULT_APPS_CONFIG } from "./defaultAppsConfig";

/**
 * dev 源码通道（workspace 信任根）——**客户端面**。
 *
 * **仅非生产环境生效**（`NODE_ENV !== "production"`；CLI 安装态的浏览器与
 * 本通道无关，应用经服务端投影 + clientEntry IIFE 供给）。本模块被客户端
 * 组件链（useClientAppCatalog）import：dev 浏览器里把 workspace **index
 * 定义**（含真实插槽组件，Turbopack 编译、HMR）注册进客户端注册表。
 *
 * 服务端的同名注册来自 bootstrap（install 合并定义，见
 * workspaceAppsInstallDev.ts）——两侧各自供给，互不越界：
 * 本文件带 "use client" 且只含 index 导入（client 安全面），绝不进入
 * server 模块的依赖图；install 导入在 workspaceAppsInstallDev.ts。
 */
const WORKSPACE_DEV_APPS: Record<string, AppPackageDefinition> = {
  "@ginkgolab/app-analytics": analyticsIndex,
  "@ginkgolab/app-general": generalIndex,
  "@ginkgolab/app-design": designIndex,
  "@ginkgolab/app-ppt": pptIndex,
  "@ginkgolab/app-video": videoIndex,
};

let registered = false;

/**
 * 把 dev workspace 的 index 定义注册进客户端注册表（幂等）。
 * 生产环境立即返回（应用目录由 /api/apps 投影 + clientEntry IIFE 驱动）。
 */
export function registerWorkspaceAppsForClient(): void {
  if (registered) return;
  if (process.env.NODE_ENV === "production") return;
  registered = true;
  for (const entry of DEFAULT_APPS_CONFIG.apps) {
    if (!entry.package?.startsWith("@ginkgolab/")) continue;
    const def = WORKSPACE_DEV_APPS[entry.package];
    if (def && def.manifest.id === entry.id) {
      appRegistry.register(def, { enabled: entry.enabled !== false });
    }
  }
}
