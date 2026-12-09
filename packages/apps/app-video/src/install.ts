import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { videoManifest } from "./manifestMeta";
import { videoClientData } from "./clientContract";
import { videoDeliverable } from "./deliverable";
import { listVideoArtifacts } from "./server/artifacts";
import { buildVideoSystemPrompt } from "./prompt";
import { videoToolPermissions } from "./toolPermissions";
import {
  checkVideoEnvironment,
} from "./envCheck";
import {
  checkVideoHealth,
  dispatchVideoAction,
  getVideoTools,
  releaseSessionResources,
} from "./server";

/**
 * npm 安装入口（发布形态根出口 "." → dist/install.js）。
 *
 * 安装链路：应用中心 / `config/apps.json` 声明（非 builtin，package 指向本包）
 * → 宿主 bootstrap 经 plugins 目录 `resolve(裸包名)` 加载本默认导出
 * → `appRegistry.register` 注册为第三方应用。
 *
 * 与静态定义（src/index.ts）的关键差异（app-ppt 同款）：
 * - **工具装配随定义自带**（getTools/dispatchAction/healthCheck）——第三方应用
 *   没有宿主 runtimeServers 分支，静态契约即运行时全量（本入口仅服务端加载）；
 * - **checkEnvironment 随定义自带**：安装期环境校验（应用侧写逻辑、底座执行），
 *   见 envCheck.ts；
 * - 客户端契约保持纯数据（clientEntry 工作台组件随 TASK-043 接入）。
 */
export const videoInstallPackage: AppPackageDefinition = defineApp({
  manifest: videoManifest,
  client: {
    ...videoClientData,
    // files 视图工作台（clientEntry 的 VideoWorkspace 接管前由宿主
    // FilesWorkbenchPanel 兜底）
    hasWorkspace: true,
  },
  server: {
    buildSystemPrompt: buildVideoSystemPrompt,
    getTools: getVideoTools,
    dispatchAction: dispatchVideoAction,
    // 平台产物协议：渲染产物/快照经 AppArtifactItem 统一投影给宿主产物面板
    // （refreshArtifact 缓议——时长/分辨率 compute-only 探测未落地前不接线）
    listArtifacts: listVideoArtifacts,
    // 会话终止钩子：终止该会话未完成的后台渲染进程（平台约定：跨请求资源只在
    // onSessionEnd 释放）
    onSessionEnd: releaseSessionResources,
    // 外部依赖（CLI/ffmpeg/浏览器）由应用自治探测（宿主不持有「能力→命令」映射）
    healthCheck: checkVideoHealth,
    // 安装期环境校验（浅探测 <2s；深探测由 healthCheck 运行期补齐）
    checkEnvironment: checkVideoEnvironment,
    deliverable: videoDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "video_render"],
    // 单一事实来源：shared/toolPermissions（index 与 install 共用防漂移）
    toolPermissions: videoToolPermissions,
  },
});

export default videoInstallPackage;
export * from "./manifestMeta";
export * from "./deliverable";
