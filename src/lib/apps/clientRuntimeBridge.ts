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
  defineComponent,
  useTriggerAction,
  useSetFieldValue,
  Renderer,
} from "@openuidev/react-lang";
import { CLIENT_RUNTIME_ABI_VERSION } from "@ginkgolab/app-sdk";
import { getLocale } from "@/i18n";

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
}

/** 插件 IIFE 的约定全局名（tsup globalName） */
export const PLUGIN_GLOBAL_NAME = "__GINKGO_PLUGIN__";

declare global {
  interface Window {
    __GINKGO_RUNTIME__?: GinkgoClientRuntime;
    __GINKGO_PLUGIN__?: Record<string, unknown>;
  }
}

if (typeof window !== "undefined") {
  const runtime: GinkgoClientRuntime = {
    React,
    jsxRuntime,
    createLibrary,
    defineComponent,
    useTriggerAction,
    useSetFieldValue,
    Renderer,
  };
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
  window.__GINKGO_RUNTIME__ = runtime;
}
