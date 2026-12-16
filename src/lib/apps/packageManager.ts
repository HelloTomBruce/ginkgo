import fs from "node:fs/promises";
import path from "node:path";
import type {
  AppPermission,
  AppPackageDefinition,
  EnvCheckReport,
} from "@ginkgolab/app-sdk";
import {
  buildEnvCheckReport,
  checkAppCompatibility,
  diffUnacknowledgedPermissions,
  currentHostRuntime,
} from "@ginkgolab/app-sdk";
import { getPluginsDir, getConfigDir, getStoragePath } from "@/lib/storagePaths";
import { appRegistry, isSeededEntry } from "./registry";
import type { AppConfigFile } from "./registry";
import { loadAppsConfig, mutateAppsConfig } from "./appConfigServer";
import {
  ensurePluginsDir,
  resolveInstalledPackage,
  validatePackageSpec,
} from "./appSpec";
import {
  installAppPackage,
  removeAppPackage,
  resolveRuntimeNodeModules,
} from "./pluginTree";

export interface InstallResult {
  success: boolean;
  appId?: string;
  name?: string;
  message?: string;
  /** 失败码：供路由映射状态码（permissions_required / incompatible_app → 409） */
  code?:
    | "invalid_spec"
    | "permissions_required"
    | "install_failed"
    | "incompatible_app"
    | "full_access_required";
  /** 需要用户确认的权限（仅 code=permissions_required 时有值） */
  requiredPermissions?: AppPermission[];
  /**
   * 安装期环境校验报告（应用侧写逻辑、底座执行时机与守卫，**非阻断**）：
   * 在权限握手之前运行，409 与成功响应均携带，供安装面板渲染校验矩阵；
   * 未实现 checkEnvironment 的应用为 undefined（零回归）。
   */
  envCheck?: EnvCheckReport;
  /** required+missing 阻断项的人读摘要（仅 envCheck.status=missing_deps 时有值） */
  envWarning?: string;
}

/** 已安装应用的载入失败记录（供 GET /api/apps 展示，不阻断启动） */
export interface InstalledAppLoadFailure {
  id: string;
  packageName: string;
  message: string;
}

// ========== 进程内安装互斥：避免并发安装竞争同一 plugins 目录 ==========

let installChain: Promise<unknown> = Promise.resolve();

function withInstallLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = installChain.then(fn, fn);
  installChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// ========== 跨进程安装锁（D4：多副本共享 storage root 的并发防护） ==========

const INSTALL_LOCK_STALE_MS = 120_000;
const INSTALL_LOCK_WAIT_MAX_MS = 180_000;
const INSTALL_LOCK_POLL_MS = 250;

/**
 * plugins 目录级跨进程锁：O_EXCL 创建 + 轮询等待 + 陈旧抢占。
 * 进程内互斥仍由 withInstallLock 承担；此锁防「多副本共享 storage root 时
 * 并发写同一目录」（两次安装会争用同一批 staging/目录）。
 * 锁文件带 pid + 时间戳，持有者暴毙超过陈旧阈值后可被安全抢占。
 */
/**
 * plugins 目录跨进程互斥（导出给种子预装器复用：预装与 npm 安装写的是同一棵
 * 目录树与同一个 package.json，必须共用同一把锁，否则 rm/rename 与 npm reify
 * 交叠会随机失败）。
 */
