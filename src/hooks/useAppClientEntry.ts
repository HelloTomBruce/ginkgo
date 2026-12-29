"use client";

import { useEffect, useState } from "react";
import type { ComponentType } from "react";
// 副作用导入：必须在任何插件脚本注入前把 React 运行时写入 window.__GINKGO_RUNTIME__
// （插件 IIFE 的 shim 依赖它，否则抛 "宿主运行时缺失"）
import "@/lib/apps/clientRuntimeBridge";
import type {
  AppClientRuntimeExports,
  AppWorkspaceProps,
} from "@ginkgolab/app-sdk";

/**
 * 第三方应用客户端入口加载器（领域中立）。
 *
 * 机制：应用在 manifest 声明 `clientEntry` → 宿主经
 * `GET /api/apps/[appId]/client-entry` 下发 IIFE 产物 → 本 hook 注入 script，
 * 从约定全局 `__GINKGO_PLUGIN__` 取回**客户端插槽与运行期导出**（`AppClientRuntimeExports`）
 * 并登记到模块级缓存。
 *
 * 设计要点：
 * - **宿主不感知应用领域**：这里只搬运插槽与组件库，不理解其内容；
 * - 组件与宿主共用同一 React 实例（`window.__GINKGO_RUNTIME__` 桥）；
 * - 加载失败不抛错：调用方据此回落宿主通用视图（体验不倒退）；
 * - 模块级缓存 + 并发去重：同一应用多次挂载只加载一次脚本。
 */

export type ClientEntryState = "idle" | "loading" | "ready" | "error";

const CLIENT_RUNTIME_KEYS: Record<keyof AppClientRuntimeExports, true> = {
  WorkspaceComponent: true,
  InputAccessoryComponent: true,
  uiSpecLibrary: true,
  MessageBlockExtension: true,
  sidebarTabs: true,
  sidebarQuickActions: true,
  settingsSections: true,
  toolRenderers: true,
  approvalRules: true,
  resolvePresetQueries: true,
};

function hasAnyRuntimeExport(
  mod: AppClientRuntimeExports | null | undefined
): boolean {
  if (!mod || typeof mod !== "object") return false;
  return (Object.keys(CLIENT_RUNTIME_KEYS) as Array<keyof AppClientRuntimeExports>).some(
    (key) => mod[key] !== undefined
  );
}

/**
 * C3 dev 期降级告警（详设 track-c-plan.md §3）：三类确定性检测——
 * ① 嵌套形态（唯一键且值为对象 = 包了一层再导出，最高频踩坑）；
 * ② 白名单外的未知导出键（拼写错误/词汇漂移）；
 * ③ 契约声明了插槽但导出缺失（declaredRuntimeSlots 由调用方从 client
 *    契约投影传入）。
 */
function warnOnSuspiciousExports(
  appId: string,
  mod: AppClientRuntimeExports,
  declaredRuntimeSlots?: string[]
): void {
  const keys = Object.keys(mod as Record<string, unknown>);
  // R2：唯一键**不在插槽白名单**且值为对象（排除合法对象/数组型插槽如
  // uiSpecLibrary/approvalRules 的单导出轻插件）才算嵌套嫌疑
  const isSuspiciousNesting =
    keys.length === 1 &&
    !keys.some((k) => k in CLIENT_RUNTIME_KEYS) &&
    typeof (mod as Record<string, unknown>)[keys[0]] === "object" &&
    !Array.isArray((mod as Record<string, unknown>)[keys[0]]);
  if (isSuspiciousNesting) {
    const only = keys[0];
    const value = (mod as Record<string, unknown>)[only];
    console.warn(
      `[client-entry] 应用 [${appId}] 疑似嵌套导出：唯一顶层键 "${only}" 的值是对象。` +
        "宿主按顶层键读取插槽——请改为顶层平铺 named export（如 export { X as WorkspaceComponent }），" +
        "否则插槽将静默回落通用视图。实际内层键：" +
        Object.keys(value as Record<string, unknown>).join(", ")
    );
  }
  const unknownKeys = keys.filter((k) => !(k in CLIENT_RUNTIME_KEYS));
  if (unknownKeys.length > 0) {
    console.warn(
      `[client-entry] 应用 [${appId}] 存在插槽词汇外的导出键：${unknownKeys.join(", ")}` +
        `（合法键：${Object.keys(CLIENT_RUNTIME_KEYS).join(", ")}）——宿主不会消费它们`
    );
  }
  for (const slot of declaredRuntimeSlots ?? []) {
    if ((mod as Record<string, unknown>)[slot] === undefined) {
      console.warn(
        `[client-entry] 应用 [${appId}] 契约声明了插槽 ${slot}，但 IIFE 导出缺失——` +
          "该插槽将静默回落通用视图（请检查 clientRuntime 导出）"
      );
    }
  }
}

const moduleCache = new Map<string, AppClientRuntimeExports>();
/** C3 告警一次性门：同应用只 warn 一次（切换/StrictMode 双调不重复） */
const warnedApps = new Set<string>();
const inflight = new Map<string, Promise<AppClientRuntimeExports | null>>();

