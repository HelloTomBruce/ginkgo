import type { AppPackageDefinition } from "@ginkgolab/app-sdk";
import { KIT_SUGGESTED_TOOL_PERMISSIONS } from "@ginkgolab/app-sdk";
import { generalManifest, generalClient } from "./manifest";
import { buildGeneralSystemPrompt } from "./prompt";

// 注意：server.getTools 的运行时实现（含 Node 内置模块）在 ./server 入口，
// 由宿主组合根（runtimeServers.ts）注入——主入口必须保持客户端 bundle 安全。
export const generalAppPackage: AppPackageDefinition = {
  manifest: generalManifest,
  client: generalClient,
  server: {
    buildSystemPrompt: buildGeneralSystemPrompt,
    // R6 双形态一致：toolPermissions 与 install 形态同源（L0 快照，两面合法可达）。
    // 本形态不 import app-kit（node 侧聚合器，会破坏客户端 bundle 边界）。
    toolPermissions: KIT_SUGGESTED_TOOL_PERMISSIONS,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "browser", "diagram"],
  },
};

export default generalAppPackage;
export * from "./manifest";
export * from "./prompt";
export * from "./client/ArtifactViewer";
