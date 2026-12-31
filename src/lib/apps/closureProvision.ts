import { constants as fsConstants } from "node:fs";
import fssync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 插件依赖闭包的物理供给策略（npm 兼容性核心）。
 *
 * 背景：CLI 安装态把种子应用解包进其 per-app 私有树（`plugins/apps/<enc>/node_modules`，
 * flat 回退模式为 `plugins/node_modules`），其依赖闭包从 CLI
 * runtime 的 hoisted node_modules 供给——为了离线可用与不重复占用磁盘，历史上
 * 一律做成**符号链接**。但 npm 会把 node_modules 里的符号链接条目当作 **link
 * 节点**，并对它执行 `prepare` 生命周期：
 *
 *   - 这一步在 rebuild 的 `ignoreScripts` 判定之外（npm/cli#4186），因此
 *     `--ignore-scripts` 拦不住；
 *   - `path-to-regexp@8` 之类自带 `prepare: ts-scripts install && npm run build`
 *     的包一旦以链接形态进入插件树，任何一次 npm 操作都会去**只读的分发目录**里
 *     跑它的 dev 构建脚本，报 `sh: ts-scripts: command not found`（code 127）；
 *   - 另外 npm 对 bin 目标执行 chmod——链接目标若是 root 属主（sudo 全局安装
 *     的 CLI），同样 EPERM。
 *
 * 现在应用安装已由平台独占（见 pluginTree：npm 只解析与取物，不 reify 这棵树），
 * 供给规则收敛到一条判据：**只有带可执行入口（bin / directories.bin）的依赖
 * 才实体化**，其余一律保持符号链接。
 *
 *   - 需要真实文件：插件树要给 `node_modules/.bin` 提供可达的 CLI 工具（如
 *     playwright-core / hyperframes）。落地顺序：同卷硬链接（零占用）→ CoW
 *     克隆（APFS/btrfs，零占用）→ 整份复制。
 *   - 纯库：符号链接（离线供给、零重复占用）。
 *
 * **生命周期脚本不再是实体化理由**（2026-12 修正，回归实测）：
 *   1. 平台独占插件树后我们**从不执行**依赖的 preinstall/install/postinstall/
 *      prepare——包来自 runtime，安装期处理早已完成（例如 @openuidev/lang-core
 *      的 postinstall 只上报 telemetry）；
 *   2. 实体化会把包搬出 Next standalone 的 app 目录（runtime/）。standalone 的
 *      require hook 只为 app 目录内的解析放行，于是包在**加载期**解析兄弟依赖会
 *      失败——实测 `@openuidev/lang-core`（唯一"脚本"是 telemetry postinstall）
 *      实体化后 `import "zod"` 抛 `Cannot find package`，整个 analytics 应用载入
 *      失败；保持链接时 realpath 仍在 runtime 内，解析正常。
 *
 * 存量安装由 `upgradeClosureLinks` 就地升级（幂等）：历史版本把所有依赖都做成了
 * 符号链接，不升级的话任何 npm 操作仍会在 prepare 上失败。
 */

export interface DependencyManifest {
  /**
   * 生命周期脚本：**读取但不参与判定**（见文件头）。保留字段是为了让审计者能
   * 看到"这个包有 postinstall，但我们刻意不实体化"，也便于测试锁定该行为。
   */
  scripts?: Record<string, string | undefined>;
  bin?: string | Record<string, string>;
  directories?: { bin?: string };
}

/**
 * 该依赖是否必须以真实文件落地（判据：有可执行入口需要 `.bin` 可达）。
 *
 * 纯函数（导出即可测）：manifest 不可读时按「不需要」处理，保持符号链接行为。
 * 生命周期脚本**不参与**判定——理由见文件头（我们不执行它们，且实体化会破坏
 * Next standalone 下的解析）。
 */
export function needsRealFiles(
  manifest: DependencyManifest | null | undefined
): boolean {
  if (!manifest) return false;
  if (typeof manifest.bin === "string") return manifest.bin.trim().length > 0;
  if (manifest.bin && typeof manifest.bin === "object") {
    return Object.keys(manifest.bin).length > 0;
  }
  return Boolean(manifest.directories?.bin);
}

async function readManifest(dir: string): Promise<DependencyManifest | null> {
  try {
    const raw = await fs.readFile(path.join(dir, "package.json"), "utf-8");
    return JSON.parse(raw) as DependencyManifest;
  } catch {
    return null;
  }
}

/** lstat 版本的存在性判定：**能看见悬空符号链接**（existsSync 会误报为不存在） */
export async function lstatOrNull(target: string) {
  try {
    return await fs.lstat(target);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function linkOrCloneFile(src: string, dest: string): Promise<void> {
  try {
    // 同卷硬链接：零拷贝、零额外占用（跨卷/受限环境会失败，交给下一档）
    await fs.link(src, dest);
    return;
  } catch {
    /* EXDEV / EPERM / EMLINK → 克隆 */
  }
  try {
    // CoW 克隆（APFS clonefile / btrfs reflink）；文件系统不支持时 Node 自动退化为普通复制
    await fs.copyFile(src, dest, fsConstants.COPYFILE_FICLONE);
  } catch {
    await fs.copyFile(src, dest);
  }
}

/** 把整棵目录物化成真实文件（递归；符号链接原样重建，保持 `.bin` 等形态） */
export async function materializeTree(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await materializeTree(from, to);
    } else if (entry.isSymbolicLink()) {
      await fs.symlink(await fs.readlink(from), to);
    } else {
      await linkOrCloneFile(from, to);
    }
  }
}

