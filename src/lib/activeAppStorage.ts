"use client";

import { DEFAULT_APP_ID } from "@/lib/apps/registry";

/** 活跃应用 ID 的 localStorage 持久化键 */
export const STORAGE_ACTIVE_APP_ID_KEY = "ginkgo_active_app_id";

/**
 * 读取初始活跃应用 ID：localStorage 非空即乐观恢复 → 平台默认应用。
 *
 * 为什么首屏**不做**注册表同步校验：npm 安装的非内置应用要到 `GET /api/apps`
 * 返回后才由 useClientAppCatalog 以投影补注册进客户端 registry——首屏同步
 * 阶段 `appRegistry.has(saved)` 对它们必然为 false，在此校验会把用户已切换
 * 的合法非内置应用静默丢弃（刷新即回落默认应用，选择丢失）。
 * 合法性改由服务端真相事后判定：ChatDashboard 在启用态集合就绪后统一回落
 * 停用/卸载的应用，并同步修正本地持久化（两段式契约，见 ChatDashboard）。
 */
export function getInitialAppId(): string {
  if (typeof window !== "undefined") {
    try {
      const saved = localStorage.getItem(STORAGE_ACTIVE_APP_ID_KEY)?.trim();
      if (saved) {
        return saved;
      }
    } catch {
      // ignore（隐私模式等 localStorage 不可用场景）
    }
  }
  return DEFAULT_APP_ID;
}

/** 持久化活跃应用 ID（失败静默，非关键路径） */
export function saveActiveAppId(appId: string): void {
  try {
    localStorage.setItem(STORAGE_ACTIVE_APP_ID_KEY, appId);
  } catch {
    // ignore
  }
}
