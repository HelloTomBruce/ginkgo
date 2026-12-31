#!/usr/bin/env node
/**
 * 组装 @ginkgolab/cli 产物脚本。
 *
 * 职责：
 *   1. 将 Next.js build 的 .next/standalone 搬运至 packages/ginkgo-cli/runtime
 *   2. 按照 Next.js 生产约定补全 .next/static 与 public
 *   3. 以 pnpm hoisted 布局重建 node_modules（全实体、零软链、经典解析）
 *   4. 提取默认种子配置文件至 packages/ginkgo-cli/seeds
 *   5. 做完整性校验（server.js、static、native 库、无软链、无数据目录混入）
 *
 * 为什么必须重建 node_modules：standalone 的 node_modules 是 pnpm 布局——
 * 顶层包是指向 .pnpm 店内的软链，传递依赖只存在于各店面条目的私有
 * node_modules 里。npm registry 拒收含软链的 tarball（415 "Symbolic link
 * is not allowed"），而简单物化软链会改变 Node 的 realpath 解析基线导致
 * 模块解析断裂（顶层实体的 next 再也找不到只存在于店内的 @swc/helpers）。
 * hoisted 布局（npm 式平铺实体文件）是唯一同时满足「可上传」与「可解析」
 * 的形态。版本从店内 package.json 逐包读取精确固定，避免重新解析漂移。
 */
import fs from "node:fs/promises";
import { projectSeedsAppsConfig } from "./seed-projection.mjs";
import os from "node:os";
import fssync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

// 官方应用外仓目录（过渡态 vendor 模式）。注意：CI 上 ginkgo-apps checkout
// 在平台仓 workspace 内嵌（<workspace>/ginkgo-apps），本地是兄弟目录——
// 外仓判定一律用本目录前缀正向匹配，禁止用「不在 REPO_ROOT 内」反推
//（v0.4.0 Publish 实测：嵌套布局下反推为假，误杀外仓种子应用）
const EXTERNAL_APPS_DIR = process.env.GINKGO_EXTERNAL_APPS_DIR
  ? path.resolve(process.env.GINKGO_EXTERNAL_APPS_DIR)
  : path.resolve(REPO_ROOT, "..", "ginkgo-apps", "apps");
const STANDALONE_DIR = path.join(REPO_ROOT, ".next", "standalone");
const STATIC_DIR = path.join(REPO_ROOT, ".next", "static");
const PUBLIC_DIR = path.join(REPO_ROOT, "public");
const CONFIG_DIR = path.join(REPO_ROOT, "config");

const CLI_PKG_DIR = path.join(REPO_ROOT, "packages", "ginkgo-cli");
const CLI_RUNTIME_DIR = path.join(CLI_PKG_DIR, "runtime");
const CLI_SEEDS_DIR = path.join(CLI_PKG_DIR, "seeds");

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isSymbolicLink()) {
      // 符号链接解引用为实体拷贝（断链跳过）
      try {
        const real = await fs.realpath(srcPath);
        const stat = await fs.stat(real);
        if (stat.isDirectory()) {
          await copyDir(real, destPath);
        } else {
          await fs.copyFile(real, destPath);
        }
      } catch {
        // 若软链断裂则跳过
      }
    } else if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function readJsonSafe(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return null;
  }
}

/**
 * 宿主（平台本体）**直接依赖**的实装版本：`runtime/node_modules` 平铺根的权威来源。
 *
 * 为什么需要它：`runtime/` 是"平台服务端跑起来所需的那一棵树"，其平铺根必须与
 * **宿主自己构建时解析到的版本**一致（登记在仓库根 package.json → 仓库根
 * node_modules）。否则同名多版本（典型：lucide-react，平台用 ^1.73，而
 * `@openuidev/devtools` 精确钉 0.575）会按 **readdir 顺序**随机决定哪一版落到
 * 平铺根——插件安装器随后把 runtime 误当"平台版本"，应用声明的 ^1.73 会被判成
 * 大版本漂移（0.575 胜出），进而影响运行期解析。实测已发生过。
 */
async function collectHostDirectVersions() {
  const rootPkg = await readJsonSafe(path.join(REPO_ROOT, "package.json"));
  const declared = {
    ...(rootPkg?.dependencies ?? {}),
    ...(rootPkg?.optionalDependencies ?? {}),
  };
  const versions = {};
  for (const [name, spec] of Object.entries(declared)) {
    // `workspace:*` 是仓库内工作区包（应用/能力包），不进 runtime 依赖清单：
    // runtime 只用 registry 可解析的包（应用本体走 seeds tarball 分发）
    if (String(spec).startsWith("workspace:")) continue;
    const manifest = await readJsonSafe(
      path.join(REPO_ROOT, "node_modules", ...name.split("/"), "package.json")
    );
    if (manifest?.name === name && manifest.version) versions[name] = manifest.version;
  }
  return versions;
}

/**
 * 从 standalone 的 pnpm 布局 node_modules 收集全部依赖的精确版本。
 * 必须在删除 node_modules 之前调用。顶层（应用直接依赖）优先，店内
 * （传递依赖）补齐；同名多版本时记录依赖边（用于按消费者物化嵌套副本，
 * 平铺只能留一个版本，另一个按 pnpm 原解析关系嵌进对应消费者私有 node_modules）。
 */