export type ProvisionMode = "materialized" | "linked" | "kept";

/**
 * 幂等供给一个依赖条目：需要真实的落地为真实文件，纯库用符号链接。
 *
 * - 目标已是真实目录 → 原位保留（`kept`，不重复拷贝）；
 * - 目标是符号链接且需要真实 → 删除后落地（`materialized`，存量升级路径）；
 * - 目标是符号链接且指向当前 runtime 源 → 保留（`linked`）；
 * - 目标悬空或指向旧 runtime（CLI 升级后路径漂移）→ 重建（`linked`）。
 */
export async function provisionDependency(
  source: string,
  target: string
): Promise<ProvisionMode> {
  const real = needsRealFiles(await readManifest(source));
  const existing = await lstatOrNull(target);

  if (existing) {
    if (!existing.isSymbolicLink()) {
      // 真实目录已在位：需要真实的直接保留；纯库也保留（多占的磁盘不值得再搬）
      return "kept";
    }
    const current = await fs.readlink(target).catch(() => "");
    const currentAbs = current
      ? path.resolve(path.dirname(target), current)
      : "";
    if (!real && currentAbs === path.resolve(source)) return "linked";
    await fs.rm(target, { force: true });
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  if (real) {
    try {
      await materializeTree(source, target);
    } catch (err: unknown) {
      // 半截落地会污染后续 npm reify：失败即清干净再抛
      await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    return "materialized";
  }
  // Windows 目录链接用 junction（无需特权）；POSIX 用 symlink
  await fs.symlink(source, target, process.platform === "win32" ? "junction" : "dir");
  return "linked";
}

/**
 * runtime 内的特殊包源映射：diagram 的资产目录随 CLI runtime 以 monorepo 镜像
 * 形态放在 <runtime>/packages/ginkgo-diagram（资产不可打包内联）——plugins 树
 * 链接它之后，install bundle 内联的 diagram 代码经 createRequire 即可定位资产
 * （assetResolver 的 package-json 策略），健康检查与图表导入链路在安装态可用。
 */
export function resolveRuntimePackageSource(
  name: string,
  runtimeNm: string
): string | null {
  // packages/ 供给形态（assemble 显式 pack → 覆盖）：diagram（资产/代码同根）
  // 与 skills（0.9.0，external + runtime 供给）走 runtime/packages/<pkg>；
  // 其余 runtime-supplied 包走 hoisted node_modules。
  if (name === "@ginkgolab/diagram" || name === "@ginkgolab/skills") {
    const candidate = path.join(
      runtimeNm,
      "..",
      "packages",
      name.replace("@ginkgolab/", "ginkgo-")
    );
    return fssync.existsSync(path.join(candidate, "package.json")) ? candidate : null;
  }
  const candidate = path.join(runtimeNm, name);
  return fssync.existsSync(path.join(candidate, "package.json")) ? candidate : null;
}

export interface ClosureUpgradeReport {
  /** 本次从符号链接升级为真实文件的依赖名 */
  upgraded: string[];
  /** 升级失败的依赖（不阻断启动，但必须留痕） */
  failed: string[];
  /** 扫描到的依赖条目数 */
  scanned: number;
}

/**
 * 存量升级：把各插件树根里**仍以符号链接形态**、但 npm 会执行/改写的依赖就地改成
 * 真实文件。幂等：已是真实目录或纯库链接的条目原样保留（零 I/O 写入）。
 *
 * `nodeModulesDirs` 是待扫描的插件树 node_modules 根集合（调用方按布局给出：
 * per-app 布局 = 各应用 `apps/<enc>/node_modules`；flat 回退 = `plugins/node_modules`）。
 * 阶段 3a 前旧扁平树是唯一根；per-app 布局下若仍只扫旧根，会漏掉私有树里的
 * 悬空/陈旧链接（CLI 升级路径漂移不再自愈）。
 *
 * 为什么必须在启动路径跑：存量 plugins 树只会在启动/预装时被触碰，而升级必须
 * 在用户点「安装」之前完成——安装器不做 reify，但树里残留的链接形态会让手动
 * npm 排障再次踩雷（且 bin 目标 chmod 会失败）。
 */
export async function upgradeClosureLinks(
  nodeModulesDirs: readonly string[],
  runtimeNm: string
): Promise<ClosureUpgradeReport> {
  const upgraded: string[] = [];
  const failed: string[] = [];
  let scanned = 0;

  const visit = async (name: string, dir: string) => {
    scanned += 1;
    const entry = await lstatOrNull(dir);
    if (!entry?.isSymbolicLink()) return;
    const source = resolveRuntimePackageSource(name, runtimeNm);
    if (!source) return;
    try {
      const mode = await provisionDependency(source, dir);
      if (mode === "materialized") upgraded.push(name);
    } catch (err: unknown) {
      // 单个依赖升级失败不阻断其余：留痕后继续（动态安装会暴露真实原因）
      failed.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  for (const nodeModules of nodeModulesDirs) {
    const topLevel = await fs.readdir(nodeModules, { withFileTypes: true }).catch(() => []);
    for (const entry of topLevel) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(nodeModules, entry.name);
      if (entry.isDirectory() && entry.name.startsWith("@")) {
        const scoped = await fs.readdir(full, { withFileTypes: true }).catch(() => []);
        for (const sub of scoped) {
          await visit(`${entry.name}/${sub.name}`, path.join(full, sub.name));
        }
        continue;
      }
      await visit(entry.name, full);
    }
  }

  return { upgraded, failed, scanned };
}
