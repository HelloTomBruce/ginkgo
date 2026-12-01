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

export interface GinkgoClientRuntime {
  React: typeof React;
  jsxRuntime: typeof jsxRuntime;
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
  window.__GINKGO_RUNTIME__ = { React, jsxRuntime };
}
