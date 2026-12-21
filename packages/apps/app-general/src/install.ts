import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { generalManifest } from "./manifestMeta";
import { generalClientData } from "./clientContract";
import { buildGeneralSystemPrompt } from "./prompt";
import {
  getGeneralTools,
  dispatchGeneralAction,
  onSessionEnd,
  checkGeneralHealth,
  loadWebSearchConfig,
} from "./server";

/**
 * npm 安装入口（发布形态根出口 "." → dist/install.js）。
 *
 * 安装链路：应用中心 / `config/apps.json` 声明（package 指向本包）
 * → 宿主 bootstrap 经 plugins 目录 `resolve(裸包名)` 加载本默认导出
 * → `appRegistry.register` 注册（CLI 种子预装同走本入口，Phase 4）。
 *
 * 与 workspace 完整定义（src/index.ts）的关键差异（app-ppt 同款）：
 * - **工具装配随定义自带**（getTools/dispatchAction/onSessionEnd/healthCheck，
 *   复用 ./server 既有装配，零实现分叉）——安装形态没有宿主 runtimeServers
 *   分支，静态契约即运行时全量（本入口仅服务端加载，无客户端 bundle 边界约束）；
 * - **客户端契约保持纯数据**（clientContract，无组件引用）：安装形态的工作台
 *   由宿主通用文件产物工作台（FilesWorkbenchPanel）兜底，待 client-runtime
 *   IIFE 通道接入后升级为组件工作台。
 */
export const generalInstallPackage: AppPackageDefinition = defineApp({
  manifest: {
    ...generalManifest,
    /** npm 包名（宿主据此在 plugins 目录定位包与客户端入口——client-entry
     * 路由要求 clientEntry + package 双字段齐备，缺 package 即 404；
     * analytics/ppt/video 同款声明） */
    package: "@ginkgolab/app-general",
  },
  client: generalClientData,
  server: {
    // 评审 O2 同源化：web_search 可用性按 loadWebSearchConfig 实际装配结果
    // 传入 prompt（未配置搜索后端 → prompt 不再宣称不存在的工具）
    buildSystemPrompt: async (ctx) => {
      const search = await loadWebSearchConfig();
      return buildGeneralSystemPrompt(ctx, { hasSearch: Boolean(search) });
    },
    getTools: getGeneralTools,
    dispatchAction: dispatchGeneralAction,
    // 会话终止钩子：释放该会话的浏览器工具装配缓存（dsh 空闲驱逐兜底）
    onSessionEnd,
    // diagram 能力就绪度由应用自治探测（python3 / sharp / 资产完整性）
    healthCheck: checkGeneralHealth,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "browser", "diagram"],
  },
});

export default generalInstallPackage;
export * from "./manifestMeta";
