import fs from "node:fs/promises";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import type {
  AppPermission,
  AppPackageDefinition,
  EnvCheckReport,
} from "@ginkgolab/app-sdk";
import { checkAppCompatibility, currentHostRuntime } from "@ginkgolab/app-sdk";
import { getPluginsDir, getConfigDir, getStoragePath } from "@/lib/storagePaths";
import { appRegistry, isSeededEntry } from "./registry";
import type { AppConfigFile } from "./registry";
import { loadAppsConfig, mutateAppsConfig } from "./appConfigServer";
import { assertAppHandshake } from "./appHandshake";
import { getDevLinkByAppId, isDevAppsEnabled } from "./devLinks";
import {
  ensurePluginsDir,
  loadModuleFromFile,
  resolveInstalledPackage,
  validatePackageSpec,
} from "./appSpec";
import {
  appPackageDir,
  appRootDir,
  beginAppTreeTransaction,
  commitStagedPackage,
  disposeStagedAppPackage,
  installAppPackage,
  removeAppPackage,
  resolveRuntimeNodeModules,
  stageAppPackage,
} from "./pluginTree";
import {
  executeUpdatePackage,
  readInstalledAppVersion,
  type UpdateOptions,
  type UpdateResult,
} from "./appUpdater";
import { withInstallLock, withPluginsDirLock } from "./appTreeLocks";
import { runEnvironmentCheck, summarizeEnvBlockers } from "./envCheckRunner";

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

/** 更新结果（updatePackage；失败码由路由映射状态码） */

/** 已安装应用的载入失败记录（供 GET /api/apps 展示，不阻断启动） */
export interface InstalledAppLoadFailure {
  id: string;
  packageName: string;
  message: string;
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
      // per-app 声明（阶段 3a）：该应用的私有树 package.json 记了它自己
      const appPkg = JSON.parse(
        await fs.readFile(path.join(appRootDir(pluginsDir, packageName), "package.json"), "utf8")
      ) as {
        dependencies?: Record<string, string>;
      };
      const declared = appPkg.dependencies?.[packageName];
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
        // ===== 共享后置：envCheck → onInstall → register → 配置落盘 =====
        // （三条路径——mock / legacy / staged——握手全部通过后汇入此处）
        const finalize = async (
          loadedApp: AppPackageDefinition,
          packageName: string,
          installSource: "registry" | "tarball",
          precomputed?: { envCheck?: EnvCheckReport; envWarning?: string },
        ): Promise<InstallResult> => {
          const appId = loadedApp.manifest.id;
          const envCheck =
            precomputed?.envCheck ?? (await runEnvironmentCheck(loadedApp, configDir));
          const envWarning =
            precomputed?.envWarning ??
            (envCheck ? summarizeEnvBlockers(envCheck) : undefined);
          if (envWarning) {
            console.warn(
              `[packageManager] 应用 [${appId}] 环境校验存在阻断项（不拦截安装）：${envWarning}`
            );
          }

          // onInstall（全部握手与物理落地完成后）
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
              installSource,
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
        };

