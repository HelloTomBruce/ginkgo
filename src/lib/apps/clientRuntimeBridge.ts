/**
 * 宿主客户端运行时桥（领域中立）。
 *
 * 第三方应用的客户端组件入口以 IIFE 加载，其 `react` / `react/jsx-runtime`
 * 依赖经构建期 shim 指向 `window.__GINKGO_RUNTIME__`——保证插件与宿主共用
 * **同一个 React 实例**（否则 hooks 报 "Invalid hook call"）。
 *
 * 本模块必须在任何插件脚本注入前完成求值：加载器 hook 顶层 import 它，
 * 浏览器 bundle 求值即写入全局。
 */
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import {
  createLibrary,
  createParser,
  defineComponent,
  useTriggerAction,
  useSetFieldValue,
  Renderer,
} from "@openuidev/react-lang";
import { CLIENT_RUNTIME_ABI_VERSION } from "@ginkgolab/app-sdk";
import { getLocale, subscribeLocale } from "@/i18n";

export interface GinkgoClientRuntime {
  React: typeof React;
  jsxRuntime: typeof jsxRuntime;
  /**
   * UiSpec 组件库构造器（底座能力）：应用自持组件库时经此创建实例，
   * 与宿主渲染引擎共用**同一份**运行时实现——避免插件重复内联
   * @openuidev/react-lang（体积与实现双份）。
   */
  createLibrary: typeof createLibrary;
  /** 组件定义构造器（应用自持组件的 Def 创建） */
  defineComponent: typeof defineComponent;
  /**
   * UiSpec DSL 解析器（底座能力）：插件侧对围栏 DSL 做结构化消费
   * （analytics 的活看板生成期捕获 captureDashboardQueries 用），与渲染器
   * 同源保证组件命名映射一致。旧宿主未暴露时为 undefined——消费方需容错
   * （捕获链路降级为纯快照收藏，不阻塞主流程）。
   */
  createParser?: typeof createParser;
  /**
   * 渲染动作触发器（底座能力）：插件卡片在消息内经 Renderer 上下文发出
   * 结构化动作（RendererAction 协议，宿主 handleRendererAction 统一承接）。
   * 仅在 Renderer 上下文内可用（上下文外 undefined，消费方需容错）。
   */
  useTriggerAction: typeof useTriggerAction;
  /**
   * 字段值直改 hooks（底座能力）：插件侧筛选联动控件（如 analytics 的
   * AnalyticsFilterBar）与宿主渲染引擎共用同一实现（G2a 双端补出口模式）。
   * 旧宿主未暴露时插件侧相关控件降级（消费方需容错）。
   */
  useSetFieldValue: typeof useSetFieldValue;
  /** UiSpec DSL 渲染器（底座能力）：插件侧自绘 UiSpec 面共用同一实现 */
  Renderer: typeof Renderer;
  /**
   * 当前界面语言（i18n-plan §4.3，BCP-47，如 "zh-CN" / "en-US"）。
   * 以 getter 挂载——读取即取当前值，语言切换后插件下次渲染自然拿到新值；
   * 旧宿主未暴露时为 undefined，插件侧需容错回落（与 useSetFieldValue 同款降级）。
   */
  readonly locale?: string;
  /**
   * 客户端运行期 ABI（W1 版本契约）：插件据此判断宿主 shim 形状是否满足自己
   * 编译时的假设；旧宿主未暴露时为 undefined（= ABI 0 时代的宿主）。
   */
  readonly abiVersion?: number;
  /**
   * 类型化宿主调用客户端（S3，探测式使用）：`api(appId, sessionId)` 返回动作
   * RPC 客户端（POST /api/apps/<appId>/action，宿主网关做会话归属校验——
   * sessionId **必填**，网关无会话即 400）。结果为**归一 envelope**
   * （`{ok:true,data}` / `{ok:false,code,message}`），不抛异常，插件侧免
   * try/catch。旧宿主未暴露时本字段为 undefined——使用前必须探测：
   * `typeof __GINKGO_RUNTIME__?.api === "function"`。
   *
   * shim 演进纪律（S3）：只增字段 = 兼容演进不 bump ABI；改形状/删字段 = 破坏性
   * 变更，必须 bump CLIENT_RUNTIME_ABI_VERSION。
   */
  api?(appId: string, sessionId: string): GinkgoAppApiClient;
  /**
   * 界面语言响应式 hook（i18n 评审 D2）：语言切换**触发重渲染**——插件自绘
   * 组件用它取当前语言并联动自持字典（`useT`），替代「mount 时读 locale
   * getter 缓存后不更新」的旧模式。旧宿主未暴露时 undefined——探测式降级
   * `typeof runtime.useLocale === "function"`（降级语义 = 不随切换刷新）。
   */
  useLocale?(): { locale: string };
  /**
   * 自持字典翻译 hook（i18n 评审 D2，`useLocale` 的伴生便利）：传入
   * `Record<locale, Record<key, 文案>>`，返回绑定当前语言、切换即刷新的
   * `t(key)`——解析顺序 `dicts[locale]?.[key] ?? dicts["zh-CN"]?.[key] ?? key`。
   * 降级语义同 `useLocale`。
   */
  useT?(dictionaries: Record<string, Record<string, string>>): (key: string) => string;
}

