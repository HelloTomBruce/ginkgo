import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { designManifest } from "./manifestMeta";
import { designClientData } from "./clientContract";
import { buildDesignPrompt } from "./prompt";
import {
  getDesignTools,
  dispatchDesignAction,
  checkDesignHealth,
  DesignService,
} from "./server";

/**
 * npm 安装入口（发布形态根出口 "." → dist/install.js）。
 *
 * 安装链路：应用中心 / `config/apps.json` 声明（package 指向本包）
 * → 宿主 bootstrap 经 plugins 目录 `resolve(裸包名)` 加载本默认导出
 * → `appRegistry.register` 注册（CLI 种子预装同走本入口，Phase 4）。
 *
 * 与 workspace 完整定义（src/index.ts）的关键差异（app-ppt 同款）：
 * - **工具装配随定义自带**（getTools/dispatchAction/healthCheck，复用 ./server
 *   既有装配，零实现分叉）——安装形态没有宿主 runtimeServers 分支，静态契约
 *   即运行时全量（本入口仅服务端加载，无客户端 bundle 边界约束）；
 * - **listArtifacts 随定义自带**：产物枚举此前由宿主组合根打补丁
 *   （runtimeServers 收回 DesignService.listArtifacts），安装形态收归包内
 *   （单一应用模型迁移 Phase 1，docs/single-app-model-plan.md §5.3）；
 * - **客户端契约保持纯数据**（clientContract，无组件引用）：安装形态的工作台
 *   由宿主 FilesWorkbenchPanel 兜底，待 client-runtime IIFE 通道接入后升级。
 */
export const designInstallPackage: AppPackageDefinition = defineApp({
  manifest: designManifest,
  client: designClientData,
  server: {
    buildSystemPrompt: buildDesignPrompt,
    getTools: getDesignTools,
    dispatchAction: dispatchDesignAction,
    // 外部 CLI 依赖由应用自治探测（宿主不持有「能力→命令」映射）
    healthCheck: checkDesignHealth,
    // 沙箱产物（.dc.html / canvas.json / 设计系统）枚举为平台 AppArtifactItem 投影
    listArtifacts: (ctx) => DesignService.listArtifacts(ctx.sandboxDir),
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: [
      "workspace_sandbox",
      "filesystem",
      "claude_design",
      "claude_design_system",
    ],
  },
});

export default designInstallPackage;
export * from "./manifestMeta";
