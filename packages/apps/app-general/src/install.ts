import { defineApp, type AppPackageDefinition, type ExecutionPolicy } from "@ginkgolab/app-sdk";
import { generalSkillsResolver } from "./server/skills";
import { suggestedToolPermissions } from "@ginkgolab/app-kit";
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
// ===== 执行策略声明（RFC-2 F4.9 actionPolicies，TASK-117 补声明）=====
// plan-safe 四条件（F6.4）：P1 单点声明 / P2 modeScopes∋plan / P3 sideEffect=
// read-only / P4 requiredPermissions 无写能力词汇。两个动作均不要求权限
// （requiredPermissions 缺省 = 无权限要求），P4 自然成立。
const PLAN_SAFE_BUILD_OK: ExecutionPolicy = {
  policyVersion: 1,
  sideEffect: "read-only",
  modeScopes: ["plan", "build"],
};
const BUILD_ONLY_MUTATING: ExecutionPolicy = {
  policyVersion: 1,
  sideEffect: "mutating",
  modeScopes: ["build"],
};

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
      // 技能目录段（docs/skills-mechanism-plan.md）：应用自治组装——resolver
      // 与 use_skill 工具同一实例（目录可见面/正文口径一致）
      const skillsCatalog = generalSkillsResolver().list();
      return buildGeneralSystemPrompt(ctx, {
        hasSearch: Boolean(search),
        skillsCatalog,
      });
    },
    getTools: getGeneralTools,
    // A5/R6 旗舰演练：strict default-deny 的映射补齐——kit 静态建议快照（L0
    // `KIT_SUGGESTED_TOOL_PERMISSIONS`，与 dev 形态 index.ts 同源同值）。
    // 语义边界（评审 R2 修正）：信任通道（platform-seed）在 gateAppTools 直接
    // 短路、不读映射——映射的真实执法面是 **third-party 判定**（升级为第三方
    // 安装形态或 grants 判定时生效）与「映射完整性声明」。platform-seed 豁免
    // 自此降级为「安装面免握手」，不再作为工具面判定的唯一防线。
    toolPermissions: suggestedToolPermissions,
    dispatchAction: dispatchGeneralAction,
    // actionName → ExecutionPolicy（F4.9；Plan 档未登记动作一律 policy-missing
    // 拒，Build 档按 grants/approval 判定）：
    // - browser_status：列目录 + stat 投影，零写点 → read-only + plan-safe
    //   （RFC-2 附录 A 副作用粗判）；
    // - browser_capture_screenshot：截图文件写入 workspace/screenshots/ →
    //   mutating，Plan 档 mode-not-allowed 拒 + 引导切 Build。
    actionPolicies: {
      browser_status: PLAN_SAFE_BUILD_OK,
      browser_capture_screenshot: BUILD_ONLY_MUTATING,
    },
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