export async function withPluginsDirLock<T>(fn: () => Promise<T>): Promise<T> {
  const pluginsDir = await ensurePluginsDir();
  const lockPath = path.join(pluginsDir, ".install-lock");
  const startedAt = Date.now();

  let handle: fs.FileHandle | undefined;
  for (;;) {
    handle = await fs.open(lockPath, "wx").catch(() => undefined);
    if (handle) break;
    if (Date.now() - startedAt > INSTALL_LOCK_WAIT_MAX_MS) {
      throw new Error("安装锁等待超时（另一安装进程长时间持锁）");
    }
    const stamp = await fs
      .readFile(lockPath, "utf-8")
      .then((s) => Number(s.split(" ")[1] ?? 0))
      .catch(() => 0);
    if (stamp > 0 && Date.now() - stamp > INSTALL_LOCK_STALE_MS) {
      await fs.rm(lockPath, { force: true }).catch(() => {});
      continue;
    }
    await new Promise((r) => setTimeout(r, INSTALL_LOCK_POLL_MS));
  }
  try {
    await handle.write(`${process.pid} ${Date.now()}`);
  } catch {
    /* 写时间戳失败不影响锁语义 */
  }

  try {
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(lockPath, { force: true }).catch(() => {});
  }
}

/**
 * 把第三方应用在 `manifest.lifecycle.onHealthCheck` 里声明的探测，
 * 适配到 `server.healthCheck`——运行时只有一条调用路径（见 capabilityNegotiator）。
 */
function adaptLifecycleHealthCheck(
  pkg: AppPackageDefinition
): AppPackageDefinition {
  const legacy = pkg.manifest.lifecycle?.onHealthCheck;
  if (!legacy || pkg.server.healthCheck) return pkg;
  return {
    ...pkg,
    server: { ...pkg.server, healthCheck: (ctx) => legacy(ctx) },
  };
}

/** 安装期环境校验超时守卫：探测逻辑归应用，执行守卫归底座 */
const ENV_CHECK_TIMEOUT_MS = 30_000;

/**
 * 执行应用的 `server.checkEnvironment`（应用侧写探测逻辑，底座执行）。
 *
 * - 未实现 → undefined（零回归，安装流程行为不变）；
 * - 超时/抛错 → **非阻断降级**为 degraded 单项报告（安装可继续，问题可见）；
 * - 结果附 `meta.durationMs`，供安装面板展示耗时。
 */