async function collectPinnedDeps(standaloneNm, hostVersions = {}) {
  const pinned = {};
  const conflicts = [];
  const edges = [];
  const storePackages = new Set();

  // 宿主直接依赖的版本先钉住：平铺根 = 平台自己构建时用的版本（见
  // collectHostDirectVersions 的注释）。店内的其它版本随后按依赖边嵌套。
  Object.assign(pinned, hostVersions);

  const record = (name, version) => {
    if (pinned[name] && pinned[name] !== version) {
      conflicts.push(`${name}: ${pinned[name]} vs ${version}（平铺保留 ${pinned[name]}，另一版本按依赖边嵌套）`);
      return;
    }
    pinned[name] = version;
  };

  const readPkg = async (dir) => {
    const manifest = await readJsonSafe(path.join(dir, "package.json"));
    if (manifest?.name && manifest?.version) {
      record(manifest.name, manifest.version);
      storePackages.add(manifest.name);
    }
    return manifest;
  };

  /** 收集一条软链依赖边：消费者店内条目 → 目标包精确版本 */
  const readEdge = async (consumerName, linkPath) => {
    // consumerName 为 null：该店面条目内没有具名实体消费者包（如纯 peer 后缀
    // 条目）——无法定位消费者目录，嵌套无意义；平铺根已由 pinned 兜底，直接跳过，
    // 否则 nestConflictingDeps 会在 null.split("/") 上崩溃。
    if (!consumerName) return;
    const real = await fs.realpath(linkPath).catch(() => null);
    if (!real) return;
    const manifest = await readJsonSafe(path.join(real, "package.json"));
    if (manifest?.name && manifest?.version) {
      edges.push({ consumerName, targetReal: real, depName: manifest.name, depVersion: manifest.version });
    }
  };

  for (const entry of await fs.readdir(standaloneNm, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(standaloneNm, entry.name);
    if (entry.name.startsWith("@")) {
      // scoped 容器：逐个读子包
      for (const sub of await fs.readdir(full, { withFileTypes: true }).catch(() => [])) {
        await readPkg(path.join(full, sub.name));
      }
    } else {
      await readPkg(full);
    }
  }

  const pnpmStoreDir = path.join(standaloneNm, ".pnpm");
  if (fssync.existsSync(pnpmStoreDir)) {
    for (const storeEntry of await fs.readdir(pnpmStoreDir)) {
      if (storeEntry === "node_modules") continue;
      const entryNm = path.join(pnpmStoreDir, storeEntry, "node_modules");
      const subs = await fs.readdir(entryNm, { withFileTypes: true }).catch(() => []);
      // 该店面条目的消费者包（真实目录，可能是 scoped 容器下的子包）
      let consumerName = null;
      for (const sub of subs) {
        if (sub.isSymbolicLink() || sub.name.startsWith("@")) continue;
        const manifest = await readJsonSafe(path.join(entryNm, sub.name, "package.json"));
        if (manifest?.name) {
          consumerName = manifest.name;
          break;
        }
      }
      for (const sub of subs) {
        const subPath = path.join(entryNm, sub.name);
        if (sub.isSymbolicLink()) {
          await readEdge(consumerName, subPath);
          continue;
        }
        if (sub.name.startsWith("@")) {
          // scoped 容器：下钻子包（此前漏掉导致 @duckdb/*、@img/sharp-* 全部丢失）
          for (const inner of await fs.readdir(subPath, { withFileTypes: true }).catch(() => [])) {
            const innerPath = path.join(subPath, inner.name);
            if (inner.isSymbolicLink()) {
              await readEdge(consumerName, innerPath);
            } else {
              await readPkg(innerPath);
            }
          }
          continue;
        }
        await readPkg(subPath);
      }
    }
  }

  const missing = [...storePackages].filter((name) => !pinned[name]);
  if (missing.length > 0) {
    throw new Error(`店内包未被收集到精确版本: ${missing.join(", ")}`);
  }

  return { pinned, conflicts, edges };
}

/**
 * 平铺安装后按依赖边补嵌套副本：当某消费者的依赖版本与平铺根版本不一致时，
 * 把店内该精确版本物化到消费者的私有 node_modules（等价 npm 嵌套语义）。
 */
async function nestConflictingDeps(runtimeNm, edges, pinned) {
  const done = new Set();
  let nested = 0;
  for (const edge of edges) {
    if (pinned[edge.depName] === edge.depVersion) continue;
    const key = `${edge.consumerName}@${edge.depName}@${edge.depVersion}`;
    if (done.has(key)) continue;
    done.add(key);
    const consumerDir = path.join(runtimeNm, ...edge.consumerName.split("/"));
    if (!fssync.existsSync(consumerDir)) {
      console.warn(`     ⚠️ 嵌套跳过：未找到消费者 ${edge.consumerName} 的安装目录`);
      continue;
    }
    const dest = path.join(consumerDir, "node_modules", ...edge.depName.split("/"));
    await fs.rm(dest, { recursive: true, force: true });
    await copyDir(edge.targetReal, dest);
    nested++;
    console.log(
      `     ✓ 嵌套 ${edge.depName}@${edge.depVersion} -> ${edge.consumerName}/node_modules（平铺根为 ${pinned[edge.depName]}）`
    );
  }
  return nested;
}

/**
 * 同步平台原生包的分发声明。
 *
 * 背景：原生依赖（duckdb 的 @duckdb/node-bindings-*、sharp 的 @img/sharp-*）
 * 按平台分发、单个 60~100MB。若打进主包，只能包含组装机所在平台（CI =
 * linux-x64），macOS/Windows 用户装上会因缺 native 二进制而加载失败。
 *
 * 做法（esbuild / sharp 同款）：
 *   1. 从原生宿主包（@duckdb/node-bindings、sharp）的 optionalDependencies
 *      读取**完整**平台包清单与精确版本——这是权威来源，覆盖 musl / 各 CPU
 *      架构，避免手工挑选漏平台；
 *   2. 剔除 runtime 内实际存在的平台包（按 package.json 的 os/cpu 字段通用
 *      识别，不硬编码 scope，新增原生依赖也能覆盖）；
 *   3. 把清单写入 CLI 包的 optionalDependencies，用户安装时按平台自动获取。
 *
 * 版本由 runtime 实际安装的宿主包声明推导，故与 runtime 内 js 层天然一致，
 * 不存在手工维护版本漂移（duckdb 的 native 与 js 层强绑定版本）。
 */
const NATIVE_HOST_PACKAGES = ["@duckdb/node-bindings", "sharp"];

/**
 * 运行期按需 require、但**没有静态 import** 的外部包（见
 * packages/ginkgo-datasources/src/connectors/duckdbLoader.ts 用 createRequire
 * 运行时加载以绕过 Turbopack 的 eager external 提升）。
 *
 * 代价：Turbopack 的 output file tracing 基于静态分析，看不到这些包，
 * 不会把它们放进 .next/standalone。必须在组装时从仓库依赖树显式补齐，
 * 否则 runtime 里缺 js 层，首次使用 DuckDB 时直接报模块不存在。
 */
const RUNTIME_REQUIRED_EXTERNALS = ["@duckdb/node-api", "@duckdb/node-bindings"];

/** 从仓库 pnpm store 解析某包的实际安装版本（不经网络，与 lockfile 一致） */
async function resolveRepoPackageVersion(name) {
  const storeDir = path.join(REPO_ROOT, "node_modules", ".pnpm");
  const escaped = name.replace("/", "+");
  const entries = await fs.readdir(storeDir).catch(() => []);
  for (const entry of entries) {
    if (!entry.startsWith(`${escaped}@`)) continue;
    const manifest = await readJsonSafe(
      path.join(storeDir, entry, "node_modules", ...name.split("/"), "package.json")
    );
    if (manifest?.name === name && manifest.version) return manifest.version;
  }
  return null;
}

/**
 * 构建期专用、运行期不需要的平台原生包：直接剔除且**不**声明为可选依赖。
 * @next/swc-* 是 Next 的编译器（单平台 86MB），standalone 产物已预编译完毕，
 * 服务运行时不再需要它；声明出去只会让用户白下载 86MB。
 * 注意：若将来启用了运行时编译（如 MDX/自定义 loader 的 runtime 模式），
 * 需要把它移回 NATIVE_HOST_PACKAGES 由 optionalDependencies 分发。
 */
const BUILD_TIME_ONLY_PLATFORM_PKGS = [
  /^@next\/swc-/,
  // esbuild / 打包器平台二进制（Phase 4）：dev 源码通道把 app-video/install →
  // hyperframes 的依赖边 trace 进 standalone。
  //
  // **注意（勿按旧注释推理）**：种子预装的依赖并不是"插件树 tarball 自身的 npm
  // 依赖"，而是由 seedInstaller 从**本 runtime 的 hoisted node_modules** 符号链接
  // 供给——即 runtime 是种子闭包的唯一来源。因此这里的剔除是有条件的：
  //   - @esbuild/*：当前唯一消费者 hyperframes 的 esbuild 调用点被
  //     `existsSync(runtime/entry.ts)` 保护，而该文件不在发布包内 → 今天安全；
  //     上游一旦随包发 runtime/，video 渲染会报 "@esbuild/<platform> not found"。
  //   - 若将来启用运行时编译链路，必须把对应平台包移回 NATIVE_HOST_PACKAGES
  //     由 optionalDependencies 分发，而不是继续留在此清单。
  //   - `cli:smoke` 的「种子闭包可加载」探针会在消费者真需要它时先失败。
  /^@esbuild\//,
  // 种子依赖闭包带入的打包器原生包（同上有条件剔除；当前无消费者）
  /^@rolldown\//,
  /^@rollup\//,
  /^@lightningcss\//,
  /^lightningcss-/,
  /^fsevents$/,
  /^@tailwindcss\/oxide-/,
];

/** 遍历 runtime node_modules 顶层与 scoped 一层，返回带 os/cpu 的平台限定包 */
async function findPlatformPackages(runtimeNm) {
  const found = [];
  const inspect = async (dir, fullName) => {
    const manifest = await readJsonSafe(path.join(dir, "package.json"));
    if (!manifest) return;
    // os / cpu 字段是 npm 的平台过滤标记，等价于「按平台分发的原生包」
    if (manifest.os || manifest.cpu) {
      found.push({ name: manifest.name ?? fullName, version: manifest.version, dir, fullName });
    }
  };

  for (const entry of await fs.readdir(runtimeNm, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(runtimeNm, entry.name);
    if (entry.name.startsWith("@")) {
      const subs = await fs.readdir(full, { withFileTypes: true }).catch(() => []);
      for (const sub of subs) {
        await inspect(path.join(full, sub.name), `${entry.name}/${sub.name}`);
      }
    } else if (entry.isDirectory()) {
      await inspect(full, entry.name);
    }
  }
  return found;
}

/**
 * 剔除 runtime 内平台原生包，并把完整平台清单同步进 CLI 包 optionalDependencies。
 * 返回 { pruned, declared, undeclared }。
 */
async function syncNativeOptionalDependencies(runtimeDir, cliPkgDir) {
  const runtimeNm = path.join(runtimeDir, "node_modules");

  // 1) 权威清单：原生宿主包声明的全部平台包（含 musl / 各 CPU 架构）
  const declared = new Map();
  for (const host of NATIVE_HOST_PACKAGES) {
    const manifest = await readJsonSafe(path.join(runtimeNm, ...host.split("/"), "package.json"));
    if (!manifest) continue;
    for (const [name, version] of Object.entries(manifest.optionalDependencies ?? {})) {
      declared.set(name, version);
    }
  }
  if (declared.size === 0) {
    throw new Error(
      `未能从 ${NATIVE_HOST_PACKAGES.join(" / ")} 读到平台可选依赖清单（原生依赖声明异常）`
    );
  }

  // 2) 剔除 runtime 内实际存在的平台包；不在权威清单里的要报出来（有未声明的原生依赖）
  const present = await findPlatformPackages(runtimeNm);
  const undeclared = [];
  let buildTimePruned = 0;
  for (const pkg of present) {
    // 构建期专用（如 @next/swc）：剔除即可，无需声明
    if (BUILD_TIME_ONLY_PLATFORM_PKGS.some((re) => re.test(pkg.name))) {
      await fs.rm(pkg.dir, { recursive: true, force: true });
      buildTimePruned++;
      continue;
    }
    if (!declared.has(pkg.name)) {
      undeclared.push(`${pkg.name}@${pkg.version}`);
      continue;
    }
    // 版本必须与宿主包声明的完全一致（duckdb 的 native 与 js 层强绑定版本）
    const expected = declared.get(pkg.name);
    if (pkg.version !== expected) {
      throw new Error(
        `平台包版本漂移：${pkg.name} 实际 ${pkg.version}，但宿主包声明 ${expected}`
      );
    }
    await fs.rm(pkg.dir, { recursive: true, force: true });
  }
  if (undeclared.length > 0) {
    throw new Error(
      `发现未声明的平台原生包 ${undeclared.join(", ")}：` +
        `请在 assemble-cli.mjs 的 NATIVE_HOST_PACKAGES 中登记其宿主包，否则用户安装后会缺该平台二进制`
    );
  }

  // 3) 写入 CLI 包 optionalDependencies（排序保证输出稳定、无意义 diff 归零）
  const cliManifestPath = path.join(cliPkgDir, "package.json");
  const cliManifest = await readJsonSafe(cliManifestPath);
  if (!cliManifest) throw new Error(`未找到 ${cliManifestPath}`);
  cliManifest.optionalDependencies = Object.fromEntries(
    [...declared.entries()].sort(([a], [b]) => a.localeCompare(b))
  );
  await fs.writeFile(cliManifestPath, `${JSON.stringify(cliManifest, null, 2)}\n`);

  // 4) 回读校验：写入必须完整（防止手改/序列化异常）
  const written = await readJsonSafe(cliManifestPath);
  const writtenNames = Object.keys(written?.optionalDependencies ?? {});
  if (writtenNames.length !== declared.size) {
    throw new Error(
      `optionalDependencies 回读不一致：写入 ${writtenNames.length} 项，期望 ${declared.size} 项`
    );
  }

  return { pruned: present.length, declared: declared.size, buildTimePruned };
}
async function countSymlinks(dir) {
  let count = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) count++;
    else if (entry.isDirectory()) count += await countSymlinks(full);
  }
  return count;
}

/**
 * 物化 runtime 内残留软链（hoisted 重装后仅剩 .next/node_modules 里
 * Next 对 serverExternalPackages 的装载链接）。链接目标已在重建时删除，
 * 按「runtime → standalone 源树」前缀重映射后取实体拷贝；源树找不到则报错。
 */
