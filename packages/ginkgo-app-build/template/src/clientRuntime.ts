import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";

/**
 * 客户端 IIFE 入口（globalName __GINKGO_PLUGIN__）。
 *
 * React 经构建期 shim 指向 window.__GINKGO_RUNTIME__（宿主注入的同一实例，
 * 不能自带第二份 React，否则 hooks 抛 Invalid hook call）。本模板直接经
 * runtime 桥取 React，避免模板引入 react 依赖；正式应用推荐 import * as React
 * from "react"（shim 会自动改写）。
 */
const runtime = (globalThis as unknown as {
  __GINKGO_PLUGIN_RUNTIME__?: unknown;
  __GINKGO_RUNTIME__?: { React?: unknown };
}).__GINKGO_RUNTIME__;

if (!runtime?.React) {
  throw new Error("[ginkgo-plugin] 宿主运行时缺失：window.__GINKGO_RUNTIME__.React");
}
// 最小形状类型：模板不依赖 react 类型包；正式应用建议依赖 react 并直接
// import * as React from "react"（构建期 shim 自动改写到宿主实例）
const React = runtime.React as { createElement: (...args: unknown[]) => unknown };

function TemplateWorkspace(props: AppWorkspaceProps) {
  return React.createElement(
    "div",
    { "data-testid": "template-workspace" },
    `模板应用工作台 · sessionId=${String(props.sessionId ?? "")}`
  );
}

// 宿主从全局取回 AppClientRuntimeExports 并与纯数据契约合并（runtime 覆盖 base）
const __GINKGO_PLUGIN__ = {
  WorkspaceComponent: TemplateWorkspace,
};

export { __GINKGO_PLUGIN__ };