async function loadClientModule(
  appId: string
): Promise<AppClientRuntimeExports | null> {
  const cached = moduleCache.get(appId);
  if (cached) return cached;

  const existing = inflight.get(appId);
  if (existing) return existing;

  const task = new Promise<AppClientRuntimeExports | null>((resolve) => {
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

    const finish = (mod: AppClientRuntimeExports | null) => {
      inflight.delete(appId);
      if (mod) moduleCache.set(appId, mod);
      resolve(mod);
    };

    // 读取并一次性消费约定全局；脚本已执行但事件未触发时也能取到（轮询兜底）
    const takeModule = (): AppClientRuntimeExports | null => {
      const mod = window.__GINKGO_PLUGIN__ as AppClientRuntimeExports | undefined;
      if (!mod || typeof mod !== "object") return null;
      // 注意：classic script 顶层 `var` 创建的是**不可配置**全局属性，
      // 严格模式下 `delete` 会抛 TypeError —— 必须用赋值清除。
      window.__GINKGO_PLUGIN__ = undefined;
      return mod;
    };

    let settled = false;
    const settle = (mod: AppClientRuntimeExports | null) => {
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
 * 解析并加载第三方应用的客户端入口模块（支持全部 AppClientRuntimeExports 插槽）。
 *
 * @param appId 应用 ID
 * @param clientEntry 应用 manifest 声明的客户端入口（无声明则不加载）
 */
export function useAppClientEntry(
  appId: string | undefined,
  clientEntry: string | undefined,
  /**
   * C3 dev 期降级告警（详设 track-c-plan.md §3）：调用方从 client 契约投影的
   * **期望运行时插槽键**（如 workspaceMount 声明 → "WorkspaceComponent"）。
   * 加载 ready 后对比实际导出键：声明缺失 → warn；生产构建静默。
   */
  opts?: { declaredRuntimeSlots?: string[] }
): {
  runtimeModule: AppClientRuntimeExports | null;
  WorkspaceComponent: ComponentType<AppWorkspaceProps> | null;
  uiSpecLibrary: unknown;
  MessageBlockExtension?: unknown;
  state: ClientEntryState;
} {
  const enabled = Boolean(appId && clientEntry);
  const cached = enabled && appId ? moduleCache.get(appId) : undefined;

  const [runtimeModule, setRuntimeModule] =
    useState<AppClientRuntimeExports | null>(() => cached ?? null);
  const [state, setState] = useState<ClientEntryState>(
    enabled ? (cached ? "ready" : "loading") : "idle"
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (!appId || !clientEntry) {
        setRuntimeModule(null);
        setState("idle");
        return;
      }
      const mod = await loadClientModule(appId);
      if (cancelled) return;
      if (hasAnyRuntimeExport(mod)) {
        setRuntimeModule(mod!);
        setState("ready");
        // C3 dev 期降级告警（详设 track-c-plan.md §3）：三类确定性检测，
        // 生产构建静默（NODE_ENV 判定）——静态档由 ginkgo app verify 兜底。
        // R3 显式决策：opts 不进依赖数组（moduleCache 使重触发无意义，且
        // ChatDashboard 每渲染新数组字面量会把 effect 变成每渲染重跑）——
        // 首次加载闭包的声明投影足够（声明面不随渲染变化）。变更此数组前
        // 先把调用方 opts 用 useMemo 稳定化。
        if (
          process.env.NODE_ENV !== "production" &&
          !warnedApps.has(appId)
        ) {
          warnedApps.add(appId);
          warnOnSuspiciousExports(appId, mod!, opts?.declaredRuntimeSlots);
        }
      } else {
        // 嵌套导出的插件落到本分支（无白名单键 = 无可用插槽）——C3 检测
        // 在此给出「为什么」的诊断（正向 ready 分支的检测只覆盖有可用键的）
        if (
          process.env.NODE_ENV !== "production" &&
          mod &&
          Object.keys(mod as Record<string, unknown>).length > 0 &&
          !warnedApps.has(appId)
        ) {
          warnedApps.add(appId);
          warnOnSuspiciousExports(appId, mod, opts?.declaredRuntimeSlots);
        }
        setRuntimeModule(null);
        setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opts 有意不入依赖（moduleCache 使重触发无意义；调用方每渲染新字面量会致每渲染重跑），理由详见 effect 内 C3 注释
  }, [appId, clientEntry]);

  return {
    runtimeModule,
    WorkspaceComponent: runtimeModule?.WorkspaceComponent ?? null,
    uiSpecLibrary: runtimeModule?.uiSpecLibrary,
    MessageBlockExtension: runtimeModule?.MessageBlockExtension ?? null,
    state,
  };
}

/** 测试专用：清空模块缓存 */
export function resetAppClientModuleCacheForTesting(): void {
  moduleCache.clear();
  inflight.clear();
}