async function materializeResidualSymlinks(runtimeDir) {
  const remapToStandalone = (p) =>
    path.join(STANDALONE_DIR, path.relative(runtimeDir, p));

  let replaced = 0;
  async function walk(d) {
    const entries = await fs.readdir(d, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (entry.isSymbolicLink()) {
        const raw = await fs.readlink(full);
        const absTarget = path.resolve(path.dirname(full), raw);
        const source = remapToStandalone(absTarget);
        if (!fssync.existsSync(source)) {
          throw new Error(
            `物化软链失败：${full} 的目标在 standalone 源树中不存在（${source}）`
          );
        }
        await fs.rm(full, { force: true, recursive: true });
        const stat = await fs.stat(source);
        if (stat.isDirectory()) {
          await copyDir(source, full);
        } else {
          await fs.copyFile(source, full);
        }
        replaced++;
        console.log(`     ✓ 物化 ${path.relative(runtimeDir, full)}`);
      } else if (entry.isDirectory()) {
        await walk(full);
      }
    }
  }
  await walk(runtimeDir);
  return replaced;
}

/**
 * 以 pnpm hoisted 布局重建 runtime/node_modules：
 * 版本从旧店内精确收集并钉死 → 删除旧布局 → 平铺实体重装。
 */
async function rebuildNodeModulesHoisted(runtimeDir) {
  const nm = path.join(runtimeDir, "node_modules");
  // 必须读 standalone 源树收集：runtime 副本的 node_modules 马上会被删除，
  // 依赖边上记录的 realpath 若指向 runtime 会悬空（standalone 源树恒等且不动）
  const hostVersions = await collectHostDirectVersions();
  const { pinned, conflicts, edges } = await collectPinnedDeps(
    path.join(STANDALONE_DIR, "node_modules"),
    hostVersions
  );

  if (!pinned.next || !pinned.react) {
    throw new Error("未能从 standalone node_modules 收集到 next/react 精确版本，中断重建");
  }

  // 补齐无静态引用的运行时外部包（Turbopack 不 tracing，见上方常量注释）
  for (const name of RUNTIME_REQUIRED_EXTERNALS) {
    if (pinned[name]) continue;
    const version = await resolveRepoPackageVersion(name);
    if (!version) {
      throw new Error(`未能在仓库 pnpm store 中解析 ${name} 的版本（运行时必需）`);
    }
    pinned[name] = version;
    console.log(`     ✓ 补齐运行时外部包 ${name}@${version}（Turbopack 未 tracing）`);
  }
  for (const c of conflicts) console.warn(`     ⚠️ 版本冲突: ${c}`);

  console.log(
    `     ✓ 收集到 ${Object.keys(pinned).length} 个依赖的精确版本（宿主直接依赖 ${Object.keys(hostVersions).length} 个已钉在平铺根）`
  );

  await fs.writeFile(
    path.join(runtimeDir, "package.json"),
    `${JSON.stringify(
      {
        name: "ginkgo-standalone-runtime",
        version: "0.0.0",
        private: true,
        // 注：原生依赖（duckdb/sharp）的平台包在安装后由 syncNativeOptionalDependencies
        // 剔除并同步到 CLI 包 optionalDependencies，故此处无需
        // supportedArchitectures（它只影响组装机自身能装到哪些平台的可选依赖）。
        dependencies: Object.fromEntries(Object.entries(pinned).sort(([a], [b]) => a.localeCompare(b))),
      },
      null,
      2
    )}\n`
  );

  await fs.rm(nm, { recursive: true, force: true });
  console.log(`     ✓ 以 hoisted 布局重装（--prefer-offline 优先本地 store）...`);
  await execFileAsync(
    "pnpm",
    [
      "install",
      "--prod",
      "--node-linker=hoisted",
      "--ignore-scripts",
      "--ignore-workspace",
      "--prefer-offline",
      "--lockfile=false",
      "--reporter=append-only",
    ],
    { cwd: runtimeDir, maxBuffer: 32 * 1024 * 1024 }
  );

  const nested = await nestConflictingDeps(nm, edges, pinned);
  if (nested > 0) console.log(`     ✓ 按依赖边嵌套了 ${nested} 个冲突版本的私有副本`);

  // 后置校验（**真实生效**的对齐断言）：平铺根实际装出来的版本必须等于宿主
  // 直接依赖的版本——插件安装器以 runtime 作为"平台版本"，一旦被 pnpm 的 peer
  // 解析或店内顺序掰弯，应用声明的依赖就会被误判成大版本漂移。
  const misaligned = [];
  for (const [name, expected] of Object.entries(hostVersions)) {
    const manifest = await readJsonSafe(
      path.join(nm, ...name.split("/"), "package.json")
    );
    if (manifest?.version !== expected) {
      misaligned.push(`${name}（期望 ${expected}，实际 ${manifest?.version ?? "缺失"}）`);
    }
  }
  if (misaligned.length > 0) {
    throw new Error(
      `运行时平铺根与宿主直接依赖版本不一致（插件安装器会把 runtime 当平台版本）：${misaligned.join("，")}`
    );
  }
  console.log(
    `     ✓ 平铺根与宿主直接依赖对齐（${Object.keys(hostVersions).length} 个包已校验）`
  );

  // 剔除平台原生包并同步 CLI 包的 optionalDependencies（用户安装时按平台获取）
  const nativeSync = await syncNativeOptionalDependencies(runtimeDir, CLI_PKG_DIR);
  console.log(
    `     ✓ 剔除平台原生包 ${nativeSync.pruned} 个（其中构建期专用 ${nativeSync.buildTimePruned} 个不声明）；` +
      `optionalDependencies 同步 ${nativeSync.declared} 个平台包`
  );

  // hoisted 重装后 .next/node_modules 里仍残留 Next 对 serverExternalPackages
  // 的装载软链（目标 .pnpm 已删），从 standalone 源树取实体副本补上
  const residual = await materializeResidualSymlinks(runtimeDir);
  if (residual > 0) console.log(`     ✓ 物化了 ${residual} 个残留软链`);
}

/**
 * peer 兼容断言（W6b）：runtime 平铺根里每个已安装包的 peerDependencies 都必须
 * 能被闭包满足。历史上 `ai@4`（peer zod ^3）× 平台 zod 4 靠 `--legacy-peer-deps`
 * 静默通过——本断言把这类违约从"静默"变成"显式豁免"：每条豁免必须写理由。
 *
 * 判定用**实装版本**（node_modules 里的 package.json），不是语义推断。
 *
 * 批次 F-2（ai@5.0.299）升级后：ai@5 的 peer 是 `zod ^3.25 || ^4`，平台 zod 4.6.7
 * 天然满足——原 ai/zod 豁免条目已按约定删除（豁免清单回归零条）。
 */
const PEER_EXEMPTIONS = [];

