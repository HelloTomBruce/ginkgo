"use client";

import { useEffect, useState } from "react";
import type { ComponentType } from "react";
// 副作用导入：必须在任何插件脚本注入前把 React 运行时写入 window.__GINKGO_RUNTIME__
// （插件 IIFE 的 shim 依赖它，否则抛 "宿主运行时缺失"）
import "@/lib/apps/clientRuntimeBridge";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";

/**
 * 第三方应用客户端组件加载器（领域中立）。
 *
 * 机制：应用在 manifest 声明 `clientEntry` → 宿主经
 * `GET /api/apps/[appId]/client-entry` 下发 IIFE 产物 → 本 hook 注入 script，
 * 从约定全局 `__GINKGO_PLUGIN__` 取回组件并登记到模块级缓存。
 *
 * 设计要点：
 * - **宿主不感知应用领域**：这里只搬组件，不知道 PPT/画布/任何业务语义；
 * - 组件与宿主共用同一 React 实例（`window.__GINKGO_RUNTIME__` 桥）；
 * - 加载失败不抛错：调用方据此回落宿主通用文件产物视图（体验不倒退）；
 * - 模块级缓存 + 并发去重：同一应用多次挂载只加载一次脚本。
 */

export type ClientEntryState = "idle" | "loading" | "ready" | "error";

interface CachedClientModule {
  WorkspaceComponent?: ComponentType<AppWorkspaceProps>;
}

const moduleCache = new Map<string, CachedClientModule>();
const inflight = new Map<string, Promise<CachedClientModule | null>>();

async function loadClientModule(appId: string): Promise<CachedClientModule | null> {
  const cached = moduleCache.get(appId);
  if (cached) return cached;

  const existing = inflight.get(appId);
  if (existing) return existing;

  const task = new Promise<CachedClientModule | null>((resolve) => {

    if (typeof window === "undefined") {
      resolve(null);
      return;
    }
    // 清理上一次可能残留的全局（同一页面连续加载不同应用）
    window.__GINKGO_PLUGIN__ = undefined;

    const script = document.createElement("script");
    script.src = `/api/apps/${encodeURIComponent(appId)}/client-entry`;
    script.async = true;
    script.dataset.ginkgoAppClient = appId;

    const finish = (mod: CachedClientModule | null) => {
      inflight.delete(appId);
      if (mod) moduleCache.set(appId, mod);
      resolve(mod);
    };

    // 读取并一次性消费约定全局；脚本已执行但事件未触发时也能取到（轮询兜底）
    const takeModule = (): CachedClientModule | null => {
      const mod = window.__GINKGO_PLUGIN__ as CachedClientModule | undefined;
      if (!mod || typeof mod !== "object") return null;
      // 注意：classic script 顶层 `var` 创建的是**不可配置**全局属性，
      // 严格模式下 `delete` 会抛 TypeError —— 必须用赋值清除。
      window.__GINKGO_PLUGIN__ = undefined;
      return mod;
    };

    let settled = false;
    const settle = (mod: CachedClientModule | null) => {
      if (settled) return;
      settled = true;
      window.clearInterval(pollTimer);
      finish(mod);
    };

    const trySettleFromGlobal = (): boolean => {
      const mod = takeModule();
      if (!mod) return false;
      settle(mod);
      return true;
    };

    script.onload = () => {
      if (trySettleFromGlobal()) return;
      settle(null);
    };
    script.onerror = () => settle(null);

    // 轮询兜底：个别环境/缓存路径下脚本已执行但 onload 未触发
    const pollTimer = window.setInterval(() => {
      if (settled) {
        window.clearInterval(pollTimer);
        return;
      }
      trySettleFromGlobal();
    }, 120);

    document.head.appendChild(script);
  });

  inflight.set(appId, task);
  return task;
}

/**
 * 解析应用的客户端工作台组件。
 *
 * @param appId 应用 ID
 * @param clientEntry 应用 manifest 声明的客户端入口（无声明则不加载）
 */
export function useAppClientWorkspace(
  appId: string | undefined,
  clientEntry: string | undefined
): {
  WorkspaceComponent: ComponentType<AppWorkspaceProps> | null;
  state: ClientEntryState;
} {
  const enabled = Boolean(appId && clientEntry);
  const cached = enabled && appId ? moduleCache.get(appId) : undefined;

  const [component, setComponent] = useState<ComponentType<AppWorkspaceProps> | null>(
    () => cached?.WorkspaceComponent ?? null
  );
  const [state, setState] = useState<ClientEntryState>(
    enabled ? (cached ? "ready" : "loading") : "idle"
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (!appId || !clientEntry) {
        setComponent(null);
        setState("idle");
        return;
      }
      const mod = await loadClientModule(appId);
      if (cancelled) return;
      if (mod?.WorkspaceComponent) {
        setComponent(() => mod.WorkspaceComponent!);
        setState("ready");
      } else {
        setComponent(null);
        setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appId, clientEntry]);

  return { WorkspaceComponent: component, state };
}

/** 测试专用：清空模块缓存 */
export function resetAppClientModuleCacheForTesting(): void {
  moduleCache.clear();
  inflight.clear();
}
