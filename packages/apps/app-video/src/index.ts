import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { videoManifest } from "./manifestMeta";
import { videoClientData } from "./clientContract";
import { VideoWorkspace } from "./client/VideoWorkspace";
import { videoLibrary } from "./client/videoLibrary";
import { videoDeliverable } from "./deliverable";
import { buildVideoSystemPrompt } from "./prompt";
import { videoToolPermissions } from "./toolPermissions";

// 注意：server.getTools / dispatchAction / healthCheck 的运行时实现（含 Node
// 内置模块与 cliBridge spawn）在 ./server 入口与安装根出口（install.ts）——
// 主入口必须保持客户端 bundle 安全。buildSystemPrompt / deliverable /
// toolPermissions 为纯数据构造，随静态包分发（app-ppt 同款拆分）。
// npm 安装形态的运行时全量见 ./install（工具装配随定义自带）。
export const videoAppPackage: AppPackageDefinition = defineApp({
  manifest: videoManifest,
  client: {
    ...videoClientData,
    // dev 源码通道走本 index 定义（不经 clientEntry IIFE 时组件也必须可用）
    WorkspaceComponent: VideoWorkspace,
    dashboardLibrary: videoLibrary,
  },
  server: {
    buildSystemPrompt: buildVideoSystemPrompt,
    deliverable: videoDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "video_render"],
    // 单一事实来源：shared/toolPermissions（index 与 install 共用防漂移）
    toolPermissions: videoToolPermissions,
  },
});

export default videoAppPackage;
export * from "./manifestMeta";
export * from "./clientContract";
export * from "./prompt";
export * from "./deliverable";