/** 动作 RPC 归一结果（成功携带 data；失败携带机器码 + 可展示 message） */
export type GinkgoAppApiResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; code: "network" | "http"; status?: number; message: string };

/** 应用侧宿主调用客户端（绑定 appId + sessionId 后的动作 RPC 面） */
export interface GinkgoAppApiClient {
  action(
    name: string,
    payload?: Record<string, unknown>,
    /**
     * 调用方声明的轮次档位（可选；RFC-2 F6.7 来源 B）：
     * `mode`/`confirm` 作为 normalizeTurn 单一归一点的输入——**请求原文
     * （direct/execute 等旧值）不被服务端采信**，ctx.mode 只会是归一后的
     * plan|build 二值。缺省 = build（现状行为，无调用方需要感知此字段）。
     * 只增可选参数 = 兼容演进，不 bump CLIENT_RUNTIME_ABI_VERSION。
     */
    options?: { mode?: unknown; confirm?: unknown }
  ): Promise<GinkgoAppApiResult>;
}

/** 归一动作 RPC 客户端（导出即可测） */
export function createAppApiClient(appId: string, sessionId: string): GinkgoAppApiClient {
  return {
    async action(name, payload, options) {
      try {
        const res = await fetch(`/api/apps/${encodeURIComponent(appId)}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: name,
            ...(payload !== undefined ? { payload } : {}),
            ...(options?.mode !== undefined ? { mode: options.mode } : {}),
            ...(options?.confirm !== undefined ? { confirm: options.confirm } : {}),
            sessionId,
          }),
        });
        if (!res.ok) {
          const detail = await res.json().catch(() => ({}));
          return {
            ok: false,
            code: "http",
            status: res.status,
            message:
              (detail as { error?: string }).error ?? `动作请求失败（HTTP ${res.status}）`,
          };
        }
        return { ok: true, data: await res.json() };
      } catch (err) {
        return {
          ok: false,
          code: "network",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

/** 插件 IIFE 的约定全局名（tsup globalName） */
export const PLUGIN_GLOBAL_NAME = "__GINKGO_PLUGIN__";

declare global {
  interface Window {
    __GINKGO_RUNTIME__?: GinkgoClientRuntime;
    __GINKGO_PLUGIN__?: Record<string, unknown>;
  }
}

// i18n 评审 D2：界面语言响应式 hook 与自持字典翻译（具名 use* 声明满足
// rules-of-hooks；挂载到 runtime 对象后即插件可用的 shim 出口）
function useGinkgoLocale(): { locale: string } {
  const locale = React.useSyncExternalStore(
    subscribeLocale,
    getLocale,
    () => "zh-CN"
  );
  return { locale };
}

function useGinkgoT(
  dictionaries: Record<string, Record<string, string>>
): (key: string) => string {
  const { locale } = useGinkgoLocale();
  return (key: string) =>
    dictionaries[locale]?.[key] ?? dictionaries["zh-CN"]?.[key] ?? key;
}

if (typeof window !== "undefined") {
  const runtime: GinkgoClientRuntime = {
    React,
    jsxRuntime,
    createLibrary,
    createParser,
    defineComponent,
    useTriggerAction,
    useSetFieldValue,
    Renderer,
  };
  runtime.useLocale = useGinkgoLocale;
  runtime.useT = useGinkgoT;
  // locale 以 getter 挂载：语言切换（setLocale）后插件无需重新注册即可读到新值
  Object.defineProperty(runtime, "locale", {
    get: () => getLocale(),
    enumerable: true,
  });
  // ABI 为常量：形状版本只在破坏性变更时 +1（compatibility.ts 契约）
  Object.defineProperty(runtime, "abiVersion", {
    get: () => CLIENT_RUNTIME_ABI_VERSION,
    enumerable: true,
  });
  // S3 类型化宿主调用客户端（只增字段，不 bump ABI；插件侧探测式使用）
  runtime.api = (appId: string, sessionId: string) =>
    createAppApiClient(appId, sessionId);
  window.__GINKGO_RUNTIME__ = runtime;
}