        // ===== mockPackage 通道（测试/离线注入；不经插件树物理安装）=====
        const mocked = options?.mockPackage;
        if (mocked) {
          if (!mocked?.manifest?.id) {
            return {
              success: false,
              code: "install_failed",
              message: "非法的 Ginkgo 应用包：未找到有效的 manifest.id",
            };
          }
          const config = await loadAppsConfig();
          // mock 通道定义已载入（无「握手前执行包代码」信任边界），先跑 envCheck
          // 以便 409 与成功响应都能附带报告（保持既有语义）。
          const envCheck = await runEnvironmentCheck(mocked, configDir);
          const envWarning = envCheck ? summarizeEnvBlockers(envCheck) : undefined;
          if (envWarning) {
            console.warn(
              `[packageManager] 应用 [${mocked.manifest.id}] 环境校验存在阻断项（不拦截安装）：${envWarning}`
            );
          }
          const verdict = assertAppHandshake(
            {
              id: mocked.manifest.id,
              name: mocked.manifest.name,
              version: mocked.manifest.version,
              package: mocked.manifest.package,
              permissions: mocked.manifest.permissions as string[] | undefined,
              engines: mocked.manifest.engines as { platform?: string } | undefined,
              clientAbi: mocked.manifest.clientAbi,
            },
            config,
            {
              acknowledgedPermissions: options?.acknowledgedPermissions,
              acknowledgedFullAccess: options?.acknowledgedFullAccess,
              expectedPackageName: spec.packageName ?? undefined,
            }
          );
          if (!verdict.ok) {
            return {
              success: false,
              appId: verdict.appId,
              ...(verdict.name ? { name: verdict.name } : {}),
              code: verdict.code,
              ...(verdict.requiredPermissions ? { requiredPermissions: verdict.requiredPermissions } : {}),
              ...(envCheck ? { envCheck } : {}),
              ...(envWarning ? { envWarning } : {}),
              message: verdict.message,
            };
          }
          return finalize(
            mocked,
            spec.packageName ?? "",
            spec.kind === "npm" ? "registry" : "tarball",
            { envCheck, envWarning }
          );
        }

