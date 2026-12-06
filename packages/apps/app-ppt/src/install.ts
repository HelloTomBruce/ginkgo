import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { pptManifest } from "./manifestMeta";
import { pptClientData } from "./clientContract";
import { pptDeliverable } from "./deliverable";
import { buildPptSystemPrompt } from "./prompt";
import { getPptTools, dispatchPptAction, checkPptHealth } from "./server";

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
 * - **客户端契约双通道交付**：`client` 保持服务端安全纯数据（供 `GET /api/apps`
 *   序列化投影），`manifest.clientEntry` 指向 `dist/client-runtime.global.js`
 *   IIFE 包，浏览器运行期动态加载并取回 `PptWorkspace`、`pptLibrary` 等插槽与组件库；
 *   若脚本尚未就绪或加载失败，则由宿主通用文件产物工作台（`FilesWorkbenchPanel`）兜底。
 */
export const pptInstallPackage: AppPackageDefinition = defineApp({
  manifest: pptManifest,
  client: {
    ...pptClientData,
    // 声明 files 视图工作台支持（由 clientEntry 的 PptWorkspace 接管或宿主 FilesWorkbenchPanel 兜底）
    hasWorkspace: true,
  },
  server: {
    buildSystemPrompt: buildPptSystemPrompt,
    getTools: getPptTools,
    dispatchAction: dispatchPptAction,
    // diagram 能力就绪度由应用自治探测（python3 / sharp / 资产完整性）
    healthCheck: checkPptHealth,
    deliverable: pptDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "diagram"],
  },
});

export default pptInstallPackage;
export * from "./manifestMeta";
export * from "./deliverable";
