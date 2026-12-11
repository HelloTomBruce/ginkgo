import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ensurePluginsDir } from "./appSpec";
import { mutateAppsConfig, loadAppsConfig } from "./appConfigServer";
import {
  AppPackageManager,
  runEnvironmentCheck,
  withPluginsDirLock,
} from "./packageManager";
import { isSeededEntry, type AppConfigEntry } from "./registry";
import { getGinkgoHomeDir } from "@/lib/storagePaths";

const execFileAsync = promisify(execFile);

/**
 * CLI 种子预装器（单一应用模型迁移 Phase 4，§3.6）。
 *
 * 链路：assemble-cli 把 seeded 应用逐个 pnpm pack 物理放进 CLI 包
 * （seeds/apps/<name>.tgz + manifest.json，含 sha256）→ `ginkgo` 启动器把
 * 种子目录经 `GINKGO_SEEDS_DIR` 下发 → 宿主首启（存储根初始化后、bootstrap
 * 之前）**幂等**预装：
 *   1. sha256 校验种子 tarball；
 *   2. tar 解包物理安装到 plugins/node_modules（零剪枝，不触碰兄弟应用——
 *      这是与 npm install 的关键差异）；
 *   3. 依赖闭包从 CLI runtime 的 hoisted node_modules **符号链接**供给
 *      （离线可完成，不依赖 npm registry），并写入 plugins/package.json
 *      dependencies 保持 npm 语义自洽；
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
  /** 未发布到 registry 的私有种子（依赖登记走 file: 形态，见 declarePluginDependencies） */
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

