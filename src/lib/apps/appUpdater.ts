import fs from "node:fs/promises";
import path from "node:path";
import type {
  AppPackageDefinition,
  AppPermission,
  EnvCheckReport,
} from "@ginkgolab/app-sdk";
import {
  auditApprovalRules,
  checkAppCompatibility,
  currentHostRuntime,
} from "@ginkgolab/app-sdk";
import { getStoragePath } from "@/lib/storagePaths";
import { ensurePluginsDir, loadAppDefinitionFromDir, validatePackageSpec } from "./appSpec";
import fssync from "node:fs";
import {
  appNodeModulesDir,
  appPackageDir,
  beginAppTreeTransaction,
  commitStagedPackage,
  disposeStagedAppPackage,
  resolveRuntimeNodeModules,
  stageAppPackage,
} from "./pluginTree";
import { loadAppsConfig, mutateAppsConfig } from "./appConfigServer";
import { getAppRuntimeState, replaceAppState } from "./appStateStore";
import {
  applyUpdateGrants,
  ensureAppGrantsMaterialized,
  evaluateUpdateHandshake,
} from "./appGrants";
import { isSeededEntry } from "./registry";
import { getDevLinkByAppId, isDevAppsEnabled } from "./devLinks";
import { manifestVersionMismatch } from "./appHandshake";
import { withInstallLock, withPluginsDirLock } from "./appTreeLocks";
import {
  runEnvironmentCheck,
  summarizeEnvBlockers,
} from "./envCheckRunner";

/**
 * 应用更新编排（docs/app-update-plan.md §4.3 v2；与安装共享物理原语，
 * pluginTree 仍是插件树唯一所有者）。
 *
 * 安全模型：stage（零插件树写入）→ 版本闸/兼容/权限握手（盘上零变化，
 * 任何 409 只需丢弃 staging）→ rename 事务 → staging 加载新代码 → onUpdate
 * （失败回滚，代码树从未变更）→ commit。注册表**不动**（进程内旧定义继续
 * 服务至重启，pendingRestart 由「内存 vs 盘上」版本派生）。
 */

/**
 * 「待重启」进程内集合（**取代 docs/app-update-plan.md §4.4 的版本比对派生
 * 方案**——演进记录见 plan 该节）：
 * 更新 commit 成功才标记，进程重启（内存清空）自然消失；卸载/重装即清除。
 *
 * 为什么不用「注册表版本 ≠ 盘上版本」比对：两个值的来源不同构——注册表
 * manifest.version 来自构建产物（dist/manifestMeta.js），盘上 package.json
 * 来自 pack 实时版本，dev-install-apps / 构建滞后的应用两者恒不等，
 * 「待重启」会永久误报（重启也不消）。动作驱动免疫一切来源漂移。
 */
const pendingRestartAppIds = new Set<string>();

/** 更新 commit 成功后标记（appUpdater 成功路径调用） */
export function markPendingRestart(appId: string): void {
  pendingRestartAppIds.add(appId);
}

/** 卸载 / 重装（重装即生效）后清除 */
export function clearPendingRestart(appId: string): void {
  pendingRestartAppIds.delete(appId);
}

/** 测试专用：清空集合（模拟进程重启） */
export function resetPendingRestartForTesting(): void {
  pendingRestartAppIds.clear();
}

/** 收集「已更新未重启」应用（GET /api/apps 徽标数据源） */
export async function collectPendingRestartApps(): Promise<
  Array<{ appId: string; diskVersion: string }>
> {
  if (pendingRestartAppIds.size === 0) return []; // 高频 GET /api/apps 空态零 IO
  const pluginsDir = await ensurePluginsDir();
  const config = await loadAppsConfig(); // 循环外加载一次（集合通常 0-2 项）
  const out: Array<{ appId: string; diskVersion: string }> = [];
  for (const appId of pendingRestartAppIds) {
    const entry = config.apps.find((item) => item.id === appId);
    // dev-link 覆盖中：注册表版本来自 dev 源，徽标语义不适用（更新路由同款拒绝）
    if (!entry?.package || (isDevAppsEnabled() && getDevLinkByAppId(entry.id))) continue;
    const disk = await readInstalledAppVersion(pluginsDir, entry.package);
    if (disk) out.push({ appId, diskVersion: disk });
  }
  return out;
}

