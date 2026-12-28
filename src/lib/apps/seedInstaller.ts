import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import fssync from "node:fs";
import path from "node:path";
import { ensurePluginsDir, loadAppDefinitionFromDir } from "./appSpec";
import { mutateAppsConfig, loadAppsConfig } from "./appConfigServer";
import {
  loadAppsState,
  upsertAppState,
  type AppRuntimeStateEntry,
} from "./appStateStore";
import { AppPackageManager } from "./packageManager";
import { withPluginsDirLock } from "./appTreeLocks";
import { runEnvironmentCheck } from "./envCheckRunner";
import { isSeededEntry, type AppConfigEntry } from "./registry";
import { validateAppDefinition, auditApprovalRules } from "@ginkgolab/app-sdk";
import { upgradeClosureLinks } from "./closureProvision";
import { migrateLegacyPluginTree } from "./pluginsMigration";
import {
  appNodeModulesDir,
  appPackageDir,
  appRootDir,
  assertInside,
  declareAppDependencies,
  dropLegacyNpmArtifacts,
  extractPackageTarball,
  installPackageDirectory,
  isLegacyFlatLayout,
  provisionContractClosure,
  readPackageIdentity,
  removeAppPackage,
  resolveRuntimeNodeModules,
} from "./pluginTree";
import { getGinkgoHomeDir, getStoragePath } from "@/lib/storagePaths";

/**
 * CLI 种子预装器（单一应用模型迁移 Phase 4，§3.6）。
 *
 * 链路：assemble-cli 把 seeded 应用逐个 pnpm pack 物理放进 CLI 包
 * （seeds/apps/<name>.tgz + manifest.json，含 sha256）→ `ginkgo` 启动器把
 * 种子目录经 `GINKGO_SEEDS_DIR` 下发 → 宿主首启（存储根初始化后、bootstrap
 * 之前）**幂等**预装：
 *   1. sha256 校验种子 tarball；
 *   2. 解包 → 身份校验 → 原子换入该应用的 per-app 私有树（plugins/apps/<enc>/
 *      node_modules；与动态安装共用 pluginTree 的同一套物理原语）；
 *   3. 依赖闭包从 CLI runtime 的 hoisted node_modules 供给（离线可完成，不依赖
 *      npm registry）：npm 会执行/改写的依赖落地为真实文件、纯库用符号链接
 *      （设计理由见 closureProvision），并写入 per-app package.json
 *      （plugins/apps/<enc>/package.json）dependencies 保持 npm 语义自洽；
 *   4. envCheck 快照照记（种子应用跳过交互式权限握手——平台信任自有应用）；
 *   5. apps.json 写入 seeded 条目（legacy `builtin` 就地迁移为 `seeded`）。
 *
 * 失败语义：单应用失败不阻断其余与宿主启动（与 bootstrap 同款 fail-soft）；
 * 全部失败时应用中心可见载入失败原因（bootstrap D1 自愈兜底重装）。
 */

export interface SeedAppManifestEntry {
  id: string;
  name: string;
  package: string;
  version: string;
  /** 相对 seeds/apps/ 的 tarball 文件名 */
  file: string;
  sha256: string;
  /** 未发布到 registry 的私有种子（依赖登记走 file: 形态，见 declareAppDependencies） */
  private?: boolean;
}

/**
 * 清单字段的严格词汇（**路径注入防线**）：manifest 决定 `fs.rm` 的目标与
 * 解包文件位置，绝不能把 `../` 之类的任意片段拼进 plugins 树。
 * 这些正则与 npm 包名/文件名规则同源（scoped 包允许 `@scope/name`）。
 */
const SEED_PACKAGE_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const SEED_FILE_RE = /^[A-Za-z0-9._-]+\.tgz$/;
const SEED_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * 清单条目的词汇校验（**导出即可测**）：manifest 来自 seeds 目录
 * （`GINKGO_SEEDS_DIR` 可被环境注入），其 package/file 会直接参与 `path.join`
 * 与 `fs.rm(recursive)`——任何 `../` 片段都必须在这里被拒绝。
 */
