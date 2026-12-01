import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { pptManifest } from "./manifestMeta";
import { pptClientData } from "./clientContract";
import { pptDeliverable } from "./deliverable";
import { buildPptSystemPrompt } from "./prompt";
import { getPptTools, dispatchPptAction } from "./server";

/**
 * npm 安装入口（发布形态根出口 "." → dist/install.js）。
 *
 * 安装链路：应用中心 / `config/apps.json` 声明（非 builtin，package 指向本包）
 * → 宿主 bootstrap 经 plugins 目录 `resolve(裸包名)` 加载本默认导出
 * → `appRegistry.register` 注册为第三方应用。
 *
 * 与内置定义（src/index.ts）的关键差异：
 * - **工具装配随定义自带**（getTools/dispatchAction）——第三方应用没有宿主
 *   runtimeServers 分支，静态契约即运行时全量（本入口仅服务端加载，无
 *   客户端 bundle 边界约束）；
 * - **客户端契约为纯数据**（无 WorkspaceComponent）——当前宿主不加载第三方
 *   应用的客户端组件，安装形态为纯对话交互；沙箱产物（decks/ 三件套）经
 *   对话路径交付，工作台投影在内置形态解锁。
 */
export const pptInstallPackage: AppPackageDefinition = defineApp({
  manifest: pptManifest,
  client: {
    ...pptClientData,
    // 安装形态：无 WorkspaceComponent（宿主不加载第三方客户端组件），
    // 但声明 files 视图——宿主通用文件产物工作台（FilesWorkbenchPanel）
    // 兜底渲染，幻灯片产物列表 + HTML 放映 + pptx 下载开箱即得。
    hasWorkspace: true,
  },
  server: {
    buildSystemPrompt: buildPptSystemPrompt,
    getTools: getPptTools,
    dispatchAction: dispatchPptAction,
    deliverable: pptDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash"],
  },
});

export default pptInstallPackage;
export * from "./manifestMeta";
export * from "./deliverable";