        // ===== 真实路径：stage → 握手前置（纯数据，盘上零写入）→ commit =====
        const stagedOutcome = await stageAppPackage({
          pluginsDir,
          spec: spec.spec,
          runtimeNm: resolveRuntimeNodeModules(),
          expectedPackageName: spec.packageName,
        });
        if (!stagedOutcome.ok) {
          return {
            success: false,
            code: "install_failed" as const,
            message: stagedOutcome.message,
          };
        }
        const staged = stagedOutcome.staged;
        try {
          const manifestData = staged.manifest;
          if (!manifestData) {
            // ===== legacy（旧构建缺 manifestMeta.js 纯数据面）=====
            // 后置握手（旧单段流水线语义）：包先落地，再载入定义判定。区别于旧实现，
            // 这里用 beginAppTreeTransaction 备份旧树——握手/载入失败时 rollback
            // **还原旧版**，而非 removeAppPackage 整树删除（后者会覆盖掉既有可用版本，
            // 不兼容升级时直接丢应用）。新构建一律走上方 staged 握手前置路径
            // （409 盘上零变化）。
            const legacyTx = await beginAppTreeTransaction(pluginsDir, staged.packed.name);
            const outcome = await commitStagedPackage(staged);
            if (!outcome.ok) {
              await legacyTx.rollback().catch(() => {});
              return { success: false, code: "install_failed" as const, message: outcome.message };
            }
            const packageName = outcome.installed.packageName;
            let legacyApp: AppPackageDefinition | undefined;
            try {
              legacyApp = await this.loadFreshInstalledPackage(packageName);
            } catch (err: unknown) {
              await legacyTx.rollback().catch(() => {});
              return {
                success: false,
                code: "install_failed" as const,
                message: `应用包载入失败（已还原旧版）: ${err instanceof Error ? err.message : String(err)}`,
              };
            }
            if (!legacyApp?.manifest?.id) {
              await legacyTx.rollback().catch(() => {});
              return {
                success: false,
                code: "install_failed",
                message: "非法的 Ginkgo 应用包：未找到有效的 manifest.id（已还原旧版）",
              };
            }
            const legacyConfig = await loadAppsConfig();
            const legacyVerdict = assertAppHandshake(
              {
                id: legacyApp.manifest.id,
                name: legacyApp.manifest.name,
                version: legacyApp.manifest.version,
                package: legacyApp.manifest.package,
                permissions: legacyApp.manifest.permissions as string[] | undefined,
                engines: legacyApp.manifest.engines as { platform?: string } | undefined,
                clientAbi: legacyApp.manifest.clientAbi,
              },
              legacyConfig,
              {
                acknowledgedPermissions: options?.acknowledgedPermissions,
                acknowledgedFullAccess: options?.acknowledgedFullAccess,
                expectedPackageName: packageName,
              }
            );
            if (!legacyVerdict.ok) {
              await legacyTx.rollback().catch(() => {});
              return {
                success: false,
                appId: legacyVerdict.appId,
                ...(legacyVerdict.name ? { name: legacyVerdict.name } : {}),
                code: legacyVerdict.code,
                ...(legacyVerdict.requiredPermissions
                  ? { requiredPermissions: legacyVerdict.requiredPermissions }
                  : {}),
                message: legacyVerdict.message,
              };
            }
            const legacyEnvCheck = await runEnvironmentCheck(legacyApp, configDir);
            const legacyEnvWarning = legacyEnvCheck
              ? summarizeEnvBlockers(legacyEnvCheck)
              : undefined;
            await legacyTx.commit().catch(() => {});
            return finalize(
              legacyApp,
              packageName,
              spec.kind === "npm" ? "registry" : "tarball",
              { envCheck: legacyEnvCheck, envWarning: legacyEnvWarning }
            );
          }

          // ===== 握手前置（staged.manifest 纯数据；任何 409 只需 dispose staging，盘上零变化）=====
          const config = await loadAppsConfig();
          const verdict = assertAppHandshake(
            manifestData,
            config,
            {
              acknowledgedPermissions: options?.acknowledgedPermissions,
              acknowledgedFullAccess: options?.acknowledgedFullAccess,
              expectedPackageName: staged.packed.name,
            }
          );
          if (!verdict.ok) {
            // 409 不携带 envCheck 矩阵：握手前不执行包代码（信任边界优先，计划 §3 原则 3）；
            // 用户确认后重试，envCheck 随成功响应返回（安装面板二次渲染）。
            return {
              success: false,
              appId: verdict.appId,
              ...(verdict.name ? { name: verdict.name } : {}),
              code: verdict.code,
              ...(verdict.requiredPermissions ? { requiredPermissions: verdict.requiredPermissions } : {}),
              message: verdict.message,
            };
          }

          // ===== 全部握手通过 → 物理落地 =====
          const outcome = await commitStagedPackage(staged);
          if (!outcome.ok) {
            return { success: false, code: "install_failed" as const, message: outcome.message };
          }
          const packageName = outcome.installed.packageName;
          let loadedApp: AppPackageDefinition;
          try {
            loadedApp = await this.loadFreshInstalledPackage(packageName);
          } catch (err: unknown) {
            return {
              success: false,
              code: "install_failed" as const,
              message: `应用包载入失败: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
          if (!loadedApp?.manifest?.id) {
            return {
              success: false,
              code: "install_failed" as const,
              message: "非法的 Ginkgo 应用包：未找到有效的 manifest.id",
            };
          }
          return finalize(loadedApp, packageName, spec.kind === "npm" ? "registry" : "tarball");
        } finally {
          await disposeStagedAppPackage(staged);
        }
      });
    });
  }

  /**
   * 绕开 ESM 缓存的已安装包载入（install 通道专用）。
   *
   * installPackage 对同一包路径重装/升级时，resolveInstalledPackage 会命中
   * Node ESM 缓存（路径未变）→ finalize 注册的是**旧定义**（「re-register
   * 是假的」——appSpec 同款问题在 install 侧的形态）。
   *
   * 破缓存手段是**真实拷贝**：符号链接方案实测无效——模块解析器（Node CJS
   * resolve 与 vite-node 均如此）会把 symlink realpath 折叠回插件树原路径，
   * 缓存照样命中。拷贝产生全新真实路径，缓存必不命中；外置依赖闭包以
   * symlink 供入（依赖不经宿主注册，其缓存命中无碍）。
   */
  static async loadFreshInstalledPackage(
    packageName: string
  ): Promise<AppPackageDefinition> {
    const pluginsDir = await this.ensurePluginsDir();
    const pkgDir = appPackageDir(pluginsDir, packageName);
    const appNm = path.dirname(pkgDir);
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-fresh-load-"));
    try {
      const nm = path.join(tmpRoot, "node_modules");
      // 本体真实拷贝（见上方注释：symlink 会被 realpath 折叠，必须真拷贝）
      await fs.cp(pkgDir, path.join(nm, packageName), { recursive: true });
      // 外置依赖闭包：appNm 兄弟包 symlink 供入（@scope 展开一层）
      const entries = await fs.readdir(appNm, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const src = path.join(appNm, entry.name);
        if (path.resolve(src) === path.resolve(pkgDir)) continue;
        if (entry.isDirectory() && entry.name.startsWith("@")) {
          const children = await fs.readdir(src, { withFileTypes: true }).catch(() => []);
          for (const child of children) {
            const childSrc = path.join(src, child.name);
            if (path.resolve(childSrc) === path.resolve(pkgDir)) continue;
            const link = path.join(nm, entry.name, child.name);
            await fs.mkdir(path.dirname(link), { recursive: true });
            await fs.symlink(childSrc, link, "dir").catch(() => {});
          }
        } else if (entry.isDirectory()) {
          const link = path.join(nm, entry.name);
          await fs.mkdir(path.dirname(link), { recursive: true });
          await fs.symlink(src, link, "dir").catch(() => {});
        }
      }
      // 入口解析走拷贝副本（exports/main 与本体同构）→ 副本内唯一路径
      const entry = createRequire(
        path.join(nm, packageName, "package.json")
      ).resolve(packageName);
      const imported = await loadModuleFromFile(entry, packageName);
      if (!imported) {
        throw new Error(`包 "${packageName}" 未导出任何内容`);
      }
      return (imported.default ?? imported) as AppPackageDefinition;
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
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

  /**
   * 更新已安装应用（实现在 appUpdater.executeUpdatePackage；此处仅保留
   * AppPackageManager 门面——调用方零改动，领域逻辑随模块拆分收敛到
   * appUpdater（docs/app-update-plan.md §4.3）。
   */
  static updatePackage(
    appId: string,
    options?: UpdateOptions
  ): Promise<UpdateResult> {
    return executeUpdatePackage(appId, options);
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

/**
 * pendingRestart 派生（docs/app-update-plan.md §4.4）：注册表内存版本 ≠
 * 盘上版本 = 「已更新未重启」。**零持久化状态**——纯派生，无漂移面；
 * GET /api/apps 据此透出「x.y.z → a.b.c，重启生效」徽标。
 */
export async function collectPendingRestartApps(): Promise<
  Array<{ appId: string; diskVersion: string }>
> {
  const pluginsDir = await AppPackageManager.ensurePluginsDir();
  const config = await loadAppsConfig();
  const out: Array<{ appId: string; diskVersion: string }> = [];
  for (const entry of config.apps) {
    if (!entry.package || isSeededEntry(entry)) continue;
    // dev-link 覆盖中：注册表版本来自 dev 源（非盘上安装树），版本比对无意义
    // （update 路由本身也拒绝 dev-link 应用，这里不应报「待重启」假徽标）。
    if (isDevAppsEnabled() && getDevLinkByAppId(entry.id)) continue;
    const app = appRegistry.get(entry.id);
    if (!app?.manifest.version) continue;
    const disk = await readInstalledAppVersion(pluginsDir, entry.package);
    if (disk && disk !== app.manifest.version) {
      out.push({ appId: entry.id, diskVersion: disk });
    }
  }
  return out;
}

/** 供诊断：读取原始配置（损坏时抛出，调用方决定降级策略） */
export async function readRawAppsConfig(): Promise<AppConfigFile> {
  return loadAppsConfig();
}

/** 供诊断：插件目录绝对路径 */
export function describePluginsDir(): string {
  return path.resolve(getPluginsDir());
}
