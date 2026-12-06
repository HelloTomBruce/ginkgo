import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { pptManifest, pptClient } from "./manifest";
import { pptDeliverable } from "./deliverable";
import { buildPptSystemPrompt } from "./prompt";

// 注意：server.getTools 的运行时实现（含 Node 内置模块与 pptxgenjs 编译器）在
// ./server 入口，由宿主组合根（runtimeServers.ts）注入——主入口必须保持
// 客户端 bundle 安全。buildSystemPrompt 与 deliverable 为纯数据构造，随静态包分发。
export const pptAppPackage: AppPackageDefinition = defineApp({
  manifest: pptManifest,
  client: pptClient,
  server: {
    buildSystemPrompt: buildPptSystemPrompt,
    deliverable: pptDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "diagram"],
  },
});

export default pptAppPackage;
export * from "./manifest";
export * from "./prompt";
