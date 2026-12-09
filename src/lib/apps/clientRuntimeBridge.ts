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
import { createLibrary, defineComponent, useTriggerAction } from "@openuidev/react-lang";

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
  window.__GINKGO_RUNTIME__ = { React, jsxRuntime, createLibrary, defineComponent, useTriggerAction };
}