export function validateSeedEntry(seed: SeedAppManifestEntry): string | null {
  if (!SEED_ID_RE.test(seed.id)) return `种子 id 非法: ${seed.id}`;
  if (!SEED_PACKAGE_RE.test(seed.package)) return `种子包名非法: ${seed.package}`;
  if (!SEED_FILE_RE.test(seed.file)) return `种子文件名非法: ${seed.file}`;
  return null;
}

interface SeedManifest {
  generatedAt: string;
  cliVersion?: string;
  apps: SeedAppManifestEntry[];
}

export interface SeedPreinstallReport {
  seedsDir: string;
  installed: Array<{ id: string; package: string; version: string }>;
  skipped: Array<{ id: string; reason: string }>;
  failures: Array<{ id: string; message: string }>;
}

/** 种子目录环境变量（`ginkgo` 启动器下发；未设置 = 非安装态，跳过预装） */
export function getSeedAppsDir(): string | null {
  const dir = process.env.GINKGO_SEEDS_DIR?.trim();
  return dir ? path.resolve(dir) : null;
}

/**
 * 是否需要（重）安装：plugins 里包目录在位 + apps.json 版本一致 = 幂等跳过。
 *
 * 0.4.1 升级路径补充：已安装快照的 manifest **未声明 engines.platform** 时
 * 视为旧形态（0.3.x 时代安装，manifest 无兼容字段）——0.4 收紧会拒绝装载，
 * 幂等跳过会让种子应用永久消失 → 强制重装（新种子 tarball 自带声明）。
 */