function assertPeerCompatibility(runtimeNm) {
  const nmDir = path.join(runtimeNm, "node_modules");
  if (!fssync.existsSync(nmDir)) return;
  const violations = [];
  for (const entry of fssync.readdirSync(nmDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // scoped 与普通包统一遍历
    const candidates = entry.name.startsWith("@")
      ? fssync
          .readdirSync(path.join(nmDir, entry.name), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => `${entry.name}/${e.name}`)
      : [entry.name];
    for (const name of candidates) {
      const pkgJson = path.join(nmDir, name, "package.json");
      let pkg;
      try {
        pkg = JSON.parse(fssync.readFileSync(pkgJson, "utf-8"));
      } catch {
        continue;
      }
      for (const [peer, range] of Object.entries(pkg.peerDependencies ?? {})) {
        // 可选 peer（peerDependenciesMeta.optional）按设计可缺席：ws 的 bufferutil/
        // utf-8-validate、vitest 的 happy-dom/jsdom 都是这一类，不进断言也不进豁免表
        if (pkg.peerDependenciesMeta?.[peer]?.optional === true) continue;
        const installed = fssync.existsSync(path.join(nmDir, peer, "package.json"));
        if (installed) continue; // 已安装：语义冲突由 npm 解析层判定，这里只拦"缺失"
        const exempted = PEER_EXEMPTIONS.some(
          (e) => e.pkg === name && e.peer === peer
        );
        if (!exempted) {
          violations.push(`${name} 缺 peer ${peer}（声明 ${range}）`);
        }
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      "runtime 闭包存在未豁免的 peer 依赖缺失：\n  - " +
        violations.join("\n  - ") +
        "\n修复方式：补依赖，或在 scripts/assemble-cli.mjs PEER_EXEMPTIONS 登记并写明理由"
    );
  }
}

async function main() {
  console.log(`📦 [assemble-cli] 正在组装 @ginkgolab/cli 产物...`);
  // 种子应用 package 名 → workspace 目录（9.5 打包与 9.6 闭包物化共用）
  const seedAppDirs = new Map();

  // 1. 前置检查
  if (!fssync.existsSync(STANDALONE_DIR)) {
    throw new Error(
      `未找到 .next/standalone。请先运行 'pnpm build'（确保 next.config.ts 已启用 output: "standalone"）`
    );
  }
  if (!fssync.existsSync(STATIC_DIR)) {
    throw new Error(`未找到 .next/static 静态资源目录。`);
  }

  // 2. 清理旧产物。
  // seeds 特殊：`config/` 是本机数据（gitignore），CI 干净 checkout 上不存在——那时
  // 已提交的 seeds 就是发布事实来源，绝不能清掉后又无法再生。只有**确实要重写
  // apps.json**（config/apps.json 存在）时才动 seeds 目录。
  await fs.rm(CLI_RUNTIME_DIR, { recursive: true, force: true });
  await fs.mkdir(CLI_RUNTIME_DIR, { recursive: true });
  const canRegenerateSeedApps = fssync.existsSync(path.join(CONFIG_DIR, "apps.json"));

  // 3. 拷贝 standalone 整体结构
  console.log(`   - 拷贝 standalone 运行时...`);
  if (process.platform !== "win32") {
    // macOS / Linux 下使用系统原生 cp -R 保持依赖结构完全一致
    await execFileAsync("cp", ["-R", `${STANDALONE_DIR}/.`, CLI_RUNTIME_DIR]);
  } else {
    await copyDir(STANDALONE_DIR, CLI_RUNTIME_DIR);
  }

  // 4. 补齐 .next/static
  console.log(`   - 补齐 .next/static 静态资源...`);
  const targetStaticDir = path.join(CLI_RUNTIME_DIR, ".next", "static");
  if (process.platform !== "win32") {
    await fs.mkdir(targetStaticDir, { recursive: true });
    await execFileAsync("cp", ["-R", `${STATIC_DIR}/.`, targetStaticDir]);
  } else {
    await copyDir(STATIC_DIR, targetStaticDir);
  }

  // 5. 补齐 public
  if (fssync.existsSync(PUBLIC_DIR)) {
    console.log(`   - 补齐 public 资源...`);
    const targetPublicDir = path.join(CLI_RUNTIME_DIR, "public");
    if (process.platform !== "win32") {
      await fs.mkdir(targetPublicDir, { recursive: true });
      await execFileAsync("cp", ["-R", `${PUBLIC_DIR}/.`, targetPublicDir]);
    } else {
      await copyDir(PUBLIC_DIR, targetPublicDir);
    }
  }

  // 6. 白名单裁剪：Next standalone 在 monorepo 模式下镜像整个仓库根，
  // 直接拷贝会把本机用户数据（data/、designs/、config/）与全部源码带进
  // 发布 tarball（实测 233MB，且 sessions 属隐私数据）。只保留运行真正需要的部分。
  console.log(`   - 白名单裁剪 runtime（server.js/package.json/.next/node_modules/public + diagram 资产包）...`);
  const RUNTIME_KEEP = new Set([
    "server.js",
    "package.json",
    ".next",
    "node_modules",
    "public",
    // diagram 能力包资产：references/assets/scripts 被 Turbopack tracing 拷入
    // standalone 的 monorepo 布局（packages/ginkgo-diagram），运行时经
    // assetResolver 的 standalone-monorepo 策略定位；构建期内容随后在 8.5 修剪。
    "packages",
  ]);
  for (const entry of await fs.readdir(CLI_RUNTIME_DIR)) {
    if (!RUNTIME_KEEP.has(entry)) {
      await fs.rm(path.join(CLI_RUNTIME_DIR, entry), { recursive: true, force: true });
    }
  }
  // packages/ 只保留 diagram 资产包；其余 workspace 包源码已被 Turbopack 内联
  const mirrorPackagesDir = path.join(CLI_RUNTIME_DIR, "packages");
  if (fssync.existsSync(mirrorPackagesDir)) {
    for (const entry of await fs.readdir(mirrorPackagesDir)) {
      if (entry !== "ginkgo-diagram") {
        await fs.rm(path.join(mirrorPackagesDir, entry), { recursive: true, force: true });
      }
    }
    const diagramMirror = path.join(mirrorPackagesDir, "ginkgo-diagram");
    if (fssync.existsSync(diagramMirror)) {
      for (const entry of await fs.readdir(diagramMirror)) {
        if (entry !== "assets" && entry !== "references" && entry !== "scripts" &&
            !/^package\.json$|^README\.md$|^LICENSE$|^THIRD_PARTY_LICENSES\.md$|^UPSTREAM\.md$/.test(entry)) {
          await fs.rm(path.join(diagramMirror, entry), { recursive: true, force: true });
        }
      }
    }
  }

  // 9. 种子文件：只投影 apps.json，**禁止**把本机数据烘进发布包。
  //
  // 事故背景（2026-12）：这里曾经把 config/*.json **原样**拷进 seeds/，而 seeds/
  // 是入库且随 tarball 分发的——于是开发机上的数据源连接串、MCP 的 GitLab token、
  // 业务口径查询被打进每个新用户的 $GINKGO_HOME/config/（0.1.x ~ 0.2.x 的已发布
  // 版本全部受影响）。datasources / mcp-servers / certified-queries /
  // cross-source-map 是**纯本机数据**，任何情况下都不该随包分发；seeds 里的这四个
  // 文件必须是空模板（src/lib/cli-seeds-guard.test.ts 会拦）。
  //
  // 唯一允许从 config/ 投影的是 apps.json：seeds 只承载**种子应用**——npm 安装的
  // 第三方应用是用户本地运行态（其包不在 CLI 分发内），烘进 seeds 会让全新安装的
  // bootstrap 报包解析失败。投影为仅种子条目（seeded === true；legacy
  // `builtin: true` 兼容等价——Phase 4 迁移期一个版本后配置将只有 seeded）。
  if (canRegenerateSeedApps) {
    console.log(`   - 重投影种子应用清单（只保留 seeded 条目）...`);
    const cfg = await readJsonSafe(path.join(CONFIG_DIR, "apps.json"));
    if (cfg && Array.isArray(cfg.apps)) {
      // 白名单投影（D2）：只带种子条目的声明字段——运行态在 data/apps-state.json，
      // 本就不在 config 上；投影函数见 scripts/seed-projection.mjs（守卫同源）
      const seededOnly = projectSeedsAppsConfig(cfg);
      await fs.mkdir(CLI_SEEDS_DIR, { recursive: true });
      await fs.writeFile(
        path.join(CLI_SEEDS_DIR, "apps.json"),
        JSON.stringify(seededOnly, null, 2) + "\n"
      );
    }
  } else {
    console.log(`   - 种子文件使用已提交模板（无 config/apps.json 可投影）`);
  }

  // 9.5 种子应用 tarball（单一应用模型迁移 Phase 4，§3.6）：对 seeds/apps.json
  // 中 seeded 应用逐个 pnpm pack 物理放进 CLI 包 + manifest.json（版本 + sha256）。
  // 首启由宿主种子预装器解包安装（离线完成，不依赖 npm registry）。
  {
    const seedsAppsFile = path.join(CLI_SEEDS_DIR, "apps.json");
    const seedsApps = fssync.existsSync(seedsAppsFile) ? await readJsonSafe(seedsAppsFile) : null;
    const seededEntries = (seedsApps?.apps ?? []).filter(
      (a) => a.seeded === true || a.builtin === true
    );
    if (seededEntries.length === 0) {
      throw new Error(
        "组装校验失败：seeds/apps.json 无 seeded 应用条目（种子预装链路缺少清单，首启将没有任何应用）"
      );
    }

    // 包名 → workspace 目录（通用扫描，零硬编码清单）
    const nameToDir = new Map();
    for (const scope of ["packages/apps", "packages"]) {
      const scopeDir = path.join(REPO_ROOT, scope);
      if (!fssync.existsSync(scopeDir)) continue;
      for (const entry of await fs.readdir(scopeDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgFile = path.join(scopeDir, entry.name, "package.json");
        if (!fssync.existsSync(pkgFile)) continue;
        try {
          const pkg = JSON.parse(await fs.readFile(pkgFile, "utf-8"));
          if (pkg.name && !nameToDir.has(pkg.name)) {
            nameToDir.set(pkg.name, path.join(scopeDir, entry.name));
          }
        } catch {
          // 不可读的 package.json 不是应用包，跳过
        }
      }
    }
    // 官方应用单仓过渡态：迁出平台仓的种子应用（analytics）源码在
    // ginkgo-apps 单仓（vendor overrides 模式，同 tooling/pack-platform）——
    // 外仓目录扫描兜底；平台正式发版后此处换 npm 取物（版本钉 seeds/apps.json）
    const externalAppsDir = EXTERNAL_APPS_DIR;
    if (fssync.existsSync(externalAppsDir)) {
      for (const entry of await fs.readdir(externalAppsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgFile = path.join(externalAppsDir, entry.name, "package.json");
        if (!fssync.existsSync(pkgFile)) continue;
        try {
          const pkg = JSON.parse(await fs.readFile(pkgFile, "utf-8"));
          if (pkg.name && !nameToDir.has(pkg.name)) {
            nameToDir.set(pkg.name, path.join(externalAppsDir, entry.name));
          }
        } catch {
          // 不可读的 package.json 不是应用包，跳过
        }
      }
      console.log(
        `   - 外仓应用目录（过渡态 vendor）：${externalAppsDir}`
      );
    }

    const seedsAppsDir = path.join(CLI_SEEDS_DIR, "apps");
    await fs.rm(seedsAppsDir, { recursive: true, force: true });
    await fs.mkdir(seedsAppsDir, { recursive: true });

    console.log(`   - 打包种子应用 tarball（${seededEntries.length} 个）...`);
    const manifestApps = [];
    for (const entry of seededEntries) {
      const appDir = nameToDir.get(entry.package);
      if (!appDir) {
        throw new Error(
          `组装校验失败：种子应用 ${entry.id} 的包 ${entry.package} 在 workspace 中不存在`
        );
      }
      seedAppDirs.set(entry.package, appDir);
      // dist 缺失直接失败（CI 干净 checkout 漏建包 dist 会产出坏种子，宁可组装失败）
      if (!fssync.existsSync(path.join(appDir, "dist", "install.js"))) {
        throw new Error(
          `组装校验失败：${entry.package} 缺少 dist/install.js——先构建应用包（pnpm --filter ${entry.package} build）再 assemble`
        );
      }
      // pack（pnpm 10 起 --json 为多行 pretty JSON，且前置可能有告警行）：
      // 定位首个 "{" 解析到结尾，兼容 pnpm 9/10 两种输出形态
      const pack = await execFileAsync(
        "pnpm",
        ["pack", "--json", "--pack-destination", seedsAppsDir],
        { cwd: appDir, maxBuffer: 64 * 1024 * 1024 }
      );
      const jsonStart = pack.stdout.indexOf("{");
      const tarball = JSON.parse(pack.stdout.slice(jsonStart)).filename;
      const tgzPath = path.isAbsolute(tarball) ? tarball : path.join(seedsAppsDir, tarball);

      // 安装根出口必须真实在 tarball 内（坏种子到用户首启才崩，代价过高）
      const listing = await execFileAsync("tar", ["-tzf", tgzPath], { maxBuffer: 32 * 1024 * 1024 });
      if (!listing.stdout.split("\n").some((f) => f === "package/dist/install.js")) {
        throw new Error(`组装校验失败：种子 tarball ${path.basename(tgzPath)} 缺少 dist/install.js`);
      }

      const content = await fs.readFile(tgzPath);
      const sha256 = crypto.createHash("sha256").update(content).digest("hex");
      const appPkg = JSON.parse(await fs.readFile(path.join(appDir, "package.json"), "utf-8"));
      manifestApps.push({
        id: entry.id,
        name: entry.name ?? entry.id,
        package: entry.package,
        version: appPkg.version,
        file: path.basename(tgzPath),
        sha256,
        // 未发布到 registry 的种子（private）首启预装后必须以 file: 形态登记依赖，
        // 否则 npm 语义下的 plugins/package.json 会指向一个 registry 上不存在的
        // 包名——目录缺失时任何 npm install（含 D1 自愈）都会 E404。
        ...(appPkg.private === true ? { private: true } : {}),
      });
      console.log(`     ✓ ${entry.id}@${appPkg.version}（sha256 ${sha256.slice(0, 12)}…）`);
    }

    const cliPkg = JSON.parse(
      await fs.readFile(path.join(CLI_PKG_DIR, "package.json"), "utf-8")
    );
    const manifest = {
      generatedAt: new Date().toISOString(),
      cliVersion: cliPkg.version,
      apps: manifestApps,
    };
    await fs.writeFile(
      path.join(seedsAppsDir, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n"
    );
    console.log(`     ✓ seeds/apps/manifest.json 写入（${manifestApps.length} 个种子应用）`);
  }


  // 9.5 全量重建守卫（v0.4.0 发布实测）：各 L2 包的 dist 若为增量构建，
  // tsup 不清理旧 chunk——两代 zodTool 实现（def.parameters 旧 / def.inputSchema
  // 新）会在 dist 内共存，runtime 镜像后工具调用随机命中旧实现
  // （"safeParse of undefined"，v0.4.0 回归实测 list_dir/read_file 全灭）。
  // 这里对参与 runtime 的 L2 包强制 clean build：dist 先删后建。
  {
    const L2_CLEAN_BUILD = [
      "packages/ginkgo-app-sdk",
      "packages/ginkgo-models",
      "packages/ginkgo-datasources",
      "packages/ginkgo-components",
      "packages/ginkgo-harness-core",
      "packages/ginkgo-sandbox",
      "packages/ginkgo-llm",
      "packages/ginkgo-diagram",
      "packages/ginkgo-web",
    ];
    let cleaned = 0;
    for (const rel of L2_CLEAN_BUILD) {
      const distDir = path.join(REPO_ROOT, rel, "dist");
      if (fssync.existsSync(distDir)) {
        await fs.rm(distDir, { recursive: true, force: true });
        cleaned++;
      }
    }
    if (cleaned > 0) {
      console.log(
        `   - L2 全量重建守卫：清理 ${cleaned} 个包的增量 dist（防止双代 chunk 共存随版分发）...`
      );
      await execFileAsync(
        "pnpm",
        ["-r", "--filter", "./packages/**", "run", "build"],
        { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 }
      );
      console.log("     ✓ L2 包已 clean rebuild");
    }
  }

  // 9.6 种子依赖闭包物化（Phase 4）：seeded 应用的三方依赖（pptxgenjs/exceljs/
  // dsh-browser-view…）不在宿主 trace 图里——把它们所在的 .pnpm 店内条目复制进
  // runtime/.pnpm，步骤 7 的 hoisted 重建即会自动平铺（含传递闭包与冲突嵌套）。
  // 缺此步：首启种子预装的包在 plugins 树解析不到三方依赖（pkg:smoke/cli:smoke 拦截）。
  // L2 发布形态依赖（datasources→exceljs 等）同属「宿主 trace 不含」的供给面——
  // 并入同一 BFS（下方 pushDep 追加根）。
  const RUNTIME_SUPPLIED_L2 = [
    "packages/ginkgo-datasources",
    "packages/ginkgo-harness-core",
    "packages/ginkgo-sandbox",
    "packages/ginkgo-llm",
    "packages/ginkgo-models",
    "packages/ginkgo-app-sdk",
  ];
  {
    const seedsAppsFile = path.join(CLI_SEEDS_DIR, "apps.json");
    const seedsApps = fssync.existsSync(seedsAppsFile) ? await readJsonSafe(seedsAppsFile) : null;
    const seededEntries = (seedsApps?.apps ?? []).filter(
      (a) => a.seeded === true || a.builtin === true
    );
    // 目标 = STANDALONE 源树的 .pnpm（rebuild 的 collectPinnedDeps 从这里收集，
    // runtime 副本会在重建时整体删除——Phase 4 实测物化到 runtime 副本无效）
    const standalonePnpm = path.join(STANDALONE_DIR, "node_modules", ".pnpm");

    // BFS：app 直接依赖 → 店内条目 → 该条目的依赖边（相对软链 realpath）
    const visitedEntries = new Set();
    const queue = [];
    // 依赖入队（scoped 容器下钻一层取真实包条目）——for 循环与下方 while
    // 闭包遍历共用同一份（此前两处各存一份，作用域不同才没炸）
    const pushDep = async (dir, name, isLink, isDir) => {
      if (name.startsWith(".")) return;
      if (name.startsWith("@") && isDir && !isLink) {
        for (const inner of await fs.readdir(path.join(dir, name), { withFileTypes: true })) {
          queue.push(path.join(dir, name, inner.name));
        }
        return;
      }
      queue.push(path.join(dir, name));
    };
    for (const entry of seededEntries) {
      const appDir = seedAppDirs.get(entry.package);
      if (!appDir) {
        throw new Error(`组装校验失败：${entry.package} 的 workspace 目录未登记（种子打包步缺失）`);
      }
      // 外仓单仓（nodeLinker=hoisted）依赖平铺在单仓根——应用目录无
      // node_modules，闭包由 9.6b 按声明依赖物化，跳过店内 BFS
      const isExternalApp = appDir.startsWith(EXTERNAL_APPS_DIR + path.sep);
      const appNm = path.join(appDir, "node_modules");
      if (!isExternalApp) {
        if (!fssync.existsSync(appNm)) {
          throw new Error(
            `组装校验失败：${entry.package} 的 node_modules 不存在（先 pnpm install）`
          );
        }
        for (const dep of await fs.readdir(appNm, { withFileTypes: true })) {
          await pushDep(appNm, dep.name, dep.isSymbolicLink(), dep.isDirectory());
        }
      }
    }

    // L2 发布形态依赖并入 BFS（宿主 trace 不含，插件树运行时 require 面）：
    // datasources→exceljs/mysql2/pg/duckdb/clickhouse 等；@ginkgolab/* 内部
    // 互引由 L2 镜像整体物化，此处跳过。pnpm 非提升布局下依赖软链在各 L2
    // 包自己的 node_modules（仓库根没有），realpath 进 .pnpm 店内条目。
    for (const rel of RUNTIME_SUPPLIED_L2) {
      const l2Manifest = JSON.parse(
        await fs.readFile(path.join(REPO_ROOT, rel, "package.json"), "utf8"),
      );
      const l2Nm = path.join(REPO_ROOT, rel, "node_modules");
      if (!fssync.existsSync(l2Nm)) continue;
      for (const dep of Object.keys(l2Manifest.dependencies ?? {})) {
        if (dep.startsWith("@ginkgolab/")) continue;
        const depPath = path.join(l2Nm, dep);
        if (!fssync.existsSync(depPath)) continue;
        const st = await fs.lstat(depPath);
        await pushDep(l2Nm, dep, st.isSymbolicLink(), st.isDirectory());
      }
    }

    let copied = 0;
    while (queue.length > 0) {
      const linkPath = queue.shift();
      const real = await fs.realpath(linkPath).catch(() => null);
      if (!real) continue;
      // 店内条目根 = realpath 向上两层（.../node_modules/<name> → .pnpm/<entry>）
      const nmIndex = real.lastIndexOf(`${path.sep}node_modules${path.sep}`);
      if (nmIndex === -1) continue;
      const entryRoot = real.slice(0, nmIndex);
      const entryName = path.basename(entryRoot);
      // 去重键用店内条目名（含版本/peer 后缀），不能用包名——同名多版本
      // 只走一遍会漏物化另一份副本（历史上以 depName 去重）
      if (visitedEntries.has(entryName)) continue;
      visitedEntries.add(entryName);

      // standalone 店内已存在同名条目：只续走它的依赖边（版本以平铺为准）
      const runtimeEntry = path.join(standalonePnpm, entryName);
      const needCopy = !fssync.existsSync(runtimeEntry);
      const probeNm = needCopy ? path.join(entryRoot, "node_modules") : path.join(runtimeEntry, "node_modules");
      const subs = await fs.readdir(probeNm, { withFileTypes: true }).catch(() => []);
      for (const sub of subs) {
        await pushDep(probeNm, sub.name, sub.isSymbolicLink(), sub.isDirectory());
      }
      if (!needCopy) continue;

      // 复制店内条目（相对软链随复制保留，目标条目名一致即可解析）
      await fs.mkdir(path.dirname(runtimeEntry), { recursive: true });
      await fs.cp(entryRoot, runtimeEntry, { recursive: true });
      copied++;
    }
    console.log(`   - 物化种子依赖闭包到 standalone/.pnpm：${visitedEntries.size} 个包（新复制店内条目 ${copied} 个）...`);
  }

  // 7. 以 hoisted 布局重建 node_modules（全实体、零软链，registry 可上传、
  // Node 经典解析可用）。旧 pnpm 布局的软链会让 publish 被 415 拒收，
  // 简单物化软链又会破坏 realpath 解析，故整体重建。
  console.log(`   - 重建 node_modules（pnpm hoisted 布局）...`);
  await rebuildNodeModulesHoisted(CLI_RUNTIME_DIR);

  // 8.6 有状态 L2 镜像（必须在 hoisted 重建之后——重建会整体删除并重写 node_modules）（批次 C+，Tier 规则改写）：应用 dist 对
  // @ginkgolab/{datasources,harness-core,sandbox,llm} 保持 external（裸 require），
  // 运行期从 runtime/node_modules 解析——这里把发布形态（pnpm pack，exports 指向
  // dist）落进去，连同 @ai-sdk/{anthropic,openai}（llm/harness-core 的闭包，
  // standalone 打包不含它们：宿主把 L2 bundle 进了 chunk）。种子闭包供给
  // （provisionDependencyClosure）与动态安装（installAppPackage）都从这里取。
  {
    // L2 闭包镜像：五个有状态 L2 + 它们 dependencies 引用的两个纯包
    //（datasources/harness-core/sandbox/llm 的 dist 都裸 require app-sdk；
    //  llm 还 require models——镜像缺了会在"插件树 → runtime 副本"链上断掉）
    console.log(`   - 物化有状态 L2 到 runtime/node_modules（${RUNTIME_SUPPLIED_L2.length} 个）...`);
    const l2Tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-l2-mirror-"));
    try {
      for (const rel of RUNTIME_SUPPLIED_L2) {
        const abs = path.join(REPO_ROOT, rel);
        const { stdout } = await execFileAsync(
          "pnpm",
          ["pack", "--json", "--pack-destination", l2Tmp],
          { cwd: abs, maxBuffer: 64 * 1024 * 1024 }
        );
        // pnpm 可能夹带告警行；filename 可能是绝对路径（--pack-destination 绝对时）。
        // 输出形态：单包为对象、多包为数组（与 seeds 9.5 同一容错）。
        const jsonStart = stdout.indexOf("{");
        const parsedPack = JSON.parse(stdout.slice(jsonStart));
        const packInfo = Array.isArray(parsedPack) ? parsedPack[0] : parsedPack;
        const tarball = path.basename(packInfo.filename);
        const dest = path.join(
          CLI_RUNTIME_DIR,
          "node_modules",
          "@ginkgolab",
          path.basename(rel).replace("ginkgo-", "")
        );
        await fs.rm(dest, { recursive: true, force: true });
        await fs.mkdir(dest, { recursive: true });
        await execFileAsync("tar", ["-xzf", path.join(l2Tmp, tarball), "-C", dest, "--strip-components", "1"], {
          maxBuffer: 64 * 1024 * 1024,
        });
        console.log(`     ✓ @ginkgolab/${path.basename(rel).replace("ginkgo-", "")}`);
      }
      // @ai-sdk/* 闭包：从仓库 node_modules 原样拷贝（普通 npm 包，锁文件钉版）
      for (const aiSdk of ["@ai-sdk/anthropic", "@ai-sdk/openai"]) {
        const src = await (async () => {
          try {
            return path.dirname(
              (
                await execFileAsync("node", [
                  "-p",
                  `require.resolve("${aiSdk}/package.json", { paths: [${JSON.stringify(REPO_ROOT)} + "/packages/ginkgo-harness-core"] })`,
                ])
              ).stdout.trim()
            );
          } catch {
            return null;
          }
        })();
        if (!src) {
          throw new Error(
            `组装校验失败：runtime 闭包缺 ${aiSdk}（llm/harness-core external 化的前置）——请先 pnpm install`
          );
        }
        const dest = path.join(CLI_RUNTIME_DIR, "node_modules", aiSdk);
        await fs.rm(dest, { recursive: true, force: true });
        await fs.mkdir(dest, { recursive: true }); // cp -R src/. dest 需要 dest 已存在
        if (process.platform !== "win32") {
          await execFileAsync("cp", ["-R", `${src}/.`, dest]);
        } else {
          await copyDir(src, dest);
        }
      }
    } finally {
      await fs.rm(l2Tmp, { recursive: true, force: true });
    }
  }

  // 9.6c+ 供给完整性自检（结构防线）：六个有状态 L2 声明的每个运行时依赖
  // 必须在 runtime 供给内可解析（顶层平铺或 .pnpm 店内条目）——缺失即组装
  // 失败。背景：datasources→exceljs 曾从 runtime 消失（L2 镜像不跟随依赖），
  // 「装了数据类应用才炸」的运行期问题必须在此变成构建期红线。
  {
    const runtimeNm = path.join(CLI_RUNTIME_DIR, "node_modules");
    const runtimePnpm = path.join(runtimeNm, ".pnpm");
    const pnpmEntries = fssync.existsSync(runtimePnpm) ? await fs.readdir(runtimePnpm) : [];
    const missing = [];
    for (const rel of RUNTIME_SUPPLIED_L2) {
      const manifest = JSON.parse(
        await fs.readFile(path.join(REPO_ROOT, rel, "package.json"), "utf8"),
      );
      for (const dep of Object.keys(manifest.dependencies ?? {})) {
        if (dep.startsWith("@ginkgolab/")) continue; // 内部互引由 L2 镜像物化
        const topOk = fssync.existsSync(path.join(runtimeNm, dep));
        const storePrefix = `${dep.replace("/", "+")}@`;
        const storeOk = pnpmEntries.some((e) => e.startsWith(storePrefix));
        if (!topOk && !storeOk) missing.push(`${rel} → ${dep}`);
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `组装校验失败：runtime 供给缺口（L2 运行时依赖不可解析，安装形态必炸）：\n  ${missing.join("\n  ")}`
      );
    }
    console.log(`     ✓ 供给完整性自检：L2 运行时依赖全部可解析`);
  }

  // 9.6b 外仓 hoisted 布局闭包物化（过渡态 vendor）：ginkgo-apps 单仓
  // nodeLinker=hoisted——依赖平铺在单仓根 node_modules，应用目录内没有软链
  // 条目（上方 .pnpm BFS 扫不到）。按应用声明的依赖闭包从单仓根逐包物化到
  // runtime（hoisted 风格实目录）：@ginkgolab/* 跳过（runtime 已镜像 L2，
  // 种子预装器对平台包按 runtime 供给），只物化三方依赖。
  {
    const externalAppsDir = EXTERNAL_APPS_DIR;
    const externalRootNm = path.join(externalAppsDir, "..", "node_modules");
    if (fssync.existsSync(externalRootNm)) {
      let hoistedCopied = 0;
      const hoistedSeen = new Set();
      const hoistedQueue = [];
      // seeds/apps.json 为 9.6 打包步落盘的投影（只含 seeded 条目）——本块自取，
    // 不依赖上方块内的 const 作用域
    const hoistedSeedsFile = path.join(CLI_SEEDS_DIR, "apps.json");
    const hoistedSeeds = fssync.existsSync(hoistedSeedsFile)
      ? await readJsonSafe(hoistedSeedsFile)
      : null;
    const hoistedEntries = (hoistedSeeds?.apps ?? []).filter(
      (a) => a.seeded === true || a.builtin === true
    );
    for (const entry of hoistedEntries) {
        // 外仓应用包目录 = 外仓 apps/<name>（package 名 @ginkgolab/app-<name>）
        const appDir = path.join(externalAppsDir, entry.package.replace("@ginkgolab/app-", ""));
        if (!fssync.existsSync(path.join(appDir, "package.json"))) continue;
        try {
          const appPkg = JSON.parse(
            await fs.readFile(path.join(appDir, "package.json"), "utf8")
          );
          for (const dep of Object.keys(appPkg.dependencies ?? {})) {
            hoistedQueue.push(dep);
          }
        } catch {
          // 不可读的 package.json 跳过（上方打包步已校验过，防御性容错）
        }
      }
      while (hoistedQueue.length > 0) {
        const name = hoistedQueue.shift();
        if (!name || hoistedSeen.has(name)) continue;
        hoistedSeen.add(name);
        // 平台包由 runtime L2 镜像供给（版本与宿主一致），不从外仓物化
        if (name.startsWith("@ginkgolab/")) continue;
        const from = path.join(externalRootNm, name);
        if (!fssync.existsSync(path.join(from, "package.json"))) continue;
        const runtimeTarget = path.join(CLI_RUNTIME_DIR, "node_modules", name);
        if (!fssync.existsSync(runtimeTarget)) {
          await fs.cp(from, runtimeTarget, { recursive: true });
          hoistedCopied++;
        }
        try {
          const pkg = JSON.parse(
            await fs.readFile(path.join(runtimeTarget, "package.json"), "utf8")
          );
          for (const dep of Object.keys(pkg.dependencies ?? {})) {
            if (!hoistedSeen.has(dep)) hoistedQueue.push(dep);
          }
        } catch {
          // 无 dependencies 字段的包即叶子，入队结束
        }
      }
      if (hoistedCopied > 0) {
        console.log(
          `   - 外仓 hoisted 闭包物化到 runtime/node_modules：${hoistedCopied} 个包...`
        );
      }
    }

    // 9.6c 种子闭包 dev 工具链裁剪：闭包 BFS 沿 dependencies 传递，会把上游
    // 包的"打包习惯依赖"连带着物化——@openuidev/react-lang 把 typescript 声明
    // 进 dependencies（编译期工具），devtools 同族。它们不在预装器闭包校验
    // 清单的必需集语义内，运行时也未消费（cli:smoke 种子 2/2 + 闭包探针
    // 实证）。npm 300MB tarball 上限的体积守卫依赖本裁剪。
    const SEED_CLOSURE_DEV_PRUNE = ["@openuidev/devtools", "typescript"];
    for (const name of SEED_CLOSURE_DEV_PRUNE) {
      await fs.rm(path.join(CLI_RUNTIME_DIR, "node_modules", name), {
        recursive: true,
        force: true,
      });
    }

    // 9.6c'' 类型声明剪裁（*.d.ts/.d.mts/.d.cts）：CLI runtime 是纯 JS
    // 运行时（require/Node 解析忽略 types 条件），类型声明零消费——
    // 实测 59MB，为 tarball 体积守卫的最大单项
    {
      const nmDir = path.join(CLI_RUNTIME_DIR, "node_modules");
      const F = { maxBuffer: 8 * 1024 * 1024 };
      for (const pattern of ["*.d.ts", "*.d.mts", "*.d.cts"]) {
        await execFileAsync("find", [nmDir, "-name", pattern, "-type", "f", "-delete"], F).catch(() => {});
      }
      console.log("   - 类型声明剪裁（*.d.ts 系列）完成");
    }

    // 9.6c'' 运行时非必需文件剪裁（tarball 体积守卫配套）：sourcemap/
    // 文档/变更日志——运行时零消费（调试与文档资产随 npm 包分发即可，
    // CLI 分发的是离线运行时本体）。LICENSE 保留（再分发合规）。
    {
      const nmDir = path.join(CLI_RUNTIME_DIR, "node_modules");
      const F = { maxBuffer: 8 * 1024 * 1024 };
      await execFileAsync("find", [nmDir, "-name", "*.map", "-type", "f", "-delete"], F).catch(() => {});
      await execFileAsync("find", [nmDir, "-name", "*.md", "-type", "f", "-delete"], F).catch(() => {});
      await execFileAsync("find", [nmDir, "-name", "CHANGELOG*", "-delete"], F).catch(() => {});
      await execFileAsync(
        "bash",
        ["-c", `find "${nmDir}" -type d -name docs -prune -exec rm -rf {} +`],
        F
      ).catch(() => {});
      console.log("   - 运行时非必需文件剪裁（*.map/*.md/CHANGELOG/docs）完成");
    }
    // 9.6c' 体积审计（linux 闭包与本地 darwin 存在平台二进制差异——
    // 本地 pack 尺寸不代表 CI，大头顶列表打进日志供精准剪裁）
    {
      const nmDir = path.join(CLI_RUNTIME_DIR, "node_modules");
      const topDirs = (await fs.readdir(nmDir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => path.join(nmDir, e.name));
      const sizes = [];
      for (const d of topDirs) {
        const out = await execFileAsync("du", ["-sm", d], { maxBuffer: 1024 * 1024 }).catch(() => null);
        if (out) sizes.push({ dir: path.basename(d), mb: parseInt(out.stdout, 10) });
      }
      sizes.sort((a, b) => b.mb - a.mb);
      console.log(
        "   - runtime 闭包体积 top15(MB)：\n" +
          sizes.slice(0, 15).map((x) => `     ${String(x.mb).padStart(5)}  ${x.dir}`).join("\n")
      );
    }



    // 9.6c bundleDependencies 枚举：npm pack 的默认忽略规则会剥掉嵌套
    // node_modules（平台原生可选依赖因 optionalDependencies 豁免幸存，其余
    // 闭包条目全部丢失——实测 exceljs/mysql2/process-nextick-args 被剪）。
    // 把 runtime/node_modules 顶层条目全量登记进 bundleDependencies，npm
    // pack 即按名打包（含各自完整目录）。由 assemble 生成，人工勿编辑。
    {
      const runtimeNm = path.join(CLI_RUNTIME_DIR, "node_modules");
      const bundled = [];
      for (const entry of await fs.readdir(runtimeNm, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        if (entry.name.startsWith("@")) {
          for (const inner of await fs.readdir(path.join(runtimeNm, entry.name), { withFileTypes: true })) {
            bundled.push(`${entry.name}/${inner.name}`);
          }
        } else {
          bundled.push(entry.name);
        }
      }
      bundled.sort();
      const cliPkgPath = path.join(REPO_ROOT, "packages/ginkgo-cli/package.json");
      const cliPkg = JSON.parse(await fs.readFile(cliPkgPath, "utf8"));
      const prev = JSON.stringify(cliPkg.bundleDependencies ?? []);
      if (prev !== JSON.stringify(bundled)) {
        cliPkg.bundleDependencies = bundled;
        await fs.writeFile(cliPkgPath, `${JSON.stringify(cliPkg, null, 2)}\n`);
        console.log(`   - bundleDependencies 生成（${bundled.length} 个，随 runtime 闭包分发）...`);
      }
    }
  }



  // 8. 禁止目录断言：runtime 里绝不允许出现本机数据/配置目录，
  // 这是发布前最后一道防数据泄露闸（发生在打包 tarball 之前）。
  for (const forbidden of ["data", "designs", "config"]) {
    if (fssync.existsSync(path.join(CLI_RUNTIME_DIR, forbidden))) {
      throw new Error(
        `组装校验失败：runtime 不应包含 ${forbidden}/（可能夹带了本机用户数据，禁止发布）`
      );
    }
  }

  // 10. 清理 runtime 下的测试文件（避免无用体积与测试混淆）
  console.log(`   - 清理运行时冗余测试文件...`);
  if (process.platform !== "win32") {
    await execFileAsync("find", [CLI_RUNTIME_DIR, "-name", "*.test.*", "-delete"]).catch(() => {});
  }

  // 11. 回读断言校验
  const targetServerJs = path.join(CLI_RUNTIME_DIR, "server.js");
  if (!fssync.existsSync(targetServerJs)) {
    throw new Error(`组装校验失败：未找到目标 ${targetServerJs}`);
  }
  if (!fssync.existsSync(targetStaticDir)) {
    throw new Error(`组装校验失败：未找到目标 ${targetStaticDir}`);
  }
  // 重建后的 runtime 必须零软链（registry 硬约束），含 .next/node_modules
  const links = await countSymlinks(CLI_RUNTIME_DIR);
  if (links > 0) {
    throw new Error(`组装校验失败：node_modules 仍含 ${links} 个软链，npm registry 会拒收 tarball`);
  }
  // 平台原生包必须已剔除（改由 CLI 包 optionalDependencies 分发）；
  // 用 os/cpu 字段通用识别，不硬编码 scope（新增原生依赖也能覆盖）
  const leftoverNative = await findPlatformPackages(path.join(CLI_RUNTIME_DIR, "node_modules"));
  if (leftoverNative.length > 0) {
    throw new Error(
      `组装校验失败：runtime 仍含平台原生包 ${leftoverNative.map((p) => p.name).join(", ")}` +
        `（应改由 optionalDependencies 分发）`
    );
  }
  // 纯 JS 侧必须仍在（否则数据源功能缺失）
  for (const required of ["@duckdb/node-api", "@duckdb/node-bindings", "sharp"]) {
    if (!fssync.existsSync(path.join(CLI_RUNTIME_DIR, "node_modules", required))) {
      throw new Error(`组装校验失败：runtime 缺少 ${required}（数据源/图片能力将不可用）`);
    }
  }
  console.log(`     ✓ 平台原生包已剔除，纯 JS 侧完整（native 由 optionalDependencies 分发）`);

  // **关键依赖可解析性**：runtime 启动第一行就是 `require("next")`，它要求
  // next 包的 `main`（dist/server/next.js）真实存在。pnpm 的 dir-clone 缓存或
  // 中断的安装都可能留下"半截包"（package.json 在、main 不在），表现为启动期
  // `Cannot find module .../next/dist/server/next.js`——只在用户跑 CLI 时才炸。
  // 这里在组装期用与运行时**完全相同**的解析路径探一次，坏包当场失败。
  {
    const probeTargets = ["next", "react", "react-dom"];
    for (const target of probeTargets) {
      try {
        await execFileAsync(
          process.execPath,
          ["-e", `require.resolve(${JSON.stringify(target)});`],
          { cwd: CLI_RUNTIME_DIR, timeout: 60_000 }
        );
      } catch (err) {
        throw new Error(
          `组装校验失败：runtime 无法解析 ${target}（包可能被截断/缓存损坏）：` +
            `${err instanceof Error ? err.message.split("\n")[0] : String(err)}`
        );
      }
    }
    console.log(`     ✓ 关键依赖可解析（${probeTargets.join(" / ")}，与运行时同一解析路径）`);
  // peer 兼容断言（W6b）：闭包内 peer 缺失必须显式豁免（见 PEER_EXEMPTIONS）
  assertPeerCompatibility(CLI_PKG_DIR + "/runtime");
  }

  // 11.5 diagram 代码形态就位（批次 C+ Tier 改写）：diagram 与其他有状态 L2 同判
  // ——external + runtime 供给，但落点用 **packages/ginkgo-diagram 同一目录**：
  // assetResolver 的 package-json 策略要求"包目录同时有 references/assets/scripts"，
  // 代码 require 与资产定位共用一根。做法：pnpm pack 发布形态（exports→dist）就地
  // 解包覆盖（资产目录以发布形态为准），再把 references/scripts/assets 的**运行时
  // 裁剪版**保留（发布形态资产超集时以包内为准即可）。plugins 树对 diagram 的
  // 符号链接（resolveRuntimePackageSource 专门分支）指向本目录，代码/资产同源。
  {
    const diagramDir = path.join(CLI_RUNTIME_DIR, "packages", "ginkgo-diagram");
    if (fssync.existsSync(diagramDir)) {
      console.log(`   - diagram 代码形态就位（pack → 覆盖 packages/ginkgo-diagram）...`);
      const l2Tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-diagram-mirror-"));
      try {
        const { stdout } = await execFileAsync(
          "pnpm",
          ["pack", "--json", "--pack-destination", l2Tmp],
          { cwd: path.join(REPO_ROOT, "packages", "ginkgo-diagram"), maxBuffer: 128 * 1024 * 1024 }
        );
        const jsonStart = stdout.indexOf("{");
        const parsedPack = JSON.parse(stdout.slice(jsonStart));
        const packInfo = Array.isArray(parsedPack) ? parsedPack[0] : parsedPack;
        const tgz = path.isAbsolute(packInfo.filename)
          ? packInfo.filename
          : path.join(l2Tmp, packInfo.filename);
        // 解包覆盖：dist 与 publish package.json 就位；references/assets/scripts
        // 若包内版本与运行时裁剪版并存，以解包结果为准（发布态是权威来源）
        await execFileAsync("tar", ["-xzf", tgz, "-C", diagramDir, "--strip-components", "1"], {
          maxBuffer: 128 * 1024 * 1024,
        });
        console.log(`     ✓ diagram dist + assets 同根就位`);
      } finally {
        await fs.rm(l2Tmp, { recursive: true, force: true });
      }
    }
  }

  // 11.6 skills 供给（0.9.0，docs/skills-mechanism-plan.md）：与 diagram 同判
  // ——external + runtime 供给。plugins 树对 @ginkgolab/skills 的解析走
  // runtime/packages/ginkgo-skills（发布形态：exports → dist，含 node:fs 面
  // loader/resolver）。skills 无资产目录，pack → 解包即可。
  {
    console.log(`   - skills 代码形态就位（pack → 覆盖 packages/ginkgo-skills）...`);
    const skillsDir = path.join(CLI_RUNTIME_DIR, "packages", "ginkgo-skills");
    const l2Tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-skills-mirror-"));
    try {
      const { stdout } = await execFileAsync(
        "pnpm",
        ["pack", "--json", "--pack-destination", l2Tmp],
        { cwd: path.join(REPO_ROOT, "packages", "ginkgo-skills"), maxBuffer: 128 * 1024 * 1024 }
      );
      const jsonStart = stdout.indexOf("{");
      const parsedPack = JSON.parse(stdout.slice(jsonStart));
      const packInfo = Array.isArray(parsedPack) ? parsedPack[0] : parsedPack;
      const tgz = path.isAbsolute(packInfo.filename)
        ? packInfo.filename
        : path.join(l2Tmp, packInfo.filename);
      await fs.mkdir(skillsDir, { recursive: true });
      await execFileAsync("tar", ["-xzf", tgz, "-C", skillsDir, "--strip-components", "1"], {
        maxBuffer: 128 * 1024 * 1024,
      });
      console.log(`     ✓ skills dist 就位`);
    } finally {
      await fs.rm(l2Tmp, { recursive: true, force: true });
    }
  }

  // 12. diagram 能力包资产断言：发布态必须携带完整规范/模板/提取脚本，
  // 且被剪成运行时形态（无 src/dist/test-fixtures）。缺失即图表能力在 CLI 安装态不可用。
  {
    const diagramAssets = path.join(CLI_RUNTIME_DIR, "packages", "ginkgo-diagram");
    if (!fssync.existsSync(diagramAssets)) {
      throw new Error(
        "组装校验失败：runtime 缺少 packages/ginkgo-diagram（图表能力资产未被 tracing，图表功能在 CLI 安装态不可用）"
      );
    }
    for (const requiredDir of ["assets", "references", "scripts"]) {
      if (!fssync.existsSync(path.join(diagramAssets, requiredDir))) {
        throw new Error(`组装校验失败：diagram 资产缺少 ${requiredDir}/（发布产物被裁剪）`);
      }
    }
    const references = await fs.readdir(path.join(diagramAssets, "references"));
    const referencesMd = references.filter((f) => f.endsWith(".md"));
    if (referencesMd.length < 70) {
      throw new Error(`组装校验失败：diagram references 仅 ${referencesMd.length} 份 .md（应 ≥70，发布产物被裁剪）`);
    }
    const assets = await fs.readdir(path.join(diagramAssets, "assets"));
    const requiredAssets = ["icons.html", "template.html", "template-dark.html", "template-full.html", "template-motion.html", "template-terminal.html"];
    const missingAssets = requiredAssets.filter((f) => !assets.includes(f));
    if (missingAssets.length > 0) {
      throw new Error(`组装校验失败：diagram assets 缺少 ${missingAssets.join(", ")}`);
    }
    const scripts = await fs.readdir(path.join(diagramAssets, "scripts"));
    const requiredScripts = ["mermaid_extract.py", "drawio_extract.py", "excalidraw_extract.py", "plantuml_extract.py", "self_check.py", "verify_geometry.py", "export_svg.py"];
    const missingScripts = requiredScripts.filter((f) => !scripts.includes(f));
    if (missingScripts.length > 0) {
      throw new Error(`组装校验失败：diagram scripts 缺少 ${missingScripts.join(", ")}`);
    }
    // 批次 C+ 后 dist/ 是**合法内容**（diagram external 化：代码 require 与资产定位
    // 同根，见 11.5）——只禁止 src/ 与 test-fixtures/（源码与测试不入发布产物）
    for (const pruned of ["src", "test-fixtures"]) {
      if (fssync.existsSync(path.join(diagramAssets, pruned))) {
        throw new Error(`组装校验失败：diagram 资产仍含构建期内容 ${pruned}/（应已修剪）`);
      }
    }
    if (!fssync.existsSync(path.join(diagramAssets, "dist", "index.js"))) {
      throw new Error("组装校验失败：diagram dist/index.js 缺失（external 化后代码 require 不可解析）");
    }
    console.log(
      `     ✓ diagram 能力包资产完整（references ${referencesMd.length} 份 · assets ${assets.length} 文件 · scripts ${scripts.length} 脚本）`
    );
  }

  // 13. 应用模板同步（ginkgo create 分发母版，docs/cli-create-app-plan.md §3.2）：
  // 单一事实来源在 packages/ginkgo-app-build/template（与构建契约同包演进），
  // 此处全量覆盖同步到 CLI templates/app（含 .gitignore 等 dotfile；token 占位符
  // 原样分发，由 create 命令运行时盖章）。漂移守卫：src/lib/cli-template-guard.test.ts。
  {
    const templateSrc = path.join(REPO_ROOT, "packages", "ginkgo-app-build", "template");
    const templateDest = path.join(CLI_PKG_DIR, "templates", "app");
    if (!fssync.existsSync(templateSrc)) {
      throw new Error("组装校验失败：缺少应用模板源 packages/ginkgo-app-build/template（ginkgo create 分发母版）");
    }
    await fs.rm(templateDest, { recursive: true, force: true });
    await copyDir(templateSrc, templateDest);
    console.log(`   - 应用模板已同步 → templates/app（ginkgo create 分发母版）`);
  }

  // tarball 体积守卫（npm registry 上限 300MiB=314572800 bytes）：pnpm 的
  // 打包语义与 npm 不同（本仓实测 darwin 229MB/linux 更大），413 只会在
  // publish 期黑盒出现——这里在组装期实测一次，超限即失败并列出大头
  {
    const cliDir = path.join(REPO_ROOT, "packages/ginkgo-cli");
    const packDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-cli-size-"));
    try {
      await execFileAsync("pnpm", ["pack", "--pack-destination", packDir], {
        cwd: cliDir, maxBuffer: 64 * 1024 * 1024,
      });
      const [tgz] = (await fs.readdir(packDir)).filter((f) => f.endsWith(".tgz"));
      const { size } = await fs.stat(path.join(packDir, tgz));
      const mb = Math.round(size / 1024 / 1024);
      console.log(`   - CLI tarball 实测：${mb}MB（上限 300MB）`);
      if (size > 314572800) {
        const top = await execFileAsync(
          "bash",
          ["-c", `du -am "${cliDir}/runtime/node_modules" 2>/dev/null | sort -rn | head -20`],
          { maxBuffer: 1024 * 1024 }
        );
        throw new Error(
          `CLI tarball ${mb}MB 超 npm 300MB 上限——runtime 闭包需进一步裁剪。` +
            `大头清单：\n${top.stdout}`
        );
      }
    } finally {
      await fs.rm(packDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  // runtime ABI 新鲜度断言：standalone 是增量构建产物——若 platform 契约常量
  // 变更（如 CLIENT_RUNTIME_ABI_VERSION bump）后未重跑 pnpm build，这里会拷到
  // 旧 ABI 的服务端 chunk，且 chunk 文件名/大小可能与新构建几乎一致而难以肉眼
  // 察觉（2026-12-22 dev-link 实测：宿主报 ABI 1 vs 应用 ABI 2 拒载）。
  // 扫描 runtime 服务端 chunks 里内联的 currentHostRuntime 字面量，与 runtime
  // 镜像 app-sdk 导出的当前常量逐一对账，不一致即组装失败。
  {
    const { pathToFileURL } = await import("node:url");
    const sdkMod = await import(
      pathToFileURL(path.join(CLI_RUNTIME_DIR, "node_modules", "@ginkgolab", "app-sdk", "dist", "index.js")).href
    );
    const expectedAbi = sdkMod.CLIENT_RUNTIME_ABI_VERSION;
    const chunksDir = path.join(CLI_RUNTIME_DIR, ".next", "server", "chunks");
    if (fssync.existsSync(chunksDir)) {
      const drifted = [];
      for (const entry of await fs.readdir(chunksDir)) {
        if (!entry.endsWith(".js")) continue;
        const chunk = await fs.readFile(path.join(chunksDir, entry), "utf8");
        const re = /\{platformVersion:"([^"]+)",clientAbi:(\d+)\}/g;
        let m;
        while ((m = re.exec(chunk))) {
          if (Number(m[2]) !== expectedAbi) {
            drifted.push(`${entry}: {platformVersion:"${m[1]}",clientAbi:${m[2]}}`);
          }
        }
      }
      if (drifted.length > 0) {
        throw new Error(
          `runtime 服务端 chunk 内嵌的宿主 ABI 与 app-sdk 常量（${expectedAbi}）不一致\n` +
            drifted.join("\n") +
            `\n→ .next/standalone 是 ABI 变更前的陈旧构建：先重跑 pnpm build，再执行 pnpm cli:assemble`
        );
      }
      console.log(`   - runtime ABI 新鲜度：服务端 chunks = 宿主 ABI ${expectedAbi} ✓`);
    }
  }

  console.log(`✅ [assemble-cli] 组装完成！产物位于 packages/ginkgo-cli/`);
}

main().catch((err) => {
  console.error(`❌ [assemble-cli] 组装失败:`, err.message || err);
  process.exit(1);
});