export async function runEnvironmentCheck(
  pkg: AppPackageDefinition,
  configDir: string,
  timeoutMs: number = ENV_CHECK_TIMEOUT_MS
): Promise<EnvCheckReport | undefined> {
  const probe = pkg.server.checkEnvironment;
  if (typeof probe !== "function") return undefined;
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const report = await Promise.race([
      probe({ configDir }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`环境校验超时（>${timeoutMs}ms，探测未在时限内返回）`)
            ),
          timeoutMs
        );
      }),
    ]);
    return {
      ...report,
      meta: { ...report.meta, durationMs: Date.now() - startedAt },
    };
  } catch (err: unknown) {
    console.warn(
      `[packageManager] 应用 [${pkg.manifest.id}] checkEnvironment 异常（降级为 degraded）:`,
      err instanceof Error ? err.message : String(err)
    );
    return buildEnvCheckReport([
      {
        id: "env-check",
        title: "环境校验执行",
        status: "degraded",
        required: false,
        detail: err instanceof Error ? err.message : String(err),
        remediationGuide: "安装后可经应用健康状态重试探测",
      },
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** required+missing 阻断项的人读摘要（envWarning） */
function summarizeEnvBlockers(
  report: EnvCheckReport
): string | undefined {
  if (report.status !== "missing_deps") return undefined;
  const blockers = report.items.filter(
    (i) => i.status === "missing" && i.required
  );
  if (blockers.length === 0) return undefined;
  return blockers
    .map((i) => `${i.title}${i.remediationGuide ? `（${i.remediationGuide}）` : ""}`)
    .join("；");
}

export class AppPackageManager {
  /** 确保插件安装目录存在且包含初始 package.json */
  static async ensurePluginsDir(): Promise<string> {
    return ensurePluginsDir();
  }

  /** 解析并载入已安装的应用包（薄委托，见 appSpec 的通道说明） */
  static async resolveInstalledPackage(
    packageName: string
  ): Promise<AppPackageDefinition> {
    return resolveInstalledPackage(packageName);
  }

  /**
   * D1 自愈：插件快照漂移（缺包 / 缺依赖）时，按配置声明的包名定向重装一次。
   *
   * 走的是与手动安装**同一条**路径（取物 → 解包 → 原子换入 → 闭包供给），
   * 因此不会出现「装的时候一种树、自愈时另一种树」。file: 形态不重装
   * （本地路径无 registry 语义）。跨进程锁 + 进程内互斥双重防护。
   */
  private static async repairInstalledSnapshot(
    packageName: string
  ): Promise<boolean> {
    if (!packageName || packageName.startsWith("file:")) return false;
    const pluginsDir = await this.ensurePluginsDir();

    // 快照存在性判据（v0.4.0 CI 实测新增）：插件树 package.json 必须声明过
    // 该依赖才算「安装过」。config/apps.json 的目录条目（seeded:false）只是
    // 元数据不是安装快照——自愈从 registry 拉"同 npm 版本"会把迁出后滞后于
    // 契约的旧版官方应用装进用户环境（CI 实测：三次 npm 重装直接挂起门禁）。
    try {
      const pluginsPkg = JSON.parse(
        await fs.readFile(path.join(pluginsDir, "package.json"), "utf8")
      ) as {
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      const declared =
        pluginsPkg.dependencies?.[packageName] ??
        pluginsPkg.optionalDependencies?.[packageName];
      if (!declared) {
        console.warn(
          `[apps] ${packageName} 无安装快照（插件树未声明该依赖，config 条目 ≠ 安装）——跳过 npm 自愈`
        );
        return false;
      }
    } catch {
      // 无 plugins/package.json = 空插件树：无快照可修
      console.warn(`[apps] ${packageName} 无安装快照（空插件树）——跳过 npm 自愈`);
      return false;
    }

    // 种子应用不走 npm 自愈：registry 上的版本可能落后于种子（官方应用已迁出
    // 平台仓，npm 形态滞后于契约）——种子漂移的修复路径是幂等种子预装
    // （instrumentation 每次启动先于 bootstrap 执行）。
    try {
      const config = await loadAppsConfig();
      const entry = config.apps.find((item) => item.package === packageName);
      if (entry && isSeededEntry(entry)) {
        console.warn(
          `[apps] 种子应用 [${entry.id}] 快照漂移：由种子预装修复（重启即幂等重装），跳过 npm 自愈`
        );
        return false;
      }
    } catch {
      // 配置不可读时按非种子处理（保持原自愈语义）
    }
    console.warn(
      `[apps] 自愈：插件快照载入失败，尝试重装 ${packageName}（按 manifest 重建依赖树）…`
    );
    return withInstallLock(() =>
      withPluginsDirLock(async () => {
        const outcome = await installAppPackage({
          pluginsDir,
          spec: packageName,
          runtimeNm: resolveRuntimeNodeModules(),
          expectedPackageName: packageName,
        });
        if (!outcome.ok) throw new Error(outcome.message);
        return true;
      })
    ).catch((err: unknown) => {
      console.warn(
        `[apps] 自愈安装失败 (${packageName}):`,
        err instanceof Error ? err.message : String(err)
      );
      return false;
    });
  }

  /**
   * 启动引导：把配置中非内置、且声明了 package 的条目载入注册表。
   *
   * 失败**不抛出**——单个应用包损坏/依赖缺失不应让宿主起不来；失败项汇总后由
   * `GET /api/apps` 展示为「未注册 + 原因」。
   * 载入失败时先尝试一次快照自愈（D1），仍失败才进 failures。
   */
  static async registerInstalledApps(
    config: AppConfigFile
  ): Promise<InstalledAppLoadFailure[]> {
    const failures: InstalledAppLoadFailure[] = [];
    const entries = Array.isArray(config?.apps) ? config.apps : [];
    // 同一配置 pass 内的重复 id 防御：无论后条是否已被注册（dev 通道先注册/
    // 前条安装解析成功），重复条目都是配置冒名/损坏，必须留痕而不是静默跳过
    const seenIds = new Set<string>();

    for (const entry of entries) {
      if (!entry?.id) continue;
      if (seenIds.has(entry.id)) {
        failures.push({
          id: entry.id,
          packageName: entry.package ?? "",
          message: "配置存在重复 id 条目（疑似冒名或配置损坏），已拒绝后条载入",
        });
        continue;
      }
      seenIds.add(entry.id);
      // dev 源码通道已在 initFromConfig 注册（workspace 合并形态）——生产路径
      // 注册表为空，本循环才是唯一注册来源（种子预装先于引导完成物理安装）
      if (appRegistry.has(entry.id)) continue;
      if (!entry.package) {
        failures.push({
          id: entry.id,
          packageName: "",
          message: "配置缺少 package 字段，无法载入",
        });
        continue;
      }

      // 过了守卫后 packageName 一定存在；捕获局部变量避免属性收窄在 await 后失效
      const packageName = entry.package;
      const loadAndRegister = async () => {
        const pkg = await this.resolveInstalledPackage(packageName);
        if (!pkg?.manifest?.id) {
          throw new Error("模块未导出合法的 manifest.id");
        }
        if (pkg.manifest.id !== entry.id) {
          throw new Error(
            `manifest.id (${pkg.manifest.id}) 与配置 id (${entry.id}) 不一致`
          );
        }
        // 平台 ↔ 应用版本契约（W1）：不兼容不注册，原因进入 failures（UI 可见）；
        // 0.4 兑现预告：未声明 engines/clientAbi 的包拒绝装载（兼容性不可静默未知）
        const compat = checkAppCompatibility(pkg.manifest, currentHostRuntime());
        if (!compat.ok) {
          throw new Error(`应用与平台不兼容：${compat.detail}`);
        }
        if (compat.unverified) {
          const field = compat.reason === "no-engines" ? "engines.platform" : "clientAbi";
          throw new Error(
            `应用 [${entry.id}] 未声明 ${field}（0.4 起拒绝装载未声明兼容字段的包）——` +
              "发布方请在 manifest 补充 engines.platform 与 clientAbi 后重新打包"
          );
        }
        appRegistry.register(adaptLifecycleHealthCheck(pkg), {
          enabled: entry.enabled !== false,
        });
      };

      try {
        await loadAndRegister();
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);

        // D1 自愈：快照漂移（依赖缺失）导致的载入失败，定向重装后重试一次。
        // 兼容性拒绝（未声明 engines/clientAbi、平台不匹配）不触发自愈——
        // 那不是快照损坏，重装只会把 registry 上的旧版反复拉回本地
        // （v0.4.0 回归实测：迁出应用的幽灵条目每重启拉一次 npm 旧版）
        let retryReason: string | undefined;
        const compatRejected = /未声明 engines|平台不兼容|clientAbi/.test(reason);
        const repaired = compatRejected
          ? false
          : await this.repairInstalledSnapshot(packageName).catch(() => false);
        if (repaired) {
          try {
            await loadAndRegister();
            console.warn(
              `[apps] 自愈成功：重装 ${entry.package} 后载入正常（此前：${reason}）`
            );
            continue;
          } catch (retryErr: unknown) {
            retryReason =
              retryErr instanceof Error ? retryErr.message : String(retryErr);
          }
        }

        failures.push({
          id: entry.id,
          packageName,
          message: repaired
            ? `自愈重装后仍载入失败：${retryReason}（初次失败：${reason}）`
            : reason,
        });
      }
    }

    return failures;
  }

  /**
   * 动态安装应用包。
   *
   * 安全约束（对应安装接口的三重闸门）：
   *   - spec 白名单校验（appSpec.validatePackageSpec），拒绝路径穿越与裸包名；
   *   - 内置 id 不可被覆盖；
   *   - 声明了 `permissions` 的包必须由调用方确认权限后才注册（两段握手，
   *     未确认时返回 code=permissions_required，包已落地但**不注册/不启用**）；
   *   - 进程内互斥，避免并发写同一 plugins 目录。
   */
  static async installPackage(
    packageSpec: string,
    options?: {
      enableImmediately?: boolean;
      mockPackage?: AppPackageDefinition;
      acknowledgedPermissions?: readonly string[];
      /** 用户已确认"未声明权限清单 = 本机完整访问权"（W3-L1 全权确认流） */
      acknowledgedFullAccess?: boolean;
    }
  ): Promise<InstallResult> {
    const validation = validatePackageSpec(packageSpec);
    if (!validation.ok) {
      return {
        success: false,
        code: "invalid_spec",
        message: `非法的应用包标识：${validation.reason}`,
      };
    }
    const spec = validation.value;

    return withInstallLock(async () => {
      const pluginsDir = await this.ensurePluginsDir();
      const configDir = getConfigDir();
      const workspaceDir = getStoragePath("data", "workspaces");

      // D4：跨进程锁——多副本共享 storage root 时防止并发写同一 plugins 目录
      return withPluginsDirLock(async () => {
        let loadedApp: AppPackageDefinition | undefined = options?.mockPackage;
        let packageName = spec.packageName ?? "";

      if (!loadedApp) {
        // 平台独占 plugins 树的唯一安装路径（取物 → 解包 → 原子换入 → 闭包供给）：
        // npm 只负责把 spec 解析成 tarball，不参与建树（见 pluginTree 模块注释）。
        const outcome = await installAppPackage({
          pluginsDir,
          spec: spec.spec,
          runtimeNm: resolveRuntimeNodeModules(),
          expectedPackageName: spec.packageName,
        });
        if (!outcome.ok) {
          return {
            success: false,
            code: "install_failed" as const,
            message: outcome.message,
          };
        }
        packageName = outcome.installed.packageName;

        try {
          loadedApp = await this.resolveInstalledPackage(packageName);
        } catch (err: unknown) {
          return {
            success: false,
            code: "install_failed" as const,
            message: `应用包载入失败: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      if (!loadedApp?.manifest?.id) {
        return {
          success: false,
          code: "install_failed",
          message: "非法的 Ginkgo 应用包：未找到有效的 manifest.id",
        };
      }

      const appId = loadedApp.manifest.id;

      // 安装预检（W1）：不兼容 → 回滚刚装的应用目录并返回 incompatible_app
      //（路由映射 409）。必须在写 apps.json / 注册之前完成——半兼容状态不能留盘。
      {
        const compat = checkAppCompatibility(
          loadedApp.manifest,
          currentHostRuntime()
        );
        if (!compat.ok) {
          if (!options?.mockPackage && packageName) {
            await removeAppPackage(pluginsDir, packageName).catch(() => {});
          }
          return {
            success: false,
            appId,
            code: "incompatible_app",
            message: compat.detail,
          };
        }
        if (compat.unverified) {
          console.warn(
            `[packageManager] 应用 [${appId}] 未声明 engines/clientAbi（兼容性未验证），已安装；` +
              "0.4 起未声明的包将被拒绝安装。"
          );
        }
      }

      // 平台种子应用不可被动态覆盖（防「装 A 冒名 B」覆盖平台自带能力；
      // 种子的升级走 CLI 版本升级 + 首启幂等预装，不走动态安装）
      const config = await loadAppsConfig();
      const existingEntry = config.apps.find((item) => item.id === appId);
      if (existingEntry && isSeededEntry(existingEntry)) {
        return {
          success: false,
          appId,
          code: "install_failed",
          message: `应用 id [${appId}] 属于平台种子应用，不允许被动态包覆盖`,
        };
      }

      // 全权确认握手（W3-L1）：未声明 permissions 的第三方应用 = 本机完整访问权
      // （服务端同进程、客户端同源）。平台种子豁免（信任自有应用）。用户未确认 →
      // 409 + fullAccess 标记，前端渲染"完整访问权"警告面板后带确认重试。
      if (
        !isSeededEntry(config.apps.find((item) => item.id === appId) ?? { id: appId }) &&
        !(loadedApp.manifest.permissions?.length) &&
        options?.acknowledgedFullAccess !== true
      ) {
        return {
          success: false,
          appId,
          code: "full_access_required",
          message:
            "该应用未声明权限清单：安装即授予本机完整访问权（服务端代码执行与文件/网络访问）。请确认后重试。",
        };
      }

      // 包名与 manifest.id 交叉校验（tarball/改名包防冒名）
      if (packageName && loadedApp.manifest.package && loadedApp.manifest.package !== packageName) {
        return {
          success: false,
          appId,
          code: "install_failed",
          message: `manifest.package (${loadedApp.manifest.package}) 与实际安装包 (${packageName}) 不一致`,
        };
      }

      // 环境校验（应用侧写、底座执行，非阻断）：放在权限握手**之前**运行，
      // 409 响应即可携带矩阵、与权限清单一并确认；超时/异常降级为 degraded。
      const envCheck = await runEnvironmentCheck(loadedApp, configDir);
      const envWarning = envCheck ? summarizeEnvBlockers(envCheck) : undefined;
      if (envWarning) {
        console.warn(
          `[packageManager] 应用 [${appId}] 环境校验存在阻断项（不拦截安装）：${envWarning}`
        );
      }

      // 权限握手：声明了 permissions 且未确认 → 不注册、不启用
      const unacknowledged = diffUnacknowledgedPermissions(
        loadedApp.manifest.permissions,
        options?.acknowledgedPermissions
      );
      if (unacknowledged.length > 0) {
        return {
          success: false,
          appId,
          name: loadedApp.manifest.name,
          code: "permissions_required",
          requiredPermissions: unacknowledged,
          ...(envCheck ? { envCheck } : {}),
          ...(envWarning ? { envWarning } : {}),
          message: `应用 [${loadedApp.manifest.name}] 申请了 ${unacknowledged.length} 项权限，需确认后才会启用`,
        };
      }

      // 执行应用自定义的 onInstall 生命周期钩子（在权限确认之后）
      if (typeof loadedApp.manifest.lifecycle?.onInstall === "function") {
        try {
          const installVerdict = await loadedApp.manifest.lifecycle.onInstall({
            workspaceDir,
            configDir,
            pluginsDir,
          });
          if (installVerdict && installVerdict.success === false) {
            return {
              success: false,
              appId,
              code: "install_failed",
              message: `应用 onInstall 初始化未通过: ${installVerdict.message || ""}`,
            };
          }
        } catch (err: unknown) {
          return {
            success: false,
            appId,
            code: "install_failed",
            message: `应用 onInstall 执行异常: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      const isEnabled = options?.enableImmediately !== false;
      appRegistry.register(loadedApp, { enabled: isEnabled });

      await mutateAppsConfig((config) => {
        const existingIndex = config.apps.findIndex((a) => a.id === appId);
        const newEntry = {
          id: appId,
          name: loadedApp?.manifest.name,
          package: packageName || spec.spec,
          enabled: isEnabled,
          builtin: false,
          // 留痕：安装来源（W3-L1c 审计/展示用；npm 裸名=registry，file:/http=tarball）
          installSource: (spec.kind === "npm" ? "registry" : "tarball") as
            | "registry"
            | "tarball",
          // 留痕：确认过的权限集合（审计用）
          ...(loadedApp?.manifest.permissions
            ? { permissions: [...loadedApp.manifest.permissions] }
            : {}),
          // 留痕：安装期环境校验快照（审计用，不参与运行时判定）
          ...(envCheck
            ? {
                envCheckSnapshot: {
                  status: envCheck.status,
                  checkedAt: new Date().toISOString(),
                  items: envCheck.items,
                },
              }
            : {}),
        };

        if (existingIndex >= 0) {
          config.apps[existingIndex] = newEntry;
        } else {
          config.apps.push(newEntry);
        }
      });

      return {
        success: true,
        appId,
        name: loadedApp.manifest.name,
        message: `应用 [${loadedApp.manifest.name}] 安装成功并已激活`,
        ...(envCheck ? { envCheck } : {}),
        ...(envWarning ? { envWarning } : {}),
      };
      });
    });
  }

  /**
   * 卸载已安装应用：钩子 → 摘包目录与声明 → 注销 → 配置移除。
   *
   * 「卸载」必须真的把包从 plugins 目录摘掉，否则磁盘上的第三方代码会一直
   * 留在进程可 import 的路径上。
   */
  static async uninstallPackage(
    appId: string
  ): Promise<{ success: boolean; message?: string; status?: number }> {
    const app = appRegistry.get(appId);
    const pluginsDir = await this.ensurePluginsDir();
    const configDir = getConfigDir();
    const workspaceDir = getStoragePath("data", "workspaces");

    const config = await loadAppsConfig();
    const entry = config.apps.find((item) => item.id === appId);

    // 平台种子应用不支持卸载（随 CLI 分发，首启会幂等重装；可改为停用）
    if (entry && isSeededEntry(entry)) {
      return {
        success: false,
        status: 400,
        message: `应用 [${appId}] 属于平台种子应用，不支持卸载（可改为停用）`,
      };
    }

    if (!app && !entry) {
      return { success: false, status: 404, message: `应用 [${appId}] 不存在` };
    }

    // 触发 onUninstall 生命周期钩子（失败不阻断卸载，但要留痕）
    if (app && typeof app.manifest.lifecycle?.onUninstall === "function") {
      try {
        await app.manifest.lifecycle.onUninstall({
          workspaceDir,
          configDir,
          pluginsDir,
        });
      } catch (err: unknown) {
        console.warn(`[packageManager] 应用 ${appId} onUninstall 钩子执行报错:`, err);
      }
    }

    // 真正摘掉磁盘上的包（仅对能从配置反查到包名的安装有效）：删目录 + 摘声明。
    // 共享闭包不回收——其余应用可能仍在用，且它是 runtime 的视图而非本包资产。
    const packageName = entry?.package;
    if (packageName) {
      try {
        await removeAppPackage(pluginsDir, packageName);
      } catch (err: unknown) {
        // 目录本就不在时也不阻断配置清理，但要留痕
        console.warn(
          `[packageManager] 移除 ${packageName} 的磁盘文件未成功（继续清理注册表）:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // 从注册表**注销**（不是仅停用：仅停用会让动作网关仍可通过 has() 守卫）
    appRegistry.unregister(appId);

    await mutateAppsConfig((cfg) => {
      cfg.apps = cfg.apps.filter((item) => item.id !== appId);
    });

    return { success: true, message: `应用 [${appId}] 已成功卸载` };
  }

  /** 启停应用 */
  static async toggleApp(
    appId: string,
    enabled: boolean
  ): Promise<{ success: boolean; message?: string; status?: number }> {
    // 先落盘再改内存：落盘失败不应造成「界面显示停用、运行时仍启用」
    try {
      await mutateAppsConfig((config) => {
        const target = config.apps.find((a) => a.id === appId);
        if (!target) {
          throw new Error(`应用 [${appId}] 不在配置清单中`);
        }
        target.enabled = enabled;
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        status: message.includes("不在配置清单") ? 404 : 500,
        message,
      };
    }

    const ok = appRegistry.setEnabled(appId, enabled);
    if (!ok) {
      return {
        success: false,
        status: 404,
        message: `应用 [${appId}] 未注册，无法切换启用态`,
      };
    }
    return { success: true };
  }
}

/** 供诊断：读取原始配置（损坏时抛出，调用方决定降级策略） */
export async function readRawAppsConfig(): Promise<AppConfigFile> {
  return loadAppsConfig();
}

/** 供诊断：插件目录绝对路径 */
export function describePluginsDir(): string {
  return path.resolve(getPluginsDir());
}