export interface UpdateResult {
  success: boolean;
  appId?: string;
  name?: string;
  message?: string;
  /** 状态码提示（路由可不猜语义直接用；缺省按 code 映射） */
  status?: number;
  code?:
    | "install_failed"
    | "incompatible_app"
    | "already_current"
    | "spec_required"
    | "seeded_rejected"
    | "dev_link_conflict"
    | "not_found"
    | "permissions_required"
    | "full_access_required";
  /** 更新前版本（盘上事实） */
  fromVersion?: string;
  /** 更新后版本（staged 包事实） */
  toVersion?: string;
  /** 恒为 true（成功时）：重启生效语义——注册表不动，由「内存 vs 盘上」派生徽标 */
  pendingRestart?: boolean;
  /** 需要用户确认的新增权限（仅 code=permissions_required 时有值） */
  requiredPermissions?: AppPermission[];
  envCheck?: EnvCheckReport;
  envWarning?: string;
}

export interface UpdateOptions {
  /** 目标版本（registry 源；缺省 @latest）。降级需配合 force */
  version?: string;
  /** tarball 源应用专用：新包本地路径（file:/绝对 .tgz） */
  packageSpec?: string;
  /** 显式降级（target < current 时放行；同版本恒 already_current） */
  force?: boolean;
  acknowledgedPermissions?: readonly string[];
  /** 新版移除权限清单（有限权限 → 本机完整访问权）的确认 */
  acknowledgedFullAccess?: boolean;
}

/**
 * semver 比较（含 prerelease：`1.2.3-beta < 1.2.3`；prerelease 段 numeric 优先、
 * 字母序次之，缺段更小）。只覆盖版本闸需要的子集，刻意不引第三方库
 * （与 app-sdk compatibility 的零依赖哲学一致）。
 */
export function compareAppVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const cleaned = v.trim().replace(/^v/, "");
    const [core, pre] = cleaned.split("-");
    const nums = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return {
      nums: [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0],
      pre: pre && pre.length ? pre.split(".") : null,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (pa.pre && !pb.pre) return -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && pb.pre) {
    const len = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < len; i++) {
      const x = pa.pre[i];
      const y = pb.pre[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const xNum = /^\d+$/.test(x);
      const yNum = /^\d+$/.test(y);
      if (xNum && yNum) {
        const d = Number(x) - Number(y);
        if (d !== 0) return d;
      } else if (xNum) {
        return -1;
      } else if (yNum) {
        return 1;
      } else if (x !== y) {
        return x < y ? -1 : 1;
      }
    }
  }
  return 0;
}