async function isSeedCurrent(
  pluginsDir: string,
  seed: SeedAppManifestEntry,
  entries: AppConfigEntry[],
  stateApps: Record<string, AppRuntimeStateEntry>
): Promise<boolean> {
  const target = appPackageDir(pluginsDir, seed.package);
  if (!fssync.existsSync(target)) return false;
  const entry = entries.find((item) => item.id === seed.id);
  if (!entry || !isSeededEntry(entry)) return false;
  // 幂等游标在运行态 state（D2 分离）；config 条目残留字段兜底（迁移前首启窗口）
  const seedVersion = stateApps[seed.id]?.seedVersion ?? entry.seedVersion;
  if (seedVersion !== seed.version) {
    return false;
  }
  // 兼容性形态检查：读已装包的 manifestMeta（纯 manifest 数据，零重依赖，
  // 不触碰 install.js 的服务端闭包），缺 engines.platform → 旧形态（0.3.x
  // 时代安装）→ 0.4 收紧会拒绝装载 → 必须升级重装（新种子自带声明）
  try {
    const require = createRequire(path.join(target, "package.json"));
    const mod = require(path.join(target, "dist", "manifestMeta.js"));
    // manifestMeta 的命名导出形态（如 analyticsManifest/generalManifest）——
    // 遍历取首个含 engines 的对象，避免依赖具体命名
    const manifest = Object.values(mod ?? {}).find(
      (x) => x && typeof x === "object" && "engines" in (x as object)
    ) as {
      engines?: { platform?: string };
      clientEntry?: string;
    } | undefined;
    if (!manifest?.engines?.platform) return false; // 旧形态 → 升级
    // 客户端入口完整性（两层）：声明 clientEntry 的包，声明的文件必须存在
    // 且 manifest 必须声明 clientEntry——缺任一 = IIFE 通道接入前的旧构建
    // （客户端插槽不可用）→ 升级
    if (manifest.clientEntry) {
      const entryFile = path.join(
        target,
        manifest.clientEntry.replace(/^\.\//, "")
      );
      if (!fssync.existsSync(entryFile)) return false;
    } else {
      return false; // 无 clientEntry 声明 = IIFE 通道前构建 → 升级
    }
  } catch {
    return false; // manifest 无法载入 → 升级兜底
  }
  return true;
}

async function sha256File(file: string): Promise<string> {
  const content = await fs.readFile(file);
  return createHash("sha256").update(content).digest("hex");
}


/**
 * 私有种子 tarball 归档：复制到该应用私有树内的 `apps/<enc>/.seed-tarballs/`
 * （GINKGO_HOME 内、与 per-app package.json 同卷），供 `file:` 依赖规格在离线环境解析。
 */
async function stashSeedTarball(
  pluginsDir: string,
  packageName: string,
  tgz: string,
  fileName: string
): Promise<string> {
  // per-app 归档：file: 规格相对 per-app package.json 解析
  const dir = path.join(appRootDir(pluginsDir, packageName), ".seed-tarballs");
  await fs.mkdir(dir, { recursive: true });
  const dest = path.join(dir, fileName);
  assertInside(dir, dest, "种子 tarball 归档");
  await fs.copyFile(tgz, dest);
  return fileName;
}


/**
 * 首启种子预装（幂等）。返回 null = 未启用（无 GINKGO_SEEDS_DIR，如 dev 仓库形态）。
 */
export async function preinstallSeedApps(): Promise<SeedPreinstallReport | null> {
  const seedsDir = getSeedAppsDir();
  if (!seedsDir) return null;

  const manifestFile = path.join(seedsDir, "manifest.json");
  let manifest: SeedManifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestFile, "utf-8")) as SeedManifest;
    if (!Array.isArray(manifest.apps) || manifest.apps.length === 0) {
      console.log(`[seeds] 种子清单为空（${manifestFile}），跳过预装`);
      return null;
    }
  } catch {
    // 目录在但清单缺失：CI 干净 checkout 未 assemble 或分发不完整——明确留痕
    console.warn(`[seeds] 种子清单不可读（${manifestFile}），跳过预装`);
    return null;
  }

  const pluginsDir = await ensurePluginsDir();
  const runtimeNm = resolveRuntimeNodeModules();
  const report: SeedPreinstallReport = {
    seedsDir,
    installed: [],
    skipped: [],
    failures: [],
  };

  // 预装与 npm 安装写同一棵目录树与同一个 package.json——共用 plugins 目录锁
  // （plan §6「种子信任通道…仍走物理安装与锁」）。整段持锁，避免 rm/rename 与
  // 并发的 npm reify 交叠。config/state 快照在**锁内**读取（评审 O1）：锁外
  // 快照会让等锁副本看不到对端刚写入的新 seedVersion → 幂等判定失效。
  await withPluginsDirLock(async () => {
  const config = await loadAppsConfig();
  const seedState = await loadAppsState();
  // 前置 A：清理 npm 时代遗留的 lock。npm 已不再 reify 这棵树，残留的
  // package-lock.json 只会让人（或手动 npm install）按旧语义改写插件树。
  await dropLegacyNpmArtifacts(pluginsDir);

  // 前置 A2（阶段 3b）：存量扁平插件树 → per-app 私有树 一次性迁移（幂等；
  // GINKGO_PLUGINS_LAYOUT=flat 时跳过——应急回退通道）。
  try {
    const migration = await migrateLegacyPluginTree({
      pluginsDir,
      runtimeNm,
      packages: config.apps
        .map((entry) => entry.package)
        .filter((pkg): pkg is string => typeof pkg === "string" && pkg.length > 0),
    });
    if (migration.migrated) {
      console.log(
        `[seeds] 插件树已迁移到 per-app 私有布局（${migration.apps.length} 个应用）`
      );
      if (migration.missing.length > 0) {
        console.warn(
          `[seeds] 迁移后 ${migration.missing.length} 个依赖缺失（旧树里不存在，下次安装补齐）: ${migration.missing
            .slice(0, 5)
            .join(", ")}${migration.missing.length > 5 ? "…" : ""}`
        );
      }
    }
  } catch (err: unknown) {
    // 迁移失败不阻断预装（旧树仍在原位；下次启动重试）
    console.warn(
      "[seeds] 插件树迁移失败（保留旧布局，下次启动重试）:",
      err instanceof Error ? err.message : String(err)
    );
  }

  // 前置 B：存量树升级。历史版本把**所有**闭包依赖都做成了符号链接，而 npm 会对
  // link 节点执行 prepare（且在 --ignore-scripts 之外）。这里在用户点「安装」之前
  // 就地补成真实文件，否则动态安装仍会报 `ts-scripts: command not found`。
  // 幂等且只碰符号链接条目；已是真实目录/纯库链接的零写入。
  // 扫描面随布局走：per-app = 各应用私有 node_modules（v2 下旧扁平根已随迁移清空，
  // 只扫它会让私有树里的陈旧链接永久无人自愈）；flat 回退 = plugins/node_modules。
  try {
    const closureRoots = isLegacyFlatLayout()
      ? [path.join(pluginsDir, "node_modules")]
      : config.apps
          .map((entry) => entry.package)
          .filter((pkg): pkg is string => typeof pkg === "string" && pkg.length > 0)
          .map((pkg) => appNodeModulesDir(pluginsDir, pkg));
    const upgrade = await upgradeClosureLinks(closureRoots, runtimeNm);
    if (upgrade.upgraded.length > 0) {
      console.log(
        `[seeds] 已把 ${upgrade.upgraded.length} 个依赖从符号链接升级为真实文件（npm 安装兼容）`
      );
    }
    if (upgrade.failed.length > 0) {
      console.warn(
        `[seeds] ${upgrade.failed.length} 个依赖升级失败（动态安装可能受影响）: ${upgrade.failed
          .slice(0, 3)
          .join("; ")}`
      );
    }
  } catch (err: unknown) {
    // 升级失败不阻断预装：种子照常装，动态安装会暴露真实原因
    console.warn(
      "[seeds] 依赖闭包形态升级失败（不阻断预装）:",
      err instanceof Error ? err.message : String(err)
    );
  }

  // 前置 B2：per-app 闭包**幂等重建**（运行期自愈）。种子 current 跳过重装时，
  // 白名单演进 / 投影规则修复（如 materialize 子树传递依赖补齐）只能靠这一步
  // 落到已装应用的私有树——否则存量安装会带着旧缺陷直到卸载重装。幂等：
  // provisionContractClosure 对已在位条目只补声明、不覆盖物理形态。
  try {
    for (const pkg of config.apps
      .map((entry) => entry.package)
      .filter((pkg): pkg is string => typeof pkg === "string" && pkg.length > 0)) {
      if (!fssync.existsSync(appPackageDir(pluginsDir, pkg))) continue;
      await provisionContractClosure(pluginsDir, pkg, runtimeNm);
    }
  } catch (err: unknown) {
    console.warn(
      "[seeds] per-app 闭包幂等重建失败（不阻断预装）:",
      err instanceof Error ? err.message : String(err)
    );
  }

  for (const seed of manifest.apps) {
    // 换入标记（外层声明供 catch 回滚读——catch 与内层 try 块是兄弟作用域）
    let swappedIn = false;
    try {
      // 0. 清单字段词汇校验（路径注入防线，见 validateSeedEntry）
      const invalid = validateSeedEntry(seed);
      if (invalid) throw new Error(invalid);

      if (await isSeedCurrent(pluginsDir, seed, config.apps, seedState.apps)) {
        report.skipped.push({ id: seed.id, reason: "已安装且版本一致" });
        continue;
      }

      // 1. sha256 校验（防分发损坏 / 版本错配，§9 风险登记册）
      const tgz = path.join(seedsDir, seed.file);
      assertInside(seedsDir, tgz, `种子 ${seed.id} 的 tarball`);
      const actual = await sha256File(tgz);
      if (actual !== seed.sha256) {
        throw new Error(
          `种子 tarball 校验失败（sha256 不匹配，期望 ${seed.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`
        );
      }

      // 2. 解包 → 身份校验 → 原子换入 → 闭包供给 → 载入校验（失败回滚）。
      //    与动态安装**同一条物理安装路径**（tarball 来自随包分发的 seeds 而非
      //    registry）+ **同序**：换入 → 供闭包 → 载入。
      //    v0.5.0 修正：载入校验（D4）原在换入前的 staging 直跑 install.js——
      //    安装形态产物对有状态/重依赖包保持 external + runtime 供给
      //    （contractAllowlist：sandbox/diagram/dsh-browser-view），staging 无
      //    node_modules 必炸（Cannot find package，CI smoke-cli 首发实测）。
      //    校验改为从私有树跑：依赖已就位；失败则回滚换入（不留半成品树，
      //    「每次启动重装→再失败」的脏循环不复存在——失败即恢复原状，可见性
      //    与评审 Required 的初衷一致）。升级路径注意：原子换入那一刻旧版已被
      //    替换，回滚=清掉新树（旧版不可恢复）；种子 tarball 随 CLI 同版分发，
      //    下次启动自动重试同一新种子，无状态残留。
      const staging = await fs.mkdtemp(path.join(getGinkgoHomeDir(), "seed-extract-"));
      try {
        const extracted = await extractPackageTarball(tgz, staging);
        // 身份校验：manifest 声称的包名/版本必须与解包产物一致
        const identity = await readPackageIdentity(extracted);
        if (identity.name !== seed.package) {
          throw new Error(
            `种子 ${seed.id} 包名不符：manifest=${seed.package}，tarball=${identity.name ?? "(缺 name)"}`
          );
        }
        if (identity.version !== seed.version) {
          throw new Error(
            `种子 ${seed.id} 版本不符：manifest=${seed.version}，tarball=${identity.version ?? "(缺 version)"}`
          );
        }
        await installPackageDirectory(pluginsDir, seed.package, extracted);
        swappedIn = true;

        // 3. 依赖闭包离线供给（runtime hoisted node_modules → 两档形态）——
        //    前移到载入校验之前：install.js 的外部依赖就位后校验才有意义
        const { declared, missing } = await provisionContractClosure(
          pluginsDir,
          seed.package,
          runtimeNm
        );
        if (missing.length > 0) {
          throw new Error(
            `依赖闭包不完整（CLI runtime 缺少 ${missing.length} 个必需依赖：${missing
              .slice(0, 5)
              .join(", ")}${missing.length > 5 ? "…" : ""}）——不记为已预装`
          );
        }

        // install 档验证（D4 收敛）从私有树跑（staging 直跑已废——见步骤 2 头
        // 注释；私有树路径每进程只载入一次，无 ESM 缓存混淆）
        const installedDef = await loadAppDefinitionFromDir(
          appPackageDir(pluginsDir, seed.package),
          seed.package
        );
        const seedValidation = validateAppDefinition(installedDef, "install");
        if (seedValidation.errors.length > 0) {
          throw new Error(
            `应用定义校验失败:\n  - ${seedValidation.errors.join("\n  - ")}`
          );
        }
        // 审批规则显式告警（TASK-116 前卡移交接线，Q6.1 校验面）：种子通道跳过
        // 安装握手（平台信任），无效规则在此显式可见（install/种子形态将拒绝、
        // dev 运行按「不拦截」降级）——只告警不阻断预装，与信任通道语义一致。
        // （内联实现：bootstrap 的 warnApprovalRuleIssues 反向依赖本模块，禁循环。）
        for (const issue of auditApprovalRules(installedDef.client?.approvalRules).issues) {
          console.warn(
            `[seeds] ${seed.id} 审批规则 #${issue.index}` +
              `（${issue.severity === "reject" ? "install/种子形态将拒绝" : "warn"}）: ${issue.message}`
          );
        }
        // 私有种子（registry 上不存在）以 `file:` 规格登记并归档 tarball，
        // 保证「按声明重装」时仍能离线解析；已发布种子记精确版本。
        const declaredSpec = seed.private
          ? `file:${path.posix.join(
              ".seed-tarballs",
              await stashSeedTarball(pluginsDir, seed.package, tgz, seed.file)
            )}`
          : seed.version;
        await declareAppDependencies(pluginsDir, seed.package, {
          ...declared,
          [seed.package]: declaredSpec,
        });

        // 3.5 onUpdate（种子升级通道契约闭环，docs/app-update-plan.md §7）：
        // 物理换入后、配置写回前，以**新种子代码**执行数据迁移。要求幂等
        // （失败不阻断预装——种子升级不因此卡启动，留痕后下次升级重试）。
        // 首装（无旧 seedVersion）不触发；仅升级路径（旧 seedVersion ≠ 新版）触发。
        const previousSeedEntry = config.apps.find((item) => item.id === seed.id);
        const fromSeedVersion =
          seedState.apps[seed.id]?.seedVersion ?? previousSeedEntry?.seedVersion;
        if (fromSeedVersion && fromSeedVersion !== seed.version) {
          try {
            const seedPkg = await AppPackageManager.resolveInstalledPackage(seed.package);
            if (typeof seedPkg.manifest.lifecycle?.onUpdate === "function") {
              await seedPkg.manifest.lifecycle.onUpdate(
                {
                  workspaceDir: getStoragePath("data", "workspaces"),
                  configDir: path.join(getGinkgoHomeDir(), "config"),
                  pluginsDir,
                },
                fromSeedVersion,
                seed.version
              );
              console.log(
                `[seeds] ${seed.id} onUpdate 已执行（${fromSeedVersion} → ${seed.version}）`
              );
            }
          } catch (err: unknown) {
            console.warn(
              `[seeds] ${seed.id} onUpdate 失败（不阻断预装；迁移需保证幂等，下次升级重试）:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        // 4. envCheck 快照照记（种子信任通道：跳过交互握手，非阻断降级）。
        //    install 档定义验证已在步骤 2 前移（物理换入前）
        let envCheckSnapshot: AppConfigEntry["envCheckSnapshot"];
        try {
          const pkg = await AppPackageManager.resolveInstalledPackage(seed.package);
          if (pkg) {
            const envCheck = await runEnvironmentCheck(
              pkg,
              path.join(getGinkgoHomeDir(), "config")
            );
            if (envCheck) {
              envCheckSnapshot = {
                status: envCheck.status,
                checkedAt: new Date().toISOString(),
                items: envCheck.items,
              };
            }
          }
        } catch (err: unknown) {
          console.warn(
            `[seeds] ${seed.id} envCheck 失败（留痕跳过）:`,
            err instanceof Error ? err.message : String(err)
          );
        }

        // 5. 配置写回（D2 状态/配置分离）：
        //    - config/apps.json 只写声明面（id/name/package/enabled/seeded），
        //      并顺手清洗该条目上可能残留的运行态字段与 legacy builtin；
        //    - seedVersion 幂等游标与 envCheckSnapshot 审计快照 → data/apps-state.json。
        await mutateAppsConfig((cfg) => {
          const index = cfg.apps.findIndex((item) => item.id === seed.id);
          const base: AppConfigEntry = index >= 0 ? { ...cfg.apps[index] } : {
            id: seed.id,
            name: seed.name,
            package: seed.package,
            enabled: true,
          };
          const next: AppConfigEntry = {
            ...base,
            name: base.name ?? seed.name,
            package: seed.package,
            enabled: base.enabled !== false,
            seeded: true,
          };
          // 清写运行态字段（迁移前窗口：旧字段可能还在 config 上）
          delete (next as { builtin?: boolean; seedVersion?: string }).builtin;
          delete (next as { seedVersion?: string }).seedVersion;
          delete (next as { envCheckSnapshot?: unknown }).envCheckSnapshot;
          delete (next as { installSource?: string }).installSource;
          delete (next as { permissions?: string[] }).permissions;
          if (index >= 0) {
            cfg.apps[index] = next;
          } else {
            cfg.apps.push(next);
          }
        });
        await upsertAppState(seed.id, {
          seedVersion: seed.version,
          ...(envCheckSnapshot ? { envCheckSnapshot } : {}),
        });

        report.installed.push({ id: seed.id, package: seed.package, version: seed.version });
        console.log(`[seeds] 已预装 ${seed.id}@${seed.version} → plugins`);
      } finally {
        await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    } catch (err: unknown) {
      // 回滚：换入后（供给/载入校验/配置写回前）任一步失败 → 清掉半成品私有树
      // （本体 + 已供给的闭包一并移除），不留「每次启动重装→再失败」的脏树
      if (swappedIn) {
        await removeAppPackage(pluginsDir, seed.package).catch(() => {});
      }
      const message = err instanceof Error ? err.message : String(err);
      report.failures.push({ id: seed.id, message });
      console.warn(`[seeds] ${seed.id} 预装失败（不阻断启动）: ${message}`);
    }
  }
  });

  const summary =
    `installed=${report.installed.length} skipped=${report.skipped.length}` +
    ` failures=${report.failures.length}`;
  console.log(`[seeds] 种子预装完成（${summary}）`);
  return report;
}
