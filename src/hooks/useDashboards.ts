"use client";

import { useEffect, useState } from "react";
import { authHeaders } from "@/lib/auth";
import { dashboardsBaseUrl } from "@/lib/apps/artifactHost";
import {
  useDashboardLibrary,
} from "@ginkgolab/components/dashboard-library";

// 领域类型唯一事实来源在 L2（@ginkgolab/components/dashboard-library）——
// 宿主仅转发既有消费方（MessageList/useDashboardActions）的导入路径
export type {
  FavoriteDashboardInput,
  FavoriteResult,
  DashboardRefreshResult,
} from "@ginkgolab/components/dashboard-library";

/**
 * 看板收藏库薄适配（组合根胶水，零看板领域状态）：
 * - 看板产物 REST 宿主由应用声明解析（`dashboardToolbar` 声明者即宿主，
 *   见 lib/apps/artifactHost）；解析结果与部署令牌头注入 L2 headless 钩子；
 * - 领域 CRUD 逻辑全部在 @ginkgolab/components/dashboard-library
 *   （useDashboardLibrary）——其他声明看板能力的应用直接复用同一实现。
 */
export function useDashboards(appId?: string) {
  // 看板宿主解析：null = 当前无声明看板能力的启用应用（看板功能整体不可
  // 用）——全部请求短路，不产生无效 404（v0.4.0 回归实测的噪音源）。
  // 注意**解析时机**：第三方应用的客户端投影由 useClientAppCatalog 异步补
  // 注册进 registry（挂载时 registry 还只有打包期常量）——挂载时解析必然
  // 为 null，必须收敛重试：目录注册完成后重解析并停止轮询（analytics
  // dev-link 会话实测：一次性解析让收藏永远拿到 null → "看板功能不可用"）
  const [baseUrl, setBaseUrl] = useState<string | null>(() => dashboardsBaseUrl());
  useEffect(() => {
    if (baseUrl) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const resolved = dashboardsBaseUrl();
      if (resolved) {
        setBaseUrl(resolved);
        clearInterval(timer);
      } else if (tries >= 30) {
        // 纯 general 会话（无任何看板宿主声明）：解析恒 null，轮询封顶停止
        clearInterval(timer);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [baseUrl]);

  return useDashboardLibrary({ baseUrl, appId, authHeaders });
}