/** 绝对路径必须落在 base 之内（fs.rm 前的最后一道防线） */
function assertInside(base: string, target: string, what: string): void {
  const rel = path.relative(base, target);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${what} 越界：${target} 不在 ${base} 之内`);
  }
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

/** 是否需要（重）安装：plugins 里包目录在位 + apps.json 版本一致 = 幂等跳过 */
async function isSeedCurrent(
  pluginsDir: string,
  seed: SeedAppManifestEntry,
  entries: AppConfigEntry[]
): Promise<boolean> {
  const target = path.join(pluginsDir, "node_modules", seed.package);
  if (!fssync.existsSync(target)) return false;
  const entry = entries.find((item) => item.id === seed.id);
  return Boolean(entry && isSeededEntry(entry) && entry.seedVersion === seed.version);
}

/** 解包产物身份校验：manifest 声称的 name/version 必须与 package.json 一致 */
async function readExtractedManifest(
  packageDir: string
): Promise<{ name?: string; version?: string; private?: boolean }> {
  const raw = await fs.readFile(path.join(packageDir, "package.json"), "utf-8");
  return JSON.parse(raw) as { name?: string; version?: string; private?: boolean };
}

async function sha256File(file: string): Promise<string> {
  const content = await fs.readFile(file);
  return createHash("sha256").update(content).digest("hex");
}

/**
 * runtime 内的特殊包源映射：diagram 的资产目录随 CLI runtime 以 monorepo 镜像
 * 形态放在 <runtime>/packages/ginkgo-diagram（资产不可打包内联）——plugins 树
 * 链接它之后，install bundle 内联的 diagram 代码经 createRequire 即可定位资产
 * （assetResolver 的 package-json 策略），健康检查与图表导入链路在安装态可用。
 */
function resolveRuntimePackageSource(name: string, runtimeNm: string): string | null {
  if (name === "@ginkgolab/diagram") {
    const candidate = path.join(runtimeNm, "..", "packages", "ginkgo-diagram");
    return fssync.existsSync(path.join(candidate, "package.json")) ? candidate : null;
  }
  const candidate = path.join(runtimeNm, name);
  return fssync.existsSync(path.join(candidate, "package.json")) ? candidate : null;
}

/**
 * 从 CLI runtime 的 hoisted node_modules 链接依赖闭包（BFS）。
 * 返回写入 plugins/package.json 的完整依赖映射（含传递闭包）。
 */
async function linkDependencyClosure(
  pluginsDir: string,
  appPackageName: string,
  runtimeNm: string
): Promise<{ declared: Record<string, string>; missing: string[] }> {
  const declared: Record<string, string> = {};
  const missing: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [];

  const readDeps = async (nmName: string, realDir: string): Promise<string[]> => {
    const pkgFile = path.join(realDir, "package.json");
    try {
      const pkg = JSON.parse(await fs.readFile(pkgFile, "utf-8")) as {
        version?: string;
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      declared[nmName] = pkg.version ?? "*";
      // optionalDependencies 缺失属预期（平台相关二进制），不进硬失败清单
      return [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}).map((name) => `?${name}`),
      ];
    } catch {
      return [];
    }
  };

  const appPkgFile = path.join(
    pluginsDir,
    "node_modules",
    appPackageName,
    "package.json"
  );
  try {
    const appPkg = JSON.parse(await fs.readFile(appPkgFile, "utf-8")) as {
      dependencies?: Record<string, string>;
    };
    queue.push(...Object.keys(appPkg.dependencies ?? {}));
  } catch {
    // 包 manifest 不可读：跳过依赖供给（bootstrap 报告会暴露问题）
  }

  while (queue.length > 0) {
    const raw = queue.shift()!;
    const optional = raw.startsWith("?");
    const name = optional ? raw.slice(1) : raw;
    if (visited.has(name)) continue;
    visited.add(name);
    if (name.startsWith("node:")) continue;

    const linkPath = path.join(pluginsDir, "node_modules", name);
    if (fssync.existsSync(linkPath)) {
      // 已在位（此前种子/用户安装）：只补声明，不覆盖物理形态
      const source0 = resolveRuntimePackageSource(name, runtimeNm);
      if (source0 && !declared[name]) {
        await readDeps(name, source0).then((deps) => queue.push(...deps));
      }
      continue;
    }
    // Tier 2 契约：`@ginkgolab/*` workspace 包在构建期被内联进 install 产物
    // （tsup noExternal /^@ginkgolab\//），运行期**不需要**它们出现在 plugins
    // 树——因此不是"缺失"，不能计入失败（曾把每个种子都误报成依赖不完整）。
    // 唯一例外是 @ginkgolab/diagram：其资产目录不能内联，需从 runtime 镜像
    // 链接（resolveRuntimePackageSource 内有专门分支）。
    if (name.startsWith("@ginkgolab/") && name !== "@ginkgolab/diagram") continue;

    const source = resolveRuntimePackageSource(name, runtimeNm);
    if (!source) {
      if (optional) continue; // 可选依赖（平台二进制等）缺失属正常
      // 硬依赖缺失 = 本次安装不完整，不能报"已预装"（否则问题延后到载入期才暴露）
      missing.push(name);
      continue;
    }
    await fs.mkdir(path.dirname(linkPath), { recursive: true });
    // Windows 目录链接用 junction（无需特权）；POSIX 用 symlink
    await fs.symlink(source, linkPath, process.platform === "win32" ? "junction" : "dir");
    const transitive = await readDeps(name, source);
    for (const dep of transitive) {
      if (!visited.has(dep)) queue.push(dep);
    }
  }
  return { declared, missing };
}

/**
 * 私有种子 tarball 归档：复制到 `plugins/.seed-tarballs/`（GINKGO_HOME 内、与
 * package.json 同卷），供 `file:` 依赖规格在离线环境解析。
 */
async function stashSeedTarball(
  pluginsDir: string,
  tgz: string,
  fileName: string
): Promise<string> {
  const dir = path.join(pluginsDir, ".seed-tarballs");
  await fs.mkdir(dir, { recursive: true });
  const dest = path.join(dir, fileName);
  assertInside(dir, dest, "种子 tarball 归档");
  await fs.copyFile(tgz, dest);
  return fileName;
}

/**
 * 把依赖映射合并进 plugins/package.json（npm 语义自洽：后续 `npm install --save`
 * 不会把种子依赖当 extraneous 剪掉）。
 *
 * 私有种子（registry 上不存在）必须以 `file:` 规格登记：写版本号会让 npm 在
 * 目录缺失/版本漂移时回源 registry，直接 E404 并让**所有** npm 操作（含 D1 自愈）
 * 全盘失败。tarball 由预装器复制到 `plugins/.seed-tarballs/`，规格用相对路径，
 * 离线可解析。
 */
async function declarePluginDependencies(
  pluginsDir: string,
  additions: Record<string, string>
): Promise<void> {
  const pkgFile = path.join(pluginsDir, "package.json");
  let pkg: Record<string, unknown> = {};
  try {
    pkg = JSON.parse(await fs.readFile(pkgFile, "utf-8")) as Record<string, unknown>;
  } catch {
    pkg = { name: "ginkgo-plugins", private: true, version: "0.0.0" };
  }
  const dependencies = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...additions,
  };
  pkg.dependencies = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)));
  await fs.writeFile(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf-8");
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
  const runtimeNm = path.resolve(process.cwd(), "node_modules");
  const config = await loadAppsConfig();
  const report: SeedPreinstallReport = {
    seedsDir,
    installed: [],
    skipped: [],
    failures: [],
  };

  // 预装与 npm 安装写同一棵目录树与同一个 package.json——共用 plugins 目录锁
  // （plan §6「种子信任通道…仍走物理安装与锁」）。整段持锁，避免 rm/rename 与
  // 并发的 npm reify 交叠。
  await withPluginsDirLock(async () => {
  for (const seed of manifest.apps) {
    try {
      // 0. 清单字段词汇校验（路径注入防线，见 validateSeedEntry）
      const invalid = validateSeedEntry(seed);
      if (invalid) throw new Error(invalid);

      if (await isSeedCurrent(pluginsDir, seed, config.apps)) {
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

      // 2. tar 解包物理安装（零剪枝：不触碰 plugins 里其他应用/桩）
      const tmp = await fs.mkdtemp(path.join(getGinkgoHomeDir(), "seed-extract-"));
      try {
        await execFileAsync("tar", ["-xzf", tgz, "-C", tmp], { timeout: 120_000 });
        const extracted = path.join(tmp, "package");
        if (!fssync.existsSync(extracted)) {
          throw new Error("tarball 缺少 package/ 根目录（非 npm pack 产物？）");
        }
        const target = path.join(pluginsDir, "node_modules", seed.package);
        assertInside(path.join(pluginsDir, "node_modules"), target, `种子 ${seed.id} 的安装目标`);

        // 身份校验：manifest 声称的包名/版本必须与解包产物一致
        const identity = await readExtractedManifest(extracted);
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

        // **原子交换**：先在同卷 staging 目录完成落盘，再 rename 到位；
        // 旧目录先挪成 .bak，失败则回滚。直接 rm→rename 会让崩溃窗口里的应用
        // "凭空消失"，只能等下一轮 npm/自愈（而私有种子无法自愈）。
        await fs.mkdir(path.dirname(target), { recursive: true });
        const staging = path.join(
          path.dirname(target),
          `.seed-staging-${seed.id}-${process.pid}-${Date.now()}`
        );
        await fs.rm(staging, { recursive: true, force: true });
        try {
          await fs.rename(extracted, staging).catch(async () => {
            // 跨设备 rename 退化为复制（复制目标是同卷 staging，后续 rename 原子）
            await fs.cp(extracted, staging, { recursive: true });
          });
        } catch (err: unknown) {
          await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
        const backup = `${target}.bak-${process.pid}-${Date.now()}`;
        const hadTarget = fssync.existsSync(target);
        if (hadTarget) await fs.rename(target, backup);
        try {
          await fs.rename(staging, target);
        } catch (err: unknown) {
          if (hadTarget) await fs.rename(backup, target).catch(() => {});
          await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
        if (hadTarget) await fs.rm(backup, { recursive: true, force: true }).catch(() => {});

        // 3. 依赖闭包离线供给（runtime hoisted node_modules → 符号链接 + 声明）
        const { declared, missing } = await linkDependencyClosure(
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
        // 私有种子：把 tarball 复制到 plugins/.seed-tarballs 并按 file: 规格登记，
        // 使 npm 语义下永不回源 registry（详见 declarePluginDependencies 注释）。
        const declaredSpec = seed.private
          ? `file:${path.posix.join(
              ".seed-tarballs",
              await stashSeedTarball(pluginsDir, tgz, seed.file)
            )}`
          : seed.version;
        await declarePluginDependencies(pluginsDir, {
          ...declared,
          [seed.package]: declaredSpec,
        });

        // 4. envCheck 快照照记（种子信任通道：跳过交互握手，非阻断降级）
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

        // 5. apps.json 写入 seeded 条目（legacy builtin 就地迁移）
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
            seedVersion: seed.version,
            ...(envCheckSnapshot ? { envCheckSnapshot } : {}),
          };
          delete (next as { builtin?: boolean }).builtin;
          if (index >= 0) {
            cfg.apps[index] = next;
          } else {
            cfg.apps.push(next);
          }
        });

        report.installed.push({ id: seed.id, package: seed.package, version: seed.version });
        console.log(`[seeds] 已预装 ${seed.id}@${seed.version} → plugins`);
      } finally {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    } catch (err: unknown) {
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
