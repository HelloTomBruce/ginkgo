import path from "node:path";
import { appRegistry, isSeededEntry } from "./registry";
import { isDevWorkspaceSource, resolveWorkspaceInstallDevApp } from "./workspaceAppsInstallDev";
import { loadAppsConfigWithFallback } from "./appConfigServer";
import { migrateRuntimeFieldsToState } from "./appStateStore";
import { AppPackageManager, type InstalledAppLoadFailure } from "./packageManager";
import { runEnvironmentCheck } from "./envCheckRunner";
import { withPluginsDirLock } from "./appTreeLocks";
import { getGinkgoHomeDir, getConfigDir, getPluginsDir } from "@/lib/storagePaths";
import { sweepOrphanPluginArtifacts } from "./pluginTree";
import {
  isDevAppsEnabled,
  resolveDevLinkPaths,
  recordDevLink,
  listDevLinks,
  type DevLinkRecord,
} from "./devLinks";
import { loadDevApp, type DevAppLoadSuccess } from "./devAppLoader";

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
  /** dev-link 模式摘要（GINKGO_DEV_APPS=1 时才有意义） */
  devLinks?: { ready: number; failed: number; source: string };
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

  // 1.2 运行态字段迁移（D2 状态/配置分离，幂等）：历史版本把 seedVersion/
  //     envCheckSnapshot/installSource/permissions 写在 config 条目上——搬到
  //     data/apps-state.json 并清洗 config 为纯声明（兼容窗口语义见 appStateStore）。
  //     非阻断：迁移失败不影响应用载入（兼容读仍在），下次启动重试。
  try {
    const migration = await migrateRuntimeFieldsToState();
    if (migration.migratedApps > 0) {
      console.log(
        `[apps] 运行态字段已迁移到 data/apps-state.json（${migration.migratedApps} 个应用 / ${migration.migratedFields} 个字段）`
      );
    }
  } catch (err: unknown) {
    console.warn(
      "[apps] 运行态字段迁移失败（兼容读仍在，下次启动重试）:",
      err instanceof Error ? err.message : String(err)
    );
  }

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

  // 1.6 启动期孤儿清扫：更新/安装事务中途崩溃留下的备份与 staging 目录
  //     （非阻断——清扫失败不影响应用载入，下次启动重试）。
  //     持与安装/更新同一把跨进程锁：多副本共享 storage root 时，防止本副本
  //     清扫误删另一副本在途事务的 .update-backup-*（否则对端 rollback 的
  //     rename 会失败且 appRoot 已被 fs.rm → 应用树丢失）。
  try {
    const swept = await withPluginsDirLock(() =>
      sweepOrphanPluginArtifacts(getPluginsDir())
    );
    if (swept.length > 0) {
      console.warn(
        `[apps] 已清扫 ${swept.length} 个孤儿事务目录（上次更新/安装未正常收尾）: ` +
          swept.map((p) => path.basename(p)).join(", ")
      );
    }
  } catch (err: unknown) {
    console.warn(
      "[apps] 孤儿事务目录清扫失败（已忽略）:",
      err instanceof Error ? err.message : String(err)
    );
  }

  // 2. 载入配置声明的第三方应用（单个失败不阻断其余；dev 通道已注册的 id 跳过）
  const failures = await AppPackageManager.registerInstalledApps(config);

  // 2.5 dev-link 通道：仅 GINKGO_DEV_APPS=1 时
  //     加载外仓链接应用（CLI supervisor 传入的临时路径或 config/dev-apps.json）。
  //     linked 按 manifest.id 覆盖同 id 的已安装非种子应用（类似 npm link），
  //     种子应用 id 不可覆盖；冲突/失败只记录不阻断其余应用与平台启动。
  let devLinkSummary: AppsBootstrapReport["devLinks"];
  if (isDevAppsEnabled()) {
    devLinkSummary = await registerDevLinkedApps(config);
  }

  const report: AppsBootstrapReport = {
    storageRoot,
    registeredAppIds: appRegistry.getRegisteredIds(),
    enabledAppIds: appRegistry.list().map((app) => app.manifest.id),
    failures,
    ...(warning ? { warning } : {}),
    ...(devLinkSummary ? { devLinks: devLinkSummary } : {}),
  };
  lastReport = report;

  if (warning) {
    console.warn(`[apps] 应用配置降级: ${warning}`);
  }
  console.log(
    `[apps] 已注册 ${report.registeredAppIds.length} 个应用` +
      `（启用 ${report.enabledAppIds.length} 个）` +
      (failures.length > 0 ? `，${failures.length} 个载入失败` : "") +
      (devLinkSummary
        ? `，dev-link 就绪 ${devLinkSummary.ready}/失败 ${devLinkSummary.failed}（来源: ${devLinkSummary.source}）`
        : "")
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
 * dev-link 通道：加载并注册外仓链接应用（仅 dev 门禁开启时被调用）。
 *
 * 规则：
 * - 临时路径（GINKGO_DEV_APP_PATHS）优先于 config/dev-apps.json；
 * - 同 id 冲突的两个链接**都不生效**（避免不确定覆盖）；
 * - 种子应用 id 不可覆盖；已安装非种子应用被 linked 覆盖（安装目录不动，
 *   unlink 后重启即回退安装版）；
 * - 权限/兼容性/环境检查在 loader 内完成；这里只做冲突裁决与注册。
 */
async function registerDevLinkedApps(
  config: Awaited<ReturnType<typeof loadAppsConfigWithFallback>>["config"]
): Promise<NonNullable<AppsBootstrapReport["devLinks"]>> {
  const { paths, source, warnings } = await resolveDevLinkPaths();
  for (const warn of warnings) {
    console.warn(`[apps] dev-link: ${warn}`);
  }
  if (paths.length === 0) return { ready: 0, failed: 0, source };

  // 逐目录加载（顺序保持日志可读；单个失败不阻断其余）
  const loaded: DevAppLoadSuccess[] = [];
  for (const linkPath of paths) {
    const result = await loadDevApp(linkPath);
    if (result.ok) {
      if (result.compatWarning) {
        console.warn(`[apps] dev-link [${result.packageName}]: ${result.compatWarning}`);
      }
      loaded.push(result);
    } else {
      console.warn(`[apps] dev-link 载入失败（${result.appRoot}）: ${result.error}`);
    }
  }

  // 同 id 冲突裁决：两个链接解析出同一 appId → 都标记为冲突错误
  const byId = new Map<string, DevAppLoadSuccess>();
  for (const result of loaded) {
    const id = result.app.manifest.id;
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, result);
      continue;
    }
    const conflictError = `appId "${id}" 与另一个链接冲突（${prev.appRoot}），两个链接均不生效`;
    for (const dup of [prev, result]) {
      const record: DevLinkRecord = {
        appRoot: dup.appRoot,
        packageName: dup.packageName,
        entryPath: dup.entryPath,
        ...(dup.clientEntryPath ? { clientEntryPath: dup.clientEntryPath } : {}),
        status: "error",
        error: conflictError,
      };
      recordDevLink(record);
    }
    console.warn(`[apps] dev-link: ${conflictError}`);
    byId.delete(id);
  }

  // 注册：任意已有 id（含种子）都允许覆盖——dev-link 是显式开发者意图，
  // 迁出后的种子应用（analytics 等）开发工作流即「dev-link 覆盖种子安装」；
  // 新 id 追加。种子覆盖打专属标记与 warn（可诊断，config 种子标记不动）
  let ready = 0;
  for (const result of byId.values()) {
    const appId = result.app.manifest.id;
    const existingEntry = config.apps.find((item) => item.id === appId);
    const overridesSeeded = existingEntry !== undefined && isSeededEntry(existingEntry);
    // 环境检查（非阻断，与安装链路同一探测实现）
    try {
      const envCheck = await runEnvironmentCheck(result.app, getConfigDir());
      if (envCheck?.status === "missing_deps") {
        const missing = envCheck.items
          .filter((item) => item.status === "missing")
          .map((item) => item.title)
          .join("、");
        console.warn(
          `[apps] dev-link [${appId}] 环境校验存在缺失项（不拦截加载）：${missing || envCheck.status}`
        );
      }
    } catch {
      // 探测异常不影响加载
    }
    if (!result.app.manifest.permissions?.length) {
      console.warn(
        `[apps] dev-link [${appId}] 未声明权限清单：加载即授予本机完整访问权（服务端代码执行与文件/网络访问）——dev 模式下由显式命令视为授权`
      );
    }
    appRegistry.register(result.app, {
      enabled: existingEntry ? existingEntry.enabled !== false : true,
    });
    recordDevLink({
      appRoot: result.appRoot,
      appId,
      packageName: result.packageName,
      entryPath: result.entryPath,
      ...(result.clientEntryPath ? { clientEntryPath: result.clientEntryPath } : {}),
      status: "ready",
      ...(existingEntry ? { overrideInstalled: true } : {}),
      ...(overridesSeeded ? { overrideSeeded: true } : {}),
    });
    if (overridesSeeded) {
      console.warn(
        `[apps] dev-link [${appId}] 已覆盖同 id 种子应用（config 种子标记不动；无 dev-link 的启动仍走种子安装）`
      );
    } else if (existingEntry) {
      console.log(`[apps] dev-link [${appId}] 已覆盖同 id 已安装应用（${result.appRoot}）`);
    }
    ready += 1;
  }

  const failed = listDevLinks().filter((record) => record.status === "error").length;
  return { ready, failed, source };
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
