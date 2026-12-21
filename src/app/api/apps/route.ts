import { NextResponse, connection } from "next/server";
import { appRegistry } from "@/lib/apps/registry";
import { loadAppsConfigWithFallback } from "@/lib/apps/appConfigServer";
import type { AppConfigEntry } from "@/lib/apps/registry";
import { isSeededEntry } from "@/lib/apps/registry";
import {
  bootstrapApps,
  getAppLoadFailure,
  getAppsBootstrapReport,
} from "@/lib/apps/bootstrap";
import { checkAppHealth } from "@/lib/apps/capabilityNegotiator";
import { collectPendingRestartApps } from "@/lib/apps/appUpdater";
import { mergeAppStateIntoEntries } from "@/lib/apps/appStateStore";
import { buildClientProjection } from "@/lib/apps/clientProjection";
import {
  isDevAppsEnabled,
  listDevLinks,
  type DevLinkRecord,
} from "@/lib/apps/devLinks";
import type { AppHealthCheckResult } from "@ginkgolab/app-sdk";

/** 应用未注册且无明确失败原因时的兜底说明 */
const NOT_REGISTERED_HINT =
  "应用未注册：可能是包未安装、载入失败或未在启动引导中完成注册";

/**
 * 获取所有应用列表及其配置与健康状态
 * GET /api/apps
 *
 * 列表事实来源是**磁盘配置**（`config/apps.json`），注册表只提供「是否已注册 /
 * 是否启用 / 健康自检」这类运行时事实。两者不再各说各话。
 */
export async function GET() {
  // 动态守卫：目录读取运行期注册表与磁盘配置，禁止构建期预渲染（否则
  // devLinked 徽标/目录清单会被冻结在 build 时刻——dev-status 已实测过该坑）
  await connection();
  // 幂等引导：instrumentation 已在启动期执行；测试/边缘启动路径在此兜底
  await bootstrapApps();

  const { config, warning } = await loadAppsConfigWithFallback();
  // 运行态展示字段（installSource 等）在 data/apps-state.json（D2 分离）——
  // 合并后保持响应形状不变，UI 零改动（state 优先，config 残留兜底）
  const configWithState = {
    ...config,
    apps: await mergeAppStateIntoEntries(config.apps),
  };
  const report = getAppsBootstrapReport();
  const devEnabled = isDevAppsEnabled();
  const devRecords = devEnabled ? listDevLinks() : [];
  const devLinkedIds = new Set(
    devRecords.filter((record) => record.status === "ready" && record.appId).map((record) => record.appId as string)
  );

  const buildItem = async (source: {
    id: string;
    name?: string;
    package?: string;
    enabled?: boolean;
    builtin?: boolean;
    installSource?: "registry" | "tarball";
  }) => {
      const app = appRegistry.get(source.id);
      const isRegistered = Boolean(app);
      const isEnabled = appRegistry.isAppEnabled(source.id);

      let health: AppHealthCheckResult = {
        healthy: true,
        status: "ready",
        message: "就绪",
      };

      if (app) {
        health = await checkAppHealth(app);
      } else {
        health = {
          healthy: false,
          status: "missing_deps",
          message: NOT_REGISTERED_HINT,
        };
      }

      return {
        id: source.id,
        name: app?.manifest.name || source.name || source.id,
        description: app?.manifest.description || "",
        icon: app?.manifest.icon || "Bot",
        category: app?.manifest.category,
        package: source.package,
        enabled: isEnabled,
        // “内置”语义收敛：seeded 条目（出厂种子）才显示内置徽章——
        // 0.3.x 的 builtin 字段已废弃，缺失即非内置（迁移见 appConfigServer）
        builtin: isSeededEntry(source as AppConfigEntry),
        /** 安装来源（W3-L1c）：应用中心展示"来源标签"（registry/tarball/内置无） */
        installSource: source.installSource,
        /** 本地开发链接（GINKGO_DEV_APPS=1 时由 ginkgo dev/link 注入） */
        devLinked: devLinkedIds.has(source.id),
        isRegistered,
        /** 载入失败原因（仅未注册时有值），供 UI 展示可操作信息 */
        loadError: isRegistered ? undefined : getAppLoadFailure(source.id),
        health,
        /**
         * 客户端目录投影：npm 安装的第三方应用只在服务端 bootstrap 注册——
         * 浏览器侧经本字段补注册进客户端 registry（纯数据，组件/函数已剥离，
         * 见 clientProjection.ts）。内置应用同样返回，客户端以本地定义为准。
         */
        ...(app
          ? {
              manifest: app.manifest,
              clientProjection: buildClientProjection(app.client, {
                hasClientEntry: Boolean(app.manifest.clientEntry),
              }),
            }
          : {}),
      };
  };

  const items = await Promise.all(configWithState.apps.map(buildItem));

  // 待重启集合（动作驱动，docs/app-update-plan.md §4.4 演进）：更新 commit
  // 成功才标记、重启自然清零——UI 据此显示「x.y.z · 待重启」徽标
  // （非阻断，失败按无徽标处理）
  let pendingRestartMap: Map<string, string> | undefined;
  try {
    const pending = await collectPendingRestartApps();
    if (pending.length > 0) {
      pendingRestartMap = new Map(pending.map((p) => [p.appId, p.diskVersion]));
    }
  } catch {
    // 非阻断
  }

  // dev-link 合并：链接成功的 appId 若不在 config/apps.json（纯本地开发、
  // 从未安装），按链接定义追加条目；已覆盖配置条目的在上面的循环里已带上
  // devLinked 标记。写操作（安装/卸载/启停）对 linked app 由各自路由拒绝。
  const configIds = new Set(configWithState.apps.map((entry) => entry.id));
  for (const record of devRecords) {
    if (record.status !== "ready" || !record.appId || configIds.has(record.appId)) {
      continue;
    }
    const app = appRegistry.get(record.appId);
    if (!app) continue;
    items.push(
      await buildItem({
        id: record.appId,
        name: app.manifest.name,
        package: record.packageName,
        enabled: true,
        builtin: false,
      })
    );
  }

  // 链接诊断信息单独给出（不伪造 app 条目）：失败项 + 全量清单（App Center
  // dev-link 面板与 CLI 日志共用同一事实）
  const devLinkDiagnostics = devRecords
    .filter((record): record is DevLinkRecord & { error: string } => record.status === "error")
    .map((record) => ({
      path: record.appRoot,
      ...(record.appId ? { appId: record.appId } : {}),
      error: record.error ?? "未知错误",
    }));
  const devLinkList = devRecords.map((record) => ({
    ...(record.appId ? { appId: record.appId } : {}),
    path: record.appRoot,
    status: record.status,
    ...(record.error ? { error: record.error } : {}),
  }));

  const decoratedItems = pendingRestartMap
    ? items.map((item) => {
        const diskVersion = pendingRestartMap.get(item.id);
        return diskVersion
          ? { ...item, pendingRestart: true, diskVersion }
          : item;
      })
    : items;

  return NextResponse.json({
    apps: decoratedItems,
    activeCount: appRegistry.list().length,
    ...(warning ? { warning } : {}),
    ...(report?.failures.length ? { loadFailures: report.failures } : {}),
    ...(devEnabled
      ? {
          devMode: true,
          devLinks: devLinkList,
          ...(devLinkDiagnostics.length ? { devLinkErrors: devLinkDiagnostics } : {}),
        }
      : {}),
  });
}