/** 读已安装应用盘上版本（package.json 事实；缺失 → undefined） */
export async function readInstalledAppVersion(
  pluginsDir: string,
  packageName: string
): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(
      path.join(appPackageDir(pluginsDir, packageName), "package.json"),
      "utf-8"
    );
    return (JSON.parse(raw) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/**
 * 更新已安装应用（AppPackageManager.updatePackage 的实现体）。
 *
 * 安全约束：
 *   - 与安装同源的信任边界：握手前不执行包代码（manifest 走
 *     dist/manifestMeta.js 纯数据通道；缺该面的旧构建直接拒绝更新）；
 *   - 种子应用不可经此更新（随 CLI 版本升级 + 首启幂等预装）；
 *   - dev-link 覆盖中拒绝（链接目录不归安装配置管）；
 *   - onUpdate 要求幂等（数据迁移不可回滚——代码树回滚，数据不回滚）。
 */
export async function executeUpdatePackage(
  appId: string,
  options?: UpdateOptions
): Promise<UpdateResult> {
  const pluginsDir = await ensurePluginsDir();
  const configDir = getStoragePath("config");
  const workspaceDir = getStoragePath("data", "workspaces");

  // ===== 1. 前置校验（不触碰插件树）=====
  const config = await loadAppsConfig();
  const entry = config.apps.find((item) => item.id === appId);
  if (!entry) {
    return {
      success: false,
      code: "not_found",
      status: 404,
      message: `应用 [${appId}] 不存在`,
    };
  }
  if (isSeededEntry(entry)) {
    return {
      success: false,
      appId,
      code: "seeded_rejected",
      status: 400,
      message: `应用 [${appId}] 属于平台种子应用，更新随 CLI 版本升级（首启幂等预装），不走动态更新`,
    };
  }
  if (isDevAppsEnabled() && getDevLinkByAppId(appId)) {
    return {
      success: false,
      appId,
      code: "dev_link_conflict",
      status: 409,
      message: `应用 [${appId}] 正在本地开发链接（ginkgo dev）中运行，请先在 CLI 侧 unlink 或退出 dev 模式后再更新`,
    };
  }
  if (!entry.package) {
    return {
      success: false,
      appId,
      code: "install_failed",
      status: 500,
      message: `应用 [${appId}] 配置缺少 package 字段，无法定位更新源`,
    };
  }
  // 守卫后固化（闭包内窄化不保留）
  const installedPackageName: string = entry.package;

  // 安装来源与历史权限留痕在运行态 state（D2 分离）；config 条目残留字段兜底
  const runtimeState = await getAppRuntimeState(appId, entry);

  // 目标 spec：registry 源按版本（缺省 @latest）；tarball 源必须显式给新包
  let targetSpec: string;
  if ((runtimeState.installSource ?? entry.installSource) === "tarball") {
    if (!options?.packageSpec) {
      return {
        success: false,
        appId,
        code: "spec_required",
        status: 400,
        message:
          "该应用以本地 tarball 安装，无法查询 registry——更新请显式提供新包路径（packageSpec）",
      };
    }
    const specValidation = validatePackageSpec(options.packageSpec);
    if (!specValidation.ok) {
      return {
        success: false,
        appId,
        code: "spec_required",
        status: 400,
        message: `非法的更新包标识：${specValidation.reason}`,
      };
    }
    if (
      specValidation.value.kind === "npm" &&
      specValidation.value.packageName !== installedPackageName
    ) {
      return {
        success: false,
        appId,
        code: "spec_required",
        status: 400,
        message: `更新包 (${specValidation.value.packageName}) 与已安装应用 (${installedPackageName}) 包名不一致`,
      };
    }
    targetSpec = specValidation.value.spec;
  } else {
    // registry 版本参数形态校验（对称 tarball 分支的 validatePackageSpec）：
    // 只接受精确版本或 dist-tag；拒绝 range（^1.2.0）——版本闸语义要求确定目标。
    if (options?.version && /[<>=^~*|\\s]/.test(options.version)) {
      return {
        success: false,
        appId,
        code: "spec_required",
        status: 400,
        message: `非法的目标版本：${options.version}（只接受精确版本或 dist-tag，如 1.2.0 / latest）`,
      };
    }
    targetSpec = options?.version
      ? `${installedPackageName}@${options.version}`
      : `${installedPackageName}@latest`;
  }

  return withInstallLock(async () => {
    // D4：跨进程锁（与安装/卸载/种子预装互斥）
    return withPluginsDirLock(async () => {
      // ===== 2. stage（零插件树写入；409 只需丢弃 staging）=====
      const stagedOutcome = await stageAppPackage({
        pluginsDir,
        spec: targetSpec,
        runtimeNm: resolveRuntimeNodeModules(),
        expectedPackageName: installedPackageName,
      });
      if (!stagedOutcome.ok) {
        return {
          success: false,
          appId,
          code: "install_failed" as const,
          status: 500,
          message: stagedOutcome.message,
        };
      }
      const staged = stagedOutcome.staged;
      try {
        const manifestData = staged.manifest;
        if (!manifestData) {
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 409,
            message:
              "该更新包为旧构建（缺 dist/manifestMeta.js 纯数据面），无法安全执行更新前置握手——请卸载后重新安装新版",
          };
        }
        if (manifestData.id !== appId) {
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 409,
            message: `更新包 manifest.id (${manifestData.id}) 与目标应用 (${appId}) 不一致——疑似冒名包`,
          };
        }

        // ===== 2.5 版本身份校验（安装同款不变量）：manifestMeta 的 version
        // 字面量必须与 pack 输出一致——放行漂移包会让「重启生效」后的注册表
        // manifest.version（旧字面量）与应用中心展示继续失真
        const versionMismatch = manifestVersionMismatch(
          manifestData.version,
          staged.packed.version
        );
        if (versionMismatch) {
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 409,
            message: versionMismatch,
          };
        }

        // ===== 3. 版本闸（semver 含 prerelease；force 仅放行降级）=====
        const currentVersion = await readInstalledAppVersion(pluginsDir, installedPackageName);
        const targetVersion = staged.packed.version;
        const comparison = currentVersion
          ? compareAppVersions(targetVersion, currentVersion)
          : 1;
        if (comparison === 0 || (comparison < 0 && options?.force !== true)) {
          return {
            success: false,
            appId,
            code: "already_current" as const,
            status: 409,
            fromVersion: currentVersion,
            toVersion: targetVersion,
            message:
              comparison === 0
                ? `应用 [${appId}] 已是当前版本 ${currentVersion}（无可用更新）`
                : `目标版本 ${targetVersion} 低于当前 ${currentVersion}——降级属显式操作，请带 force: true 重试`,
          };
        }

        // ===== 4. 兼容校验（盘上零变化）=====
        const compat = checkAppCompatibility(
          {
            version: manifestData.version,
            engines: manifestData.engines,
            clientAbi: manifestData.clientAbi,
          },
          currentHostRuntime()
        );
        if (!compat.ok) {
          return {
            success: false,
            appId,
            code: "incompatible_app" as const,
            status: 409,
            message: compat.detail,
          };
        }

        // ===== 5. 权限握手（盘上零变化）=====
        // RFC-2 F6.2（TASK-114）：握手基线从 audit permissions 换为 grants 权威字段。
        // grants 缺席（旧版安装的应用 / 状态重建）先按情形 4 引导物化
        // （grantsSource=bootstrap-derive 一次性写入；写失败内存兜底）。
        // audit `permissions` 键语义零变化（F6.1），仅作「旧声明非空」代理与历史并集。
        const existingPerms = runtimeState.permissions ?? [];
        const nextPerms = manifestData.permissions ?? [];
        const grantsBaseline = await ensureAppGrantsMaterialized({
          appId,
          runtimeState,
          diskVersion: await readInstalledAppVersion(pluginsDir, installedPackageName),
          sourceChannel: runtimeState.sourceChannel ?? "third-party",
        });
        const handshake = evaluateUpdateHandshake({
          priorGrants: grantsBaseline,
          auditPermissions: existingPerms,
          nextPermissions: nextPerms,
          acknowledgedPermissions: options?.acknowledgedPermissions,
          acknowledgedFullAccess: options?.acknowledgedFullAccess === true,
        });
        if (!handshake.ok) {
          if (handshake.code === "full_access_required") {
            // 有限权限 → 本机完整访问权的升级（v2 移除权限清单），必须显式确认
            return {
              success: false,
              appId,
              code: "full_access_required" as const,
              status: 409,
              message:
                "新版移除了权限清单：更新即授予本机完整访问权（服务端代码执行与文件/网络访问）。请确认后带 acknowledgedFullAccess: true 重试。",
            };
          }
          return {
            success: false,
            appId,
            name: manifestData.name,
            code: "permissions_required" as const,
            status: 409,
            // staged manifest 的 permissions 为 string[]；AppPermission 词表的
            // 合法性由安装期握手与 SDK 类型保证，此处为既有词汇的增补收窄
            requiredPermissions: handshake.requiredPermissions as AppPermission[],
            message: `新版申请了 ${handshake.requiredPermissions.length} 项新权限（${handshake.requiredPermissions.join("、")}），需确认后才会更新`,
          };
        }

        // ===== 6. rename 事务：备份旧树（此后任一步失败 → rollback，代码树全程未动）=====
        // 先取旧闭包路径——begin 后旧树已被 rename 到备份目录，原路径不复存在
        const previousNm = appNodeModulesDir(pluginsDir, installedPackageName);
        const hadPreviousTree = fssync.existsSync(previousNm);
        const tx = await beginAppTreeTransaction(pluginsDir, installedPackageName);

        // ===== 7. staging 加载新代码（全新临时路径，模块缓存天然未命中）=====
        // Tier 3 外置依赖（pg/@duckdb 等保持 external 并声明 dependencies）在
        // staging 裸目录里解析不到——把旧闭包（rename 后的备份树 node_modules）
        // 挂到 staging 的父级 node_modules，Node 上溯解析即可命中。commit 只搬
        // package/ 本体，父级链接不入插件树（随 workDir 释放）；旧闭包只是
        // 加载期近似，正式闭包由 commit 期按新解析结果重建。
        const closureSource = tx.backupDir
          ? path.join(tx.backupDir, "node_modules")
          : hadPreviousTree
            ? previousNm
            : null;
        if (closureSource && fssync.existsSync(closureSource)) {
          const stagingNm = path.join(staged.workDir, "extract-app", "node_modules");
          await fssync.promises
            .symlink(closureSource, stagingNm, "dir")
            .catch(() => {}); // 已存在（幂等重试）→ 忽略
        }
        let loadedApp: AppPackageDefinition;
        try {
          loadedApp = await loadAppDefinitionFromDir(staged.stagingDir, installedPackageName);
        } catch (err: unknown) {
          await tx.rollback();
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 500,
            message: `更新包载入失败（已回滚）: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        if (!loadedApp?.manifest?.id) {
          await tx.rollback();
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 500,
            message: "非法的更新包：未找到有效的 manifest.id（已回滚）",
          };
        }

        // ===== 7.4 审批规则校验（更新通道对齐安装握手 1.5 段，TASK-116 前卡
        // 移交接线；F4.3 拒绝不降级）：新代码已载入 staging（client 声明可得），
        // commit 前执法——无效规则回滚更新树，与 onUpdate 失败同一回滚语义。
        const approvalAudit = auditApprovalRules(loadedApp.client?.approvalRules);
        for (const issue of approvalAudit.issues) {
          if (issue.severity === "warn") {
            console.warn(
              `[appUpdater] 应用 [${appId}] 审批规则 #${issue.index} ${issue.message}`
            );
          }
        }
        const approvalRejects = approvalAudit.issues.filter(
          (issue) => issue.severity === "reject"
        );
        if (approvalRejects.length > 0) {
          await tx.rollback();
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 409,
            message:
              `新版审批规则声明无效（${approvalRejects.length} 项），更新期拒绝不降级` +
              `（代码树未动，仍为 ${currentVersion ?? "旧版"}）:\n  - ${approvalRejects
                .map((issue) => `#${issue.index} ${issue.message}`)
                .join("\n  - ")}`,
          };
        }

        // ===== 7.5 envCheck（staging 新代码；非阻断）=====
        const envCheck = await runEnvironmentCheck(loadedApp, configDir);
        const envWarning = envCheck ? summarizeEnvBlockers(envCheck) : undefined;
        if (envWarning) {
          console.warn(
            `[packageManager] 应用 [${appId}] 更新后环境校验存在阻断项（不拦截）：${envWarning}`
          );
        }

        // ===== 8. onUpdate（staging 新代码执行；失败回滚——数据迁移幂等义务见 SDK 契约）=====
        if (typeof loadedApp.manifest.lifecycle?.onUpdate === "function") {
          try {
            await loadedApp.manifest.lifecycle.onUpdate(
              { workspaceDir, configDir, pluginsDir },
              currentVersion ?? "0.0.0",
              targetVersion
            );
          } catch (err: unknown) {
            await tx.rollback();
            return {
              success: false,
              appId,
              code: "install_failed" as const,
              status: 500,
              message: `onUpdate 数据迁移失败（代码树未动，仍为 ${currentVersion ?? "旧版"}；迁移需保证幂等后重试）: ${
                err instanceof Error ? err.message : String(err)
              }`,
            };
          }
        }

        // ===== 9. 物理落地 → 提交事务（此后不再回滚）=====
        const outcome = await commitStagedPackage(staged);
        if (!outcome.ok) {
          await tx.rollback();
          return {
            success: false,
            appId,
            code: "install_failed" as const,
            status: 500,
            message: outcome.message,
          };
        }
        // commit 仅删备份目录；此刻新树已落地。commit 失败（如备份删除权限问题）
        // 不影响「已更新」事实——降级为告警（孤儿备份留给启动期清扫），
        // 而非穿透 500（否则重试会得 already_current 的假失败）。
        await tx.commit().catch((err: unknown) => {
          console.warn(
            `[appUpdater] 更新事务 commit（删备份）失败，已忽略（孤儿备份待启动清扫）:`,
            err instanceof Error ? err.message : String(err)
          );
        });

        // ===== 10. 配置刷新（保留 enabled；权限留痕 = 旧集合 ∪ 本次确认）=====
        const mergedPermissions = Array.from(
          new Set([...existingPerms, ...(options?.acknowledgedPermissions ?? [])])
        );
        // grants 权威面推导（RFC-2 §6.2 四情形，TASK-114）：增=基线∪确认、
        // 删=∩ 新声明即时 revoke（不继承 union）、移除声明=fullAccess 通配落痕；
        // grantsVersion 与目标包代际成对（F6.3.1）。写入点在 commit 成功之后
        // （F6.3.4：onUpdate 失败回滚发生在 commit 前，grants 不被触碰）。
        const nextGrants = applyUpdateGrants({
          priorGrants: grantsBaseline,
          nextPermissions: nextPerms,
          acknowledgedPermissions: options?.acknowledgedPermissions,
          acknowledgedFullAccess: options?.acknowledgedFullAccess === true,
          targetVersion,
          sourceChannel: grantsBaseline.sourceChannel ?? "third-party",
        });
        // 配置刷新（D2 分离）：config 只更新声明面（name）并清写残留运行态字段；
        // 权限留痕（旧集合 ∪ 本次确认）与环境快照 → data/apps-state.json
        await mutateAppsConfig((cfg) => {
          const index = cfg.apps.findIndex((item) => item.id === appId);
          if (index < 0) return;
          const base = cfg.apps[index];
          const next = { ...base, name: manifestData.name ?? base.name };
          delete (next as { permissions?: string[] }).permissions;
          delete (next as { envCheckSnapshot?: unknown }).envCheckSnapshot;
          delete (next as { installSource?: string }).installSource;
          delete (next as { seedVersion?: string }).seedVersion;
          cfg.apps[index] = next;
        });
        // 整体替换（评审 R2）：显式携带既有 installSource，未产出 envCheck 时旧快照随之清除；
        // grants 权威字段与审计快照同一调用内原子落盘（F6.3.1 成对写入）
        await replaceAppState(appId, {
          ...(runtimeState.installSource ? { installSource: runtimeState.installSource } : {}),
          ...(mergedPermissions.length > 0 ? { permissions: mergedPermissions } : {}),
          ...nextGrants,
          ...(envCheck
            ? {
                envCheckSnapshot: {
                  status: envCheck.status,
                  checkedAt: new Date().toISOString(),
                  items: envCheck.items,
                },
              }
            : {}),
        });

        // ===== 11. 返回（注册表不动；进程内旧定义服务至重启）=====
        markPendingRestart(appId);
        return {
          success: true,
          appId,
          name: manifestData.name ?? entry.name,
          fromVersion: currentVersion,
          toVersion: targetVersion,
          pendingRestart: true,
          message: `应用 [${manifestData.name ?? appId}] 已更新 ${
            currentVersion ?? "(未知)"
          } → ${targetVersion}，重启后生效`,
          ...(envCheck ? { envCheck } : {}),
          ...(envWarning ? { envWarning } : {}),
        };
      } finally {
        await disposeStagedAppPackage(staged);
      }
    });
  });
}
