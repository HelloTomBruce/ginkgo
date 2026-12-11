import { appRegistry } from "./registry";
import { isDevWorkspaceSource, resolveWorkspaceInstallDevApp } from "./workspaceAppsInstallDev";
import { loadAppsConfigWithFallback } from "./appConfigServer";
import {
  AppPackageManager,
  type InstalledAppLoadFailure,
} from "./packageManager";
import { getGinkgoHomeDir } from "@/lib/storagePaths";

/**
 * 应用启动引导：让「已安装应用」在进程重启后仍然可用。
 *
 * 之前的缺口：安装时把条目写进 `config/apps.json`，但注册表只按打包内的
 * 内置字典注册，重启后动态安装的应用既不在内存也不可切换（isRegistered=false）。
 *
 * 幂等单飞：Next 开发模式热重载会多次触发 instrumentation，必须只跑一次；
 * 整体失败**不抛出**——应用生态损坏不应让宿主起不来。
 */
export interface AppsBootstrapReport {
  storageRoot: string;
  /** 已注册应用 id（含停用） */
  registeredAppIds: string[];
  /** 其中处于启用状态的 id */
  enabledAppIds: string[];
  failures: InstalledAppLoadFailure[];
  /** 配置损坏等可降级问题的提示（UI 可展示） */
  warning?: string;
}

let bootstrapPromise: Promise<AppsBootstrapReport> | null = null;
let lastReport: AppsBootstrapReport | null = null;

/** 读取引导报告（未引导或引导失败时返回 null） */
export function getAppsBootstrapReport(): AppsBootstrapReport | null {
  return lastReport;
}

/** 某个应用的载入失败原因（供 GET /api/apps 展示） */
export function getAppLoadFailure(id: string): string | undefined {
  return lastReport?.failures.find((f) => f.id === id)?.message;
}

async function runBootstrap(): Promise<AppsBootstrapReport> {
  const storageRoot = getGinkgoHomeDir();
  const { config, warning } = await loadAppsConfigWithFallback();

  // 1. 重置注册表（幂等）：只登记顺序与启用态。应用定义注册见下一步。
  appRegistry.initFromConfig(config);

  // 1.5 dev 源码通道（bootstrap 服务端专属）：注册 install 合并定义
  //     （全量 server + 纯数据 client——manifestMeta/clientContract 服务端安全
  //     文件，无组件引用，RSC 双面安全）。clientEntry 在 dev 剥离（客户端
  //     插槽由 workspaceAppsClientDev 的 index 定义供给，不走 dist IIFE）。
  //     富化后注册表内每个应用都自带 server——runtimeServers 得以透传。
  //     生产路径跳过（应用由安装解析统一载入，server 本就随定义自带）。
  if (isDevWorkspaceSource()) {
    for (const entry of config.apps ?? []) {
      const installDef = resolveWorkspaceInstallDevApp(entry);
      if (!installDef) continue;
      appRegistry.register(
        {
          ...installDef,
          manifest: { ...installDef.manifest, clientEntry: undefined },
        },
        { enabled: entry.enabled !== false }
      );
    }
  }

  // 2. 载入配置声明的第三方应用（单个失败不阻断其余；dev 通道已注册的 id 跳过）
  const failures = await AppPackageManager.registerInstalledApps(config);

  const report: AppsBootstrapReport = {
    storageRoot,
    registeredAppIds: appRegistry.getRegisteredIds(),
    enabledAppIds: appRegistry.list().map((app) => app.manifest.id),
    failures,
    ...(warning ? { warning } : {}),
  };
  lastReport = report;

  if (warning) {
    console.warn(`[apps] 应用配置降级: ${warning}`);
  }
  console.log(
    `[apps] 已注册 ${report.registeredAppIds.length} 个应用` +
      `（启用 ${report.enabledAppIds.length} 个）` +
      (failures.length > 0 ? `，${failures.length} 个载入失败` : "")
  );
  for (const failure of failures) {
    console.warn(
      `[apps] 应用 [${failure.id}] 载入失败（${
        failure.packageName || "无 package"
      }）: ${failure.message}`
    );
  }

  if (report.registeredAppIds.length === 0) {
    // 空注册表 = 界面会落到中性兜底（列表为空、欢迎语提示"注册表不可用"）。
    // 这是配置/安装环境问题的确定性信号，必须显眼——否则只能等到用户发现
    // 应用中心是空的。常见成因：生产进程未设置 GINKGO_SEEDS_DIR（CLI 启动器
    // 之外的 `next start`）且 plugins 里没有已安装应用。
    console.error(
      "[apps] 注册表为空：未载入任何应用。请检查 " +
        "`config/apps.json` 条目、plugins 目录安装态，" +
        "以及（CLI 形态）GINKGO_SEEDS_DIR 是否指向 seeds/apps。"
    );
  }

  return report;
}

/**
 * 执行（或复用）启动引导。
 *
 * 调用点：`src/instrumentation.ts`（服务端启动）。
 * 测试可调用 `resetAppsBootstrapForTesting()` 后重新引导。
 */
export function bootstrapApps(): Promise<AppsBootstrapReport> {
  if (!bootstrapPromise) {
    bootstrapPromise = runBootstrap().catch((err: unknown) => {
      console.error("[apps] 启动引导失败（已忽略，宿主继续启动）:", err);
      const report: AppsBootstrapReport = {
        storageRoot: getGinkgoHomeDir(),
        registeredAppIds: [],
        enabledAppIds: [],
        failures: [],
        warning: err instanceof Error ? err.message : String(err),
      };
      lastReport = report;
      return report;
    });
  }
  return bootstrapPromise;
}

/** 测试专用：清空单飞状态，允许重新引导 */
export function resetAppsBootstrapForTesting(): void {
  bootstrapPromise = null;
  lastReport = null;
}
