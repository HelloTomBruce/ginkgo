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
 * 安装形态的 datasources 管理器获取器（批次 C，W2 Step 1）。
 *
 * **canonical 单例优先**：宿主组合根（src/lib/datasources.ts）把管理器挂在
 * `globalThis.__ginkgo_datasources__`——平台运行态里应用与宿主同进程，直接复用
 * 同一实例（同一配置缓存/连接缓存/秘密接线）。旧实现自建副本，配置虽有 mtime
 * 失效兜底，但连接池与 secrets 行为分裂过（W4 之前副本没有 secretsDir）。
 *
 * 仅当宿主单例不存在（应用被独立使用/测试直跑，无宿主进程）时才自建——自建副本
 * 挂在 `__ginkgo_analytics_datasources__`，与宿主命名空间隔离，防 Next 热重载多实例。
 */
export function getInstalledDatasourceManager(): DatasourceManager {
  const globalForDatasources = globalThis as unknown as {
    /** 宿主 canonical 单例（src/lib/datasources.ts 写入） */
    __ginkgo_datasources__?: DatasourceManager;
    __ginkgo_analytics_datasources__?: DatasourceManager;
  };
  const hostSingleton = globalForDatasources.__ginkgo_datasources__;
  if (hostSingleton) return hostSingleton;

  if (!globalForDatasources.__ginkgo_analytics_datasources__) {
    const dirs = resolveAnalyticsStorageDirs();
    globalForDatasources.__ginkgo_analytics_datasources__ = createDatasourceManager({
      configPath: path.join(dirs.configDir, "datasources.json"),
      filesDir: path.join(dirs.dataDir, "files"),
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
