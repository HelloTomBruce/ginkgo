import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * 纯数据客户端契约（可经 JSON 投影下发）。
 * 带组件/函数引用的插槽（WorkspaceComponent、dashboardLibrary、
 * resolvePresetQueries 等）不要写在这里——它们经 src/clientRuntime.ts 的
 * IIFE 导出，由宿主在浏览器合并。
 */
export const templateClientData: AppClientContract = {
  welcomeMessage: "👋 模板应用已接入。在对话里让我生成内容吧！",
  presetQueries: [{ text: "介绍一下你能做什么" }],
};
