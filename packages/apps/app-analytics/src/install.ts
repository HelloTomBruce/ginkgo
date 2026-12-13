import path from "node:path";
import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { createDatasourceManager, type DatasourceManager } from "@ginkgolab/datasources";
import { analyticsManifest } from "./manifestMeta";
import { analyticsClientData } from "./clientContract";
import {
  analyticsDeliverable,
  createAnalyticsServer,
  dashboardStore,
  refreshDashboard,
  createAppMethodology,
  type AnalyticsArtifactServices,
} from "./server";
import { resolveAnalyticsStorageDirs } from "./server/storage";

/**
 * npm 安装入口（发布形态根出口 "." → dist/install.js）。
 *
 * 安装链路：应用中心 / `config/apps.json` 声明（package 指向本包）
 * → 宿主 bootstrap 经 plugins 目录 `resolve(裸包名)` 加载本默认导出
 * → `appRegistry.register` 注册（单一应用模型迁移 Phase 4 宿主切换后生效）。
 *
 * 与 workspace 静态定义（src/index.ts + 宿主组合根 analyticsRuntime）的关键
 * 差异：**运行时依赖全部内移，包内装配与宿主组合根「配置同源」**——
 * - datasources 管理器：包内经存储根（环境变量契约）解析 config/datasources.json
 *   自建单例（与宿主 src/lib/datasources.ts 同一 createDatasourceManager 工厂
 *   与 globalThis 防热重载模式）；
 * - 方法论库 / 认证口径 / 跨源注册表：createAnalyticsServer 缺省装配 +
 *   createAppMethodology 随存储根解析；
 * - 产物服务：dashboardStore / refreshDashboard 本就是包内存储根单例，直接接线。
 *
 * 客户端契约保持纯数据（clientContract）；AnalysisCanvas / dashboardLibrary 等
 * 运行期插槽经 client-runtime IIFE（manifest.clientEntry）动态加载合并
 * （app-ppt 同款双通道）。
 */
export const analyticsInstallPackage: AppPackageDefinition = defineApp({
  manifest: {
    ...analyticsManifest,
    /** npm 包名（宿主据此在 plugins 目录定位包与客户端入口） */
    package: "@ginkgolab/app-analytics",
    /** 客户端组件入口（IIFE，全局名 __GINKGO_PLUGIN__） */
    clientEntry: "dist/client-runtime.global.js",
  },
  client: analyticsClientData,
  server: {
    ...createAnalyticsServer({
      datasources: getInstalledDatasourceManager(),
      methodology: createAppMethodology(
        resolveAnalyticsStorageDirs().methodologyDir
      ).library,
      artifacts: getInstalledArtifactServices(),
    }),
    // 交付物契约声明在应用 server 契约上（finish_task 终态语义）
    deliverable: analyticsDeliverable,
  },
});

export default analyticsInstallPackage;
export * from "./manifestMeta";

/**
 * 安装形态的 datasources 管理器单例（模块级 + globalThis 双保险，防 Next 场景
 * 热重载多实例）。存储根解析与宿主组合根同源（GINKGO_HOME / GINKGO_DATA_DIR →
 * GINKGO_RESOLVED_HOME → cwd，见 storage.ts）——宿主显式配置存储根时，安装形态
 * 与内置形态读写同一份 config/datasources.json 与 data/files。
 *
 * 单例语义核对（方案 §9 风险登记册）：管理器实例无跨实例共享状态需求
 * （配置缓存 + 连接缓存均实例内聚），安装形态独立进程/独立实例不与宿主形态
 * 同时共存（二选一的运行形态），双实例风险仅存在于测试并挂场景。
 */
function getInstalledDatasourceManager(): DatasourceManager {
  const globalForDatasources = globalThis as unknown as {
    __ginkgo_analytics_datasources__?: DatasourceManager;
  };
  if (!globalForDatasources.__ginkgo_analytics_datasources__) {
    const dirs = resolveAnalyticsStorageDirs();
    globalForDatasources.__ginkgo_analytics_datasources__ = createDatasourceManager({
      configPath: path.join(dirs.configDir, "datasources.json"),
      filesDir: path.join(dirs.dataDir, "files"),
      // 与宿主 src/lib/datasources.ts 同一份秘密目录，禁用配置里的明文口令
      secretsDir: dirs.secretsDir,
    });
  }
  return globalForDatasources.__ginkgo_analytics_datasources__;
}

/** 安装形态的产物服务（包内 dashboardStore / refreshDashboard 存储根单例接线） */
function getInstalledArtifactServices(): AnalyticsArtifactServices {
  return {
    dashboards: dashboardStore as unknown as AnalyticsArtifactServices["dashboards"],
    refreshDashboard:
      refreshDashboard as unknown as AnalyticsArtifactServices["refreshDashboard"],
  };
}
