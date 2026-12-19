import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  provisionDependency,
  resolveRuntimePackageSource,
  type ProvisionMode,
} from "./closureProvision";
import {
  RUNTIME_SUPPLIED_L2,
  isRuntimeSuppliedAllowed,
} from "./contractAllowlist";

const execFileAsync = promisify(execFile);

/**
 * plugins 树的**唯一所有者**：应用包的物理安装、依赖闭包供给与声明。
 *
 * ============================ 设计前提（必读） ============================
 *
 * `plugins/` 这棵树只由本模块（与种子预装器，二者共用本模块）写入，**npm 不再
 * 参与树的构建**。npm 在这里只做一件事：`npm pack`——把 spec 解析成 tarball
 * （registry 标签/范围/私有源鉴权 + integrity），不 reify、不写 package-lock、
 * 不执行包脚本。
 *
 * 为什么必须独占到这一步：
 *   - npm reify 会用**它自己的理想树**重算整棵树并剪枝，而插件树里既有种子
 *     应用（tarball 解包）、又有 runtime 供给的闭包——与 `npm install --save`
 *     的语义互相矛盾（剪枝 vs 零剪枝、手写 dependencies vs 权威 lock），
 *     实测一次 reify 就删掉了 155 个不在理想树里的目录；
 *   - 符号链接条目会被当成 link 节点并执行 `prepare`（且在 `--ignore-scripts`
 *     之外，npm/cli#4186），`path-to-regexp@8` 这类包的 dev 构建脚本会在只读
 *     分发目录里执行并整体失败；
 *   - npm 写出的 lock 会把全局 CLI 的绝对路径（305 条 link）与无 integrity 的
 *     条目混在一起，既不可复现也不可校验。
 *
 * 安装语义收敛为一条路径（与种子预装共用同一套物理原语）：
 *   1. **解析**：`npm install --package-lock-only`（只算版本图，不建树、不跑脚本）；
 *   2. **可达性裁剪**：只供给应用真正可达的闭包；`@ginkgolab/*` 按发布契约已内联，
 *      连同其依赖子树一起跳过（否则整套 UI 依赖会被拉进用户磁盘）；
 *   3. **取物**：`npm pack` 下载 tarball，按 lock 的 SRI 校验；
 *   4. **供给**：runtime 命中 → 链接/落地（零下载）；否则落地真实文件；
 *      optional 依赖缺失即跳过（平台相关二进制）；
 *   5. **声明**：version 记已解析版本或本地 tarball 路径（不写 lock，不做 reify）。
 *
 * 依赖契约（配套 docs/app-integration-guide.md §4.10）：
 *   - 内联进产物的依赖**不必**声明（声明了只多几次无害的解析）；
 *   - 真实 external 必须声明，且**大版本**要与平台运行时一致，否则 runtime 胜出
 *     并在日志里点名（应用需要别的大版本就把该依赖内联进产物）；
 *   - 平台包 `@ginkgolab/*` 一律内联（唯一例外 diagram 的资产目录）。
 */

/** `npm pack --json` 的单条输出 */
export interface NpmPackEntry {
  name: string;
  version: string;
  filename: string;
  integrity?: string;
  shasum?: string;
  id?: string;
}

/** 已取到本地的应用 tarball 及其身份 */
export interface PackedPackage {
  name: string;
  version: string;
  /** tarball 绝对路径 */
  tarball: string;
  integrity?: string;
  shasum?: string;
}

/**
 * 纯函数：解析 `npm pack --json` 的 stdout。
 *
 * npm 的历史版本在输出前后夹带 notice 行（写 stderr，但代理/包装脚本可能合并），
 * 因此从第一个 `[`/`{` 起截取，避免一行噪音让整个安装失败。
 */
export function parsePackOutput(stdout: string): NpmPackEntry[] {
  const text = String(stdout ?? "").trim();
  if (!text) throw new Error("npm pack 无输出（无法解析包元数据）");
  const start = text.search(/[[{]/);
  if (start < 0) throw new Error(`npm pack 输出不可解析: ${text.slice(0, 200)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch (err: unknown) {
    throw new Error(
      `npm pack 输出不是合法 JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  return entries.map((entry, index) => {
    const record = entry as Partial<NpmPackEntry> | null;
    if (!record || typeof record.name !== "string" || typeof record.version !== "string") {
      throw new Error(`npm pack 输出第 ${index + 1} 项缺少 name/version`);
    }
    if (typeof record.filename !== "string" || !record.filename.endsWith(".tgz")) {
      throw new Error(`npm pack 输出第 ${index + 1} 项缺少 tarball 文件名`);
    }
    return {
      name: record.name,
      version: record.version,
      filename: record.filename,
      ...(record.integrity ? { integrity: record.integrity } : {}),
      ...(record.shasum ? { shasum: record.shasum } : {}),
      ...(record.id ? { id: record.id } : {}),
    };
  });
}

/**
 * 纯函数：构造 `npm pack` 参数。
 *
 * `--pack-destination` 让 tarball 落到我们的临时目录（不碰 cwd 以外的任何树）。
 * 不用 `--prefer-offline`：它会优先用本地缓存的 packument——对新发布不久的
 * 版本（缓存尚未更新）会假性 "version doesn't exist"（v0.4.0 回归实测：
 * yargs-parser@22.0.1 / @puppeteer/browsers@3.3.3 双双中招）。离线场景由
 * provisionContractClosure 的 runtime 闭包供给承担，npm 取物只处理真正
 * 需要下载的包——在线解析才是正确语义。
 */
export function buildPackArgs(spec: string, destination: string): string[] {
  return [
    "pack",
    spec,
    "--json",
    "--pack-destination",
    destination,
    "--no-audit",
    "--no-fund",
  ];
}

/** 取包失败的归类（供 UI/日志给出可执行提示，而不是抛出原始 stderr） */
export type FetchFailureKind =
  | "npm_missing"
  | "not_found"
  | "network"
  | "auth"
  | "npm_cache"
  | "unknown";

export interface FetchFailure {
  kind: FetchFailureKind;
  message: string;
}

function classifyFetchError(err: unknown): FetchFailure {
  const e = err as { code?: string; stderr?: string; stdout?: string; message?: string };
  const detail = `${e.stderr ?? ""}\n${e.stdout ?? ""}\n${e.message ?? ""}`;
  if (e.code === "ENOENT") {
    return {
      kind: "npm_missing",
      message: "未找到 npm：安装应用需要用它从 registry 下载包（Node.js 官方发行版自带 npm）",
    };
  }
  if (/\bE404\b|404 Not Found|is not in this registry|No matching version/i.test(detail)) {
    return {
      kind: "not_found",
      message: "包在 registry 上不存在（检查包名/版本，或该包是否已发布）",
    };
  }
  if (/cache folder contains root-owned|_cacache|EEXIST.*_cacache/i.test(detail)) {
    return {
      kind: "npm_cache",
      message:
        "npm 缓存目录不可写（常见于曾经用 sudo 安装过全局包留下的 root 属主文件）：" +
        "请修复该目录权限，或把 npm_config_cache 指向可写目录后重试",
    };
  }
  if (/E401|E403|ENEEDAUTH|authentication|authenticated/i.test(detail)) {
    return {
      kind: "auth",
      message: "registry 鉴权失败：私有源的令牌未配置或已过期",
    };
  }
  if (/EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|timed out/i.test(detail)) {
    return { kind: "network", message: "无法连接 registry（网络不可达或被代理拦截）" };
  }
  const tail = detail.trim().split("\n").slice(-4).join(" ");
  return { kind: "unknown", message: `取包失败: ${tail || String(err)}` };
}

/** 用 npm 只做「取物」：把 spec 解析并下载为本地 tarball（不 reify、不写 lock） */
async function fetchPackageTarball(
  spec: string,
  destination: string
): Promise<PackedPackage> {
  await fs.mkdir(destination, { recursive: true });
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("npm", buildPackArgs(spec, destination), {
      timeout: 180_000,
      maxBuffer: 32 * 1024 * 1024,
      // cwd 必须固定到中性目录（destination）：npm pack <spec> 会加载 cwd
      // 项目的依赖树做版本解析——服务进程若从某项目目录启动（其 lockfile
      // 对 scoped 包钉了本地不存在/不匹配的版本），取物即假性 "version
      // doesn't exist"（v0.4.0 回归实测：@puppeteer/browsers@3.3.3 在平台
      // 仓根 spawn 失败、中性目录成功）
      cwd: destination,
      env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
    }));
  } catch (err: unknown) {
    const failure = classifyFetchError(err);
    throw new Error(failure.message);
  }
  const entry = parsePackOutput(stdout)[0];
  const tarball = path.join(destination, entry.filename);
  if (!fssync.existsSync(tarball)) {
    throw new Error(`npm pack 声称生成 ${entry.filename}，但文件不存在`);
  }
  return {
    name: entry.name,
    version: entry.version,
    tarball,
    ...(entry.integrity ? { integrity: entry.integrity } : {}),
    ...(entry.shasum ? { shasum: entry.shasum } : {}),
  };
}

/** 绝对路径必须落在 base 之内（所有 rm/rename 前的最后一道防线） */
export function assertInside(base: string, target: string, what: string): void {
  const rel = path.relative(base, target);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${what} 越界：${target} 不在 ${base} 之内`);
  }
}

/** npm pack 产物的包名/版本（身份校验：manifest 与 tarball 必须一致） */
export async function readPackageIdentity(
  packageDir: string
): Promise<{ name?: string; version?: string; private?: boolean }> {
  const raw = await fs.readFile(path.join(packageDir, "package.json"), "utf-8");
  return JSON.parse(raw) as { name?: string; version?: string; private?: boolean };
}

/**
 * tarball 成员名的安全校验（**路径穿越防线**，纯函数，导出即可测）。
 *
 * 为什么必须有：解包用的是系统 `tar`，而成员名由**远端包**决定。恶意/破损包放进
 * `../../etc/x`、`/abs/path` 或 `package/../../../x` 就能写到插件树之外——种子
 * tarball 有 sha256 校验，动态安装（registry / 私有镜像 / 代理）没有。
 *
 * 规则：只允许 `package/…` 之下的相对路径，拒绝绝对路径、盘符、`..` 段与空名。
 */
export function assertSafeTarballEntries(entries: readonly string[]): void {
  for (const raw of entries) {
    const entry = raw.replace(/\r$/, "");
    if (!entry || entry === "package" || entry === "package/") continue;
    const normalized = entry.replace(/\\/g, "/");
    const segments = normalized.split("/");
    const unsafe =
      normalized.startsWith("/") ||
      /^[A-Za-z]:/.test(normalized) ||
      segments.includes("..") ||
      segments[0] !== "package";
    if (unsafe) {
      throw new Error(`tarball 成员名越界（拒绝解包）：${raw}`);
    }
  }
}

/**
 * 解包 tarball 到临时目录，返回 `package/` 根。
 *
 * 用系统 tar（与种子预装同一条链路）：npm tarball 是标准 gzip tar，Windows 10+
 * 与所有 POSIX 均自带。**解包前先列成员做路径穿越校验**（见
 * assertSafeTarballEntries），不把远端 tarball 的成员名直接交给 tar。
 */
export async function extractPackageTarball(
  tarball: string,
  destination: string
): Promise<string> {
  const { stdout: listing } = await execFileAsync("tar", ["-tzf", tarball], {
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  assertSafeTarballEntries(listing.split("\n"));

  await fs.mkdir(destination, { recursive: true });
  await execFileAsync("tar", ["-xzf", tarball, "-C", destination], {
    timeout: 120_000,
  });
  const extracted = path.join(destination, "package");
  if (!fssync.existsSync(extracted)) {
    throw new Error("tarball 缺少 package/ 根目录（不是 npm pack 产物？）");
  }
  return extracted;
}

/**
 * 原子换入插件树：同卷 staging → 旧目录挪 `.bak` → rename 到位，失败回滚。
 *
 * 直接 rm→rename 会让崩溃窗口里的应用"凭空消失"；这里保证任一时刻磁盘上要么是
 * 旧版本、要么是新版本。
 */
/**
 * 应用私有目录名（编码后的包名：`@scope/pkg` → `_scope_pkg`）。
 *
 * 目录键取**编码包名**而非 appId：appId 仅在装载 manifest 后才可知（动态安装
 * 必须先落地才能装载），而所有调用面（安装/卸载/解析/路由）都持包名；appId ↔
 * 包的映射由 config/apps.json 维持。一包一棵树 → 所有权清晰。
 */
export function appDirNameForPackage(packageName: string): string {
  return packageName.replace(/[@/]/g, "_");
}

/**
 * 应急回退开关（阶段 3b，随阶段 4 移除）：`GINKGO_PLUGINS_LAYOUT=flat`
 * 让路径助手退回旧扁平布局（`plugins/node_modules`）——升级后若迁移出问题，
 * 设它 + 保留旧树即可先恢复旧行为；默认 v2（per-app 私有树）。
 */
export function isLegacyFlatLayout(): boolean {
  return process.env.GINKGO_PLUGINS_LAYOUT === "flat";
}

/** 应用私有树根：`plugins/apps/<enc>/`（所有权 = 该应用）；flat 模式退回 pluginsDir */
export function appRootDir(pluginsDir: string, packageName: string): string {
  if (isLegacyFlatLayout()) return pluginsDir;
  return path.join(pluginsDir, "apps", appDirNameForPackage(packageName));
}

/** 应用私有 node_modules：`plugins/apps/<enc>/node_modules/`（flat 模式 = plugins/node_modules） */
export function appNodeModulesDir(pluginsDir: string, packageName: string): string {
  return path.join(appRootDir(pluginsDir, packageName), "node_modules");
}

/** 应用包自身目录：`plugins/apps/<enc>/node_modules/<packageName>/` */
export function appPackageDir(pluginsDir: string, packageName: string): string {
  return path.join(appNodeModulesDir(pluginsDir, packageName), packageName);
}

/** 原子换入指定 node_modules 根（同卷 staging → 旧目录挪 `.bak` → rename 到位，失败回滚） */
async function placePackageInto(
  nodeModulesDir: string,
  packageName: string,
  sourceDir: string
): Promise<string> {
  const nodeModules = nodeModulesDir;
  const target = path.join(nodeModules, packageName);
  assertInside(nodeModules, target, `应用包 ${packageName} 的安装目标`);

  await fs.mkdir(path.dirname(target), { recursive: true });
  const safe = packageName.replace(/[/@]/g, "_");
  const staging = path.join(
    path.dirname(target),
    `.install-staging-${safe}-${process.pid}-${Date.now()}`
  );
  await fs.rm(staging, { recursive: true, force: true });
  try {
    await fs.rename(sourceDir, staging).catch(async () => {
      // 跨设备 rename 退化为复制（复制目标是同卷 staging，后续 rename 原子）
      await fs.cp(sourceDir, staging, { recursive: true });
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
  return target;
}

/** 原子换入**应用私有树**的应用本体（`plugins/apps/<enc>/node_modules/<packageName>`） */
export async function installPackageDirectory(
  pluginsDir: string,
  packageName: string,
  sourceDir: string
): Promise<string> {
  return placePackageInto(appNodeModulesDir(pluginsDir, packageName), packageName, sourceDir);
}

/**
 * 解包 + 身份校验 + 原子换入（**依赖下载**的物理部分）。
 *
 * `nodeModulesDir` 是落位的 node_modules 根：registry 下载的应用依赖落在
 * 该应用自己的私有树里（隔离）。应用本体不经过本函数——`installAppPackage`
 * 解包期需要读 `dist/manifestMeta.js` 的 `bundledDeps`（分支 2 判定输入），
 * 故本体走同款「解包一次 → 身份校验 → `placePackageInto`」的内联序列。
 */
async function installPackedPackage(
  nodeModulesDir: string,
  packed: PackedPackage,
  workDir: string
): Promise<string> {
  const extractDir = path.join(workDir, "extract");
  const sourceDir = await extractPackageTarball(packed.tarball, extractDir);
  const identity = await readPackageIdentity(sourceDir);
  if (identity.name !== packed.name) {
    throw new Error(
      `tarball 包名与 pack 输出不一致：pack=${packed.name}，package.json=${identity.name ?? "(缺 name)"}`
    );
  }
  if (identity.version !== packed.version) {
    throw new Error(
      `tarball 版本与 pack 输出不一致：pack=${packed.version}，package.json=${identity.version ?? "(缺 version)"}`
    );
  }
  return placePackageInto(nodeModulesDir, packed.name, sourceDir);
}

/**
 * 契约闭包供给（阶段 2：白名单收敛；供给面判定依据产物审计实测）。
 *
 * 与旧 `provisionDependencyClosure` 的关键区别：**不再对全量传递依赖做 BFS**。
 * 只对「应用直接声明 ∩ 白名单（CONTRACT_ALLOWLIST ∪ HEAVY_DEP_ALLOWLIST）」
 * 的依赖做 runtime 投影供给；未命中白名单的依赖（内联产物 / registry 下载）
 * 一律不经闭包投影（消除 phantom 供给面）。
 *
 * 为什么传递依赖不再需要投影：symlink 供给的包 realpath 落在 runtime 树内，
 * 它的依赖在 runtime 树内向上解析即可（Node 默认 realpath 解析）。
 * **例外（两处，均有实测依据）**：
 * 1. materialize（带 bin，落地为真实目录）的包解析不到 runtime 树——只对这一
 *    子树继续跟随传递依赖；
 * 2. **materialize 子树内的传递依赖必须无条件跟随**（即使自身是 symlink）——
 *    真实目录形态的父包 import 时，Node 会优先命中它自己嵌套 node_modules 里的
 *    副本（runtime 平铺根的 realpath 解析被绕过）。实测：dsh-browser-view 嵌套
 *    @modelcontextprotocol/sdk@1.32.2（平铺根是 1.32.1），1.32.2 的 zod 若不在
 *    应用树里投影，general 应用载入即失败（2026-12-17 安装态实测）。
 *
 * 产物自包含面（manifest.bundledDeps）：已内联的依赖不参与供给判定、也不构成
 * missing（旧产物未声明该字段 → 空集合，走向后兼容的 runtime/registry 供给）。
 */
export async function provisionContractClosure(
  pluginsDir: string,
  packageName: string,
  runtimeNm: string
): Promise<{ declared: Record<string, string>; missing: string[] }> {
  const declared: Record<string, string> = {};
  const missing: string[] = [];
  const visited = new Set<string>();
  /** 队列元素带 follow：白名单入口（直接声明）仅真实目录形态才跟随传递依赖；
   *  materialize 子树的成员（follow=true）无条件跟随——见函数头注释例外 2 */
  const queue: Array<{ name: string; optional: boolean; follow: boolean }> = [];

  const readDeps = async (nmName: string, realDir: string): Promise<string[]> => {
    try {
      const pkg = JSON.parse(
        await fs.readFile(path.join(realDir, "package.json"), "utf-8")
      ) as {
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

  const appNm = appNodeModulesDir(pluginsDir, packageName);
  try {
    const appPkg = JSON.parse(
      await fs.readFile(
        path.join(appPackageDir(pluginsDir, packageName), "package.json"),
        "utf-8"
      )
    ) as { dependencies?: Record<string, string> };
    // 产物自包含面（分支 2 零安装）：读 manifestMeta 的 bundledDeps 声明——
    // 已内联的依赖不供、不报 missing（旧产物无该声明 → 空集合，向后兼容）
    let bundledSet: ReadonlySet<string> = new Set();
    try {
      const manifestSrc = await fs.readFile(
        path.join(appPackageDir(pluginsDir, packageName), "dist", "manifestMeta.js"),
        "utf-8"
      );
      bundledSet = new Set(parseManifestBundledDeps(manifestSrc));
    } catch {
      // 无 manifestMeta / 不可读 → 按未声明处理
    }
    // 入口闸：只收应用直接声明且命中白名单、且未内联的依赖
    for (const name of Object.keys(appPkg.dependencies ?? {})) {
      if (bundledSet.has(name)) continue;
      if (isRuntimeSuppliedAllowed(name)) queue.push({ name, optional: false, follow: false });
    }
  } catch {
    // 包 manifest 不可读：跳过依赖供给（调用方会因载入失败暴露问题）
  }

  while (queue.length > 0) {
    const item = queue.shift()!;
    const name = item.name;
    if (visited.has(name)) continue;
    visited.add(name);
    if (name.startsWith("node:")) continue;

    const linkPath = path.join(appNm, name);
    const existing = await fs.lstat(linkPath).catch(() => null);
    const source = resolveRuntimePackageSource(name, runtimeNm);

    // 跟随判定：真实目录形态（materialized/kept）必须跟；symlink 仅在
    // materialize 子树内（follow=true）继续跟（例外 2）
    const followDeps = (mode: ProvisionMode) => mode !== "linked" || item.follow;
    const pushDeps = (deps: string[]) => {
      for (const dep of deps) {
        const optional = dep.startsWith("?");
        const depName = optional ? dep.slice(1) : dep;
        if (!visited.has(depName)) queue.push({ name: depName, optional, follow: true });
      }
    };

    if (existing) {
      // 已在位（此前种子/用户安装）：只补声明，不覆盖物理形态；历史符号链接
      // 仍按供给规则就地升级（npm 会执行 link 节点的 prepare / chmod bin 目标）
      if (source) {
        const mode = await provisionDependency(source, linkPath);
        const deps = await readDeps(name, source);
        if (followDeps(mode)) pushDeps(deps);
      }
      continue;
    }

    if (!source) {
      if (item.optional) continue; // 可选依赖（平台二进制等）缺失属正常
      // 硬依赖缺失 = 本次安装不完整，绝不能静默放行
      missing.push(name);
      continue;
    }
    await fs.mkdir(path.dirname(linkPath), { recursive: true });
    const mode = await provisionDependency(source, linkPath);
    const deps = await readDeps(name, source);
    if (followDeps(mode)) pushDeps(deps);
  }
  return { declared, missing };
}

/**
 * 纯函数：`plugins/package.json` 里该给这个包记什么规格。
 *
 * - 本地 tarball（`file:` / 绝对 .tgz 路径）→ 原样记录：registry 上没有它，
 *   记版本号会让 D1 自愈回源 registry 并直接 E404；
 * - 其余（registry 规格 / tarball 解出的包）→ 记**已解析的精确版本**，
 *   这样"按声明重装"是可复现的（requested 与 resolved 不再混为一谈）。
 */
export function recordedSpecFor(spec: string, resolvedVersion: string): string {
  const isLocalTarball =
    spec.startsWith("file:") || /(\.tgz|\.tar\.gz)$/i.test(spec);
  return isLocalTarball ? spec : resolvedVersion;
}

/**
 * 把依赖映射合并进 per-app package.json（`plugins/apps/<enc>/package.json`；
 * **唯一写者**是宿主，npm 不再 --save）。
 *
 * 替代旧 `plugins/package.json` 全局依赖并集（所有权缺失的载体，阶段 3a 废除）。
 */
export async function declareAppDependencies(
  pluginsDir: string,
  packageName: string,
  additions: Record<string, string>
): Promise<void> {
  const root = appRootDir(pluginsDir, packageName);
  await fs.mkdir(root, { recursive: true });
  const pkgFile = path.join(root, "package.json");
  let pkg: Record<string, unknown> = {};
  try {
    pkg = JSON.parse(await fs.readFile(pkgFile, "utf-8")) as Record<string, unknown>;
  } catch {
    // flat 回退通道沿用历史全局并集文件名；v2 私有树按应用命名
    pkg = {
      name: isLegacyFlatLayout() ? "ginkgo-plugins" : `ginkgo-app-${appDirNameForPackage(packageName)}`,
      private: true,
    };
  }
  const dependencies = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...additions,
  };
  pkg.dependencies = Object.fromEntries(
    Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))
  );
  await fs.writeFile(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf-8");
}

/**
 * 从插件树摘掉一个应用：删它的**私有树**（`plugins/apps/<enc>/` 整目录）。
 *
 * per-app 树后所有权天然清晰：不需要旧扁平层的「全局并集声明摘除」与「按磁盘
 * 事实自愈解析索引」两个代偿机制（它们已随阶段 3a 删除）。
 */
export async function removeAppPackage(
  pluginsDir: string,
  packageName: string
): Promise<boolean> {
  if (isLegacyFlatLayout()) {
    // flat 回退：删旧扁平位置的单包目录
    const target = appPackageDir(pluginsDir, packageName);
    assertInside(path.join(pluginsDir, "node_modules"), target, `应用包 ${packageName} 的卸载目标`);
    const existed = fssync.existsSync(target);
    if (existed) await fs.rm(target, { recursive: true, force: true });
    return existed;
  }
  const appsBase = path.join(pluginsDir, "apps");
  const root = appRootDir(pluginsDir, packageName);
  assertInside(appsBase, root, `应用包 ${packageName} 的卸载目标`);
  const existed = fssync.existsSync(root);
  if (existed) await fs.rm(root, { recursive: true, force: true });
  return existed;
}

// ====================== 更新事务（rename 备份，保真零拷贝） ======================

const UPDATE_BACKUP_PREFIX = ".update-backup-";
const INSTALL_STAGING_PREFIX = ".install-staging-";

/**
 * per-app 树更新事务：**rename 备份**旧树 → 调用方放置新树 → commit 删备份 /
 * rollback 还原旧树。
 *
 * 为什么用 rename 而不是 fs.cp：per-app 树内含 runtime 供给的**符号链接**，
 * cp 默认解引用会把链接内容实体化——恢复后树的物理形态变了（版本钉死语义
 * 跟着变）。同卷 rename 原子、零拷贝、字节级保真（链接保持链接）。
 *
 * 失败语义：begin 后调用方必须**显式** commit 或 rollback（二者都幂等）；
 * 进程崩溃留下的孤儿备份由启动期 `sweepOrphanPluginArtifacts` 清扫。
 */
export interface AppTreeTransaction {
  packageName: string;
  /** 旧树备份目录（existed=false 时为空串——原树本就不存在，无可备份） */
  backupDir: string;
  /** 新树落点（与原 appRoot 相同） */
  appRoot: string;
  /** 新树已在位且验证通过 → 删除备份 */
  commit(): Promise<void>;
  /** 丢弃新树（如已生成）→ rename 备份回原位（字节级还原） */
  rollback(): Promise<void>;
}

export async function beginAppTreeTransaction(
  pluginsDir: string,
  packageName: string
): Promise<AppTreeTransaction> {
  const appRoot = appRootDir(pluginsDir, packageName);
  const appsBase = path.join(pluginsDir, "apps");
  const backupDir = path.join(
    appsBase,
    `${UPDATE_BACKUP_PREFIX}${appDirNameForPackage(packageName)}-${Date.now()}`
  );
  assertInside(appsBase, backupDir, `应用包 ${packageName} 的更新备份目录`);

  const existed = fssync.existsSync(appRoot);
  if (existed) {
    await fs.rename(appRoot, backupDir);
  }

  return {
    packageName,
    backupDir: existed ? backupDir : "",
    appRoot,
    async commit() {
      if (existed) {
        await fs.rm(backupDir, { recursive: true, force: true });
      }
    },
    async rollback() {
      // 新树（如已放置）先删——它可能只是半成品，绝不能盖回原位
      await fs.rm(appRoot, { recursive: true, force: true }).catch(() => {});
      if (existed) {
        await fs.rename(backupDir, appRoot);
      }
    },
  };
}

/**
 * 启动期孤儿清扫：进程在更新/安装事务中途崩溃时留下的临时目录。
 *
 * 清扫对象（**只碰已知前缀**，绝不递归误删应用树）：
 * - `plugins/apps/.update-backup-*`——更新事务备份（begin 后未 commit/rollback）；
 * - 各应用私有 node_modules 下的 `.install-staging-*`——placePackageInto 的
 *   staging 目录（rename 中途崩溃残留）；
 * - flat 回退布局下 `plugins/node_modules/.install-staging-*` 同语义。
 *
 * 有 config 条目但应用树整体缺失的情形不归这里管——那是 D1 自愈的职责。
 * 返回已清扫路径（供调用方留痕）。
 */
export async function sweepOrphanPluginArtifacts(
  pluginsDir: string
): Promise<string[]> {
  const swept: string[] = [];
  const rmIfOrphan = async (dir: string) => {
    const st = await fs.stat(dir).catch(() => null);
    if (!st?.isDirectory()) return;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    swept.push(dir);
  };

  // 1. 更新事务备份（apps 根下）
  const appsBase = path.join(pluginsDir, "apps");
  const appsEntries = await fs.readdir(appsBase, { withFileTypes: true }).catch(() => []);
  for (const entry of appsEntries) {
    if (entry.isDirectory() && entry.name.startsWith(UPDATE_BACKUP_PREFIX)) {
      await rmIfOrphan(path.join(appsBase, entry.name));
    }
  }

  // 2. placePackageInto staging（v2 各应用私有 node_modules + flat 全局 node_modules）
  //    apps/ 下条目名已是编码后的目录名（appDirNameForPackage 的像），直接拼路径
  const stagingRoots: string[] = [];
  if (isLegacyFlatLayout()) {
    stagingRoots.push(path.join(pluginsDir, "node_modules"));
  } else {
    const appsDirs = await fs.readdir(appsBase, { withFileTypes: true }).catch(() => []);
    for (const entry of appsDirs) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        stagingRoots.push(path.join(appsBase, entry.name, "node_modules"));
      }
    }
  }
  for (const root of stagingRoots) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(INSTALL_STAGING_PREFIX)) {
        await rmIfOrphan(path.join(root, entry.name));
      }
    }
  }
  return swept;
}

/**
 * 清理 npm 时代遗留物：`package-lock.json` / `node_modules/.package-lock.json`。
 *
 * 它们现在只是**误导**：lock 里记着 305 条指向全局 CLI 绝对路径的 link 与 346 条
 * 无 integrity 的条目，任何手动 `npm install` 都会据此把树改写成另一套语义。
 */
export async function dropLegacyNpmArtifacts(pluginsDir: string): Promise<void> {
  await fs.rm(path.join(pluginsDir, "package-lock.json"), { force: true }).catch(() => {});
  await fs
    .rm(path.join(pluginsDir, "node_modules", ".package-lock.json"), { force: true })
    .catch(() => {});
}

/** 主版本号（白名单 semver 判定与漂移告警共用；无法解析时回退整串比较） */
function majorOf(version: string): string {
  return version.replace(/^[^0-9]*/, "").split(".")[0];
}

/**
 * 从 `dist/manifestMeta.js` 产物源码提取 manifest 声明的 `bundledDeps`
 * （未声明/不可读 → []）。
 *
 * 与 `@ginkgolab/app-build/bundledDeps` 的 `parseBundledDepsFromDist` 同形——构建期
 * 断言（步骤 1）保证声明与产物实际内联面一致，安装器按契约消费（§3.2 分支 2
 * 零安装），不反向解析 bundle 内容。宿主不 import app-build（构建期工具不入
 * 运行时依赖），此处持同形解析并注释锁定两份一致性。
 */
function parseManifestBundledDeps(source: string): string[] {
  const m = source.match(/\bbundledDeps\s*:\s*\[([^\]]*)\]/);
  if (!m) return [];
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
}

/**
 * 从 dist/manifestMeta.js 产物源码**静态提取** manifest 关键字段
 * （id/name/version/package/permissions/engines.platform/clientAbi）。
 *
 * 为什么静态解析而不求值：stage 期的 manifest 是**权限握手前置**的判定
 * 输入——此刻用户尚未确认任何权限，求值第三方产物等于握手前执行其代码
 * （安全红线）。构建期断言（app-build）保证 manifestMeta 为纯数据字面量，
 * 顶层字段正则可稳定提取；提取口径与 parseManifestBundledDeps 同族。
 * 提不出 id → 返回 null（调用方拒绝，不静默降级）。
 */
export function parseManifestMetaStatic(source: string): StagedManifestData | null {
  const pickString = (field: string): string | undefined => {
    const m = new RegExp(
      `\\b${field}\\s*:\\s*["']([^"']+)["']`
    ).exec(source);
    return m?.[1];
  };
  const id = pickString("id");
  if (!id) return null;
  const permissionsMatch = /\bpermissions\s*:\s*\[([^\]]*)\]/.exec(source);
  const enginesMatch = /\bengines\s*:\s*\{[^}]*platform\s*:\s*["']([^"']+)["']/s.exec(source);
  const abiMatch = /\bclientAbi\s*:\s*(\d+)/.exec(source);
  return {
    id,
    ...(pickString("name") ? { name: pickString("name") } : {}),
    ...(pickString("version") ? { version: pickString("version") } : {}),
    ...(pickString("package") ? { package: pickString("package") } : {}),
    ...(permissionsMatch
      ? {
          permissions: [...permissionsMatch[1].matchAll(/["']([^"']+)["']/g)].map(
            (x) => x[1]
          ),
        }
      : {}),
    ...(enginesMatch ? { engines: { platform: enginesMatch[1] } } : {}),
    ...(abiMatch ? { clientAbi: Number(abiMatch[1]) } : {}),
  };
}

/** 读一个包目录的 version（manifest 不可读 → undefined） */
async function readRuntimeVersion(dir: string): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(path.join(dir, "package.json"), "utf-8");
    return (JSON.parse(raw) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/** 平台运行时依赖根（应用闭包的唯一来源）：显式覆盖 > cwd/node_modules */
export function resolveRuntimeNodeModules(cwd: string = process.cwd()): string {
  const explicit = process.env.GINKGO_RUNTIME_NODE_MODULES?.trim();
  if (explicit) return path.resolve(cwd, explicit);
  return path.resolve(cwd, "node_modules");
}

export type InstallAppFailureCode =
  | "fetch_failed"
  | "resolve_failed"
  | "package_invalid"
  | "dependency_fetch_failed";

/** 解析出的单个依赖（来自 npm 的 lock，而不是我们自己猜） */
/**
 * RUNTIME_SUPPLIED_L2 已迁入 `contractAllowlist.ts`（与 CONTRACT_ALLOWLIST 同一
 * 事实来源）；此处 re-export 保持既有引用面稳定。
 */
export { RUNTIME_SUPPLIED_L2 };

export interface ResolvedDependency {
  name: string;
  version: string;
  integrity?: string;
  /** lock 里标了 optional（平台相关二进制等）：运行时没有就跳过，不算失败 */
  optional?: boolean;
  /** 覆盖取物 spec（本地 tarball / 测试注入）；缺省用 `name@version` */
  spec?: string;
}

/**
 * 解析索引条目：**我们实际装下的字节**（版本 + integrity + 供给来源）。
 *
 * 记录它的目的不是"锁文件"（平台刻意不生成 npm lock），而是回答两个问题：
 *   1. 诊断："这个应用到底装的是哪个版本？"（npm 的 lock 在 install 后就被丢弃）；
 *   2. 复现：再装同版本应用时，解析结果与上次是否一致（漂移可见/可阻断）。
 *
 * **范围**：只覆盖 `installAppPackage`（动态安装）。种子预装
 * （`provisionContractClosure`）不写索引——种子闭包由 CLI 组装期钉死版本
 * （runtime 平铺根对齐断言），不存在"按 semver 重解"的漂移面。
 */
export interface ResolvedIndexEntry {
  version: string;
  integrity?: string;
  /** runtime 供给（零下载）或 registry 取物 */
  source: "runtime" | "registry";
}

export type ResolvedIndex = Record<string, ResolvedIndexEntry>;

/**
 * 解析索引落点：`<indexRoot>/.resolved.json`（宿主独占，不参与 npm 解析）。
 *
 * 阶段 3a 起 indexRoot 是**应用私有树根**（`plugins/apps/<enc>/`）——每个应用
 * 一份索引（原先的 `<plugins>/.resolved.json` 全局索引随全局并集一起废除）。
 */
export function resolvedIndexPath(indexRootDir: string): string {
  return path.join(indexRootDir, ".resolved.json");
}

export async function readResolvedIndex(
  indexRootDir: string
): Promise<ResolvedIndex> {
  try {
    const raw = await fs.readFile(resolvedIndexPath(indexRootDir), "utf-8");
    const parsed = JSON.parse(raw) as ResolvedIndex;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** 原子写解析索引（tmp + rename；与 plugins/package.json 一样由宿主独占写入） */
export async function writeResolvedIndex(
  indexRootDir: string,
  index: ResolvedIndex
): Promise<void> {
  const target = resolvedIndexPath(indexRootDir);
  await fs.mkdir(indexRootDir, { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(index, null, 2) + "\n", "utf-8");
  await fs.rename(tmp, target);
}

/** 依赖解析器（默认真实实现；测试可注入，避免联网） */
export type DependencyResolver = (
  spec: string,
  workDir: string,
  appName?: string
) => Promise<ResolvedDependency[]>;

export interface InstalledAppPackage {
  packageName: string;
  version: string;
  targetDir: string;
  declared: Record<string, string>;
  /** runtime 供给（零下载）的包名 */
  fromRuntime: string[];
  /** 由 registry 取物落地的包名 */
  downloaded: string[];
  /** 产物已自包含（manifest.bundledDeps 命中）→ 零安装的包名 */
  bundled: string[];
  /** 运行时缺失且声明为 optional 的包（跳过，属预期） */
  skippedOptional: string[];
  /** lock 版本与 runtime 版本不一致的包（runtime 胜出，但必须留痕） */
  versionDrift: Array<{ name: string; wanted: string; provided: string }>;
  /** 与上次安装记录的版本漂移（同一应用两次安装结果不一致时可见） */
  treeDrift?: Array<{ name: string; recorded: string; resolved: string }>;
  integrity?: string;
}

export type InstallAppPackageOutcome =
  | { ok: true; installed: InstalledAppPackage }
  | {
      ok: false;
      code: InstallAppFailureCode;
      message: string;
      missing?: string[];
    };

/** 安装期"必须联网/取物失败"的人读提示 */
function describeDependencyFailure(
  packageName: string,
  failing: string,
  reason: string
): string {
  return (
    `应用包 [${packageName}] 的依赖 ${failing} 安装失败：${reason}。` +
    "该依赖既不在平台运行时闭包中，也无法从 registry 取到——请检查包是否已发布/网络是否可用。"
  );
}

/** 单个依赖的下载落地：取物（可校验 integrity）→ 解包 → 原子换入 */
async function installDependencyFromRegistry(
  nodeModulesDir: string,
  dep: ResolvedDependency,
  workDir: string
): Promise<void> {
  const safe = dep.name.replace(/[/@]/g, "_");
  const spec = dep.spec ?? `${dep.name}@${dep.version}`;
  const slug = `${safe}-${dep.version}`.replace(/[^\w.-]+/g, "_");
  const downloaded = await fetchPackageTarball(spec, path.join(workDir, `pack-${slug}`));
  if (downloaded.name !== dep.name) {
    throw new Error(
      `取到的包名与解析结果不一致：期望 ${dep.name}，实际 ${downloaded.name}`
    );
  }
  if (dep.integrity) await verifyTarballIntegrity(downloaded.tarball, dep.integrity);
  await installPackedPackage(nodeModulesDir, downloaded, path.join(workDir, `extract-${slug}`));
}

/**
 * 校验 tarball 的 SRI（`sha512-<base64>`）。
 *
 * 旧实现（npm reify）留下 346 条无 integrity 的条目——树无法被校验；现在每个
 * 下载来的包都对 lock 里的 SRI 验货，坏包在安装期就失败而不是运行期。
 */
async function verifyTarballIntegrity(
  tarball: string,
  integrity: string
): Promise<void> {
  const [algorithm, expected] = integrity.split("-", 2);
  const normalized = (algorithm || "sha512").toLowerCase();
  if (!expected || !["sha512", "sha384", "sha256", "sha1"].includes(normalized)) {
    throw new Error(`无法识别的 integrity 形式: ${integrity.slice(0, 32)}`);
  }
  const actual = createHash(normalized).update(await fs.readFile(tarball)).digest("base64");
  if (actual !== expected) {
    throw new Error(
      `tarball 完整性校验失败（${path.basename(tarball)}）：期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`
    );
  }
}

interface NpmLockPackage {
  version?: string;
  integrity?: string;
  optional?: boolean;
  link?: boolean;
  resolved?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/**
 * 用 npm 做**解析**（只算版本图，不建树）：`npm install --package-lock-only`。
 * 不用 `--prefer-offline`（取物步 c9e800f 同族坑的解析步双胞胎，0.4.2 实测）：
 * 新发布版本的陈旧缓存 packument 会让解析报假性 "not found"。
 *
 * 这是把 npm 放回它真正的能力域：解析版本与 peer 关系。它只写 scratch 目录里的
 * lock，不 reify、不执行包脚本、不碰插件树。`--legacy-peer-deps` 让解析结果确定
 * （平台闭包本来就是"单版本扁平时空"，不让 peer 冲突把安装卡死）。
 */
export async function resolveDependencyTree(
  spec: string,
  workDir: string,
  appName?: string
): Promise<ResolvedDependency[]> {
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(
    path.join(workDir, "package.json"),
    JSON.stringify({ name: "ginkgo-app-resolve", private: true }, null, 2)
  );
  try {
    await execFileAsync(
      "npm",
      [
        "install",
        spec,
        "--package-lock-only",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--legacy-peer-deps",
      ],
      {
        cwd: workDir,
        timeout: 180_000,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
      }
    );
  } catch (err: unknown) {
    const failure = classifyFetchError(err);
    throw new Error(`依赖解析失败：${failure.message}`);
  }

  const lock = JSON.parse(
    await fs.readFile(path.join(workDir, "package-lock.json"), "utf-8")
  ) as { packages?: Record<string, NpmLockPackage> };
  const entries = lock.packages ?? {};
  const appEntry = entries[`node_modules/${appName}`] ?? entries[`node_modules/${spec}`];
  if (!appEntry) {
    throw new Error(`解析结果里没有目标包（${appName}）：npm 未把它写进 package-lock`);
  }
  return selectReachablePackages(entries, `node_modules/${appName}`);
}

/**
 * 纯函数：从 lock 的 `packages` 里挑出**应用真正可达**的依赖闭包。
 *
 * 不是"lock 里有什么就装什么"：`@ginkgolab/*` 按发布契约（Tier 2 noExternal）
 * 已内联进产物，连同它们的依赖子树一起跳过——否则会把整套 UI 依赖
 * （radix/pptxgenjs…）拉进用户磁盘。唯一例外是 `@ginkgolab/diagram`：它的资产
 * 目录不可内联，需要从 runtime 镜像供给。
 *
 * 扁平树语义：同名包只放一份，优先取 lock 的顶层版本（npm 的多数派选择）；
 * 只有嵌套条目时才用嵌套版本。
 */
export function selectReachablePackages(
  entries: Record<string, NpmLockPackage>,
  appPath: string
): ResolvedDependency[] {
  const byPath = new Map(Object.entries(entries));
  const topByName = new Map<string, NpmLockPackage>();
  for (const [key, entry] of byPath) {
    const match = /^node_modules\/([^/]+(?:\/[^/]+)?)$/.exec(key);
    if (match && !match[1].includes("node_modules/")) topByName.set(match[1], entry);
  }

  const resolved = new Map<string, ResolvedDependency>();
  const visited = new Set<string>();
  const queue: Array<{ path: string; deps: Record<string, string> }> = [];
  const pushDeps = (entry: NpmLockPackage | undefined, at: string) => {
    if (!entry) return;
    queue.push({
      path: at,
      deps: { ...(entry.dependencies ?? {}), ...(entry.optionalDependencies ?? {}) },
    });
  };
  pushDeps(byPath.get(appPath), appPath);

  while (queue.length > 0) {
    const { path: requirerPath, deps } = queue.shift()!;
    for (const name of Object.keys(deps)) {
      if (visited.has(name)) continue;
      visited.add(name);
      const nestedKey = `${requirerPath}/node_modules/${name}`;
      const entry = byPath.get(nestedKey) ?? topByName.get(name);
      if (!entry?.version) continue;
      if (
        name.startsWith("@ginkgolab/") &&
        name !== "@ginkgolab/diagram" &&
        !RUNTIME_SUPPLIED_L2.has(name)
      ) {
        continue;
      }
      const flat = topByName.get(name) ?? entry;
      resolved.set(name, {
        name,
        version: flat.version ?? entry.version,
        ...(flat.integrity ? { integrity: flat.integrity } : {}),
        ...(flat.optional ? { optional: true } : {}),
      });
      pushDeps(entry, nestedKey);
    }
  }
  return [...resolved.values()];
}

/**
 * 安装一个应用包（**唯一安装路径**；种子预装器共用同一套物理原语）。
 *
 * 依赖供给顺序（§3.2 决策树，谁能赢的判定）：
 *   1. **产物自包含**（manifest.bundledDeps 命中）→ 零安装：产物即供给，
 *      不下载不 symlink（分支 2，契约先行——构建期断言保证声明与内联面一致）；
 *   2. **runtime 契约供给**：仅白名单（CONTRACT ∪ HEAVY）且 runtime 版本与解析
 *      结果**主版本一致**的依赖经 symlink/实体化供给（分支 1/3；主版本不一致
 *      落 registry，per-app 版本独立——设计 §3.2 与风险登记册的 semver 前置判定）；
 *   3. 其余按 npm 解析结果取物，**逐个校验 lock 里的 integrity**（分支 4）；
 *   4. optional 依赖（平台相关二进制）运行时没有就跳过——它们本就允许缺失。
 *
 * 这样既有 npm 的解析正确性，又保持"插件树只有一个所有者"与"闭包不是通用
 * 依赖通道"（非白名单包绝不经 runtime symlink 供给，消除 phantom 面）。
 */
// ====================== 两阶段安装原语（stage / commit） ======================

/**
 * stage：取物 → 解析 → 解包 → 身份校验 → 纯数据 manifest 读取 → 漂移盘点。
 *
 * **零插件树写入**——一切产物只落临时工作目录（workDir），握手（兼容性/
 * 权限/全权确认）可在 commit 之前完成：409 时 dispose 掉 staging 即可，
 * 盘上零变化（修复旧单段流水线「先落地后握手」在更新场景的权限绕过洞，
 * 见 docs/app-update-plan.md §2 问题 1）。
 *
 * manifest 读取走 `dist/manifestMeta.js` **纯数据通道**（种子预装器同款：
 * 零依赖零副作用，握手前不执行服务端闭包）；旧构建缺 manifestMeta 时返回
 * null，调用方回退 legacy 后置握手路径。
 */
export interface StagedManifestData {
  id: string;
  name?: string;
  version?: string;
  package?: string;
  permissions?: string[];
  engines?: { platform?: string };
  clientAbi?: number;
}

export interface StagedAppPackage {
  /** 插件树根（commit 期 declareAppDependencies 需要） */
  pluginsDir: string;
  /** 原始请求 spec（recordedSpecFor 记账用） */
  spec: string;
  runtimeNm: string;
  /** 临时工作目录（pack/resolve/extract 全在此；dispose 时删除） */
  workDir: string;
  /** 解包后的 package/ 目录（应用本体，未入插件树） */
  stagingDir: string;
  packed: PackedPackage;
  tree: ResolvedDependency[];
  bundledSet: ReadonlySet<string>;
  /** 纯数据 manifest；缺 manifestMeta（旧构建）→ null → legacy 路径 */
  manifest: StagedManifestData | null;
  appRoot: string;
  appNm: string;
  previousIndex: ResolvedIndex;
  /** 与上次解析索引的漂移盘点（commit 期按 GINKGO_APP_INSTALL_FROZEN 拒绝） */
  drift: Array<{ name: string; recorded: string; resolved: string }>;
}

export type StageAppPackageOutcome =
  | { ok: true; staged: StagedAppPackage }
  | {
      ok: false;
      code: InstallAppFailureCode;
      message: string;
      missing?: string[];
    };

export async function stageAppPackage(args: {
  pluginsDir: string;
  spec: string;
  runtimeNm: string;
  expectedPackageName?: string | null;
  resolveTree?: DependencyResolver;
}): Promise<StageAppPackageOutcome> {
  const { pluginsDir, spec, runtimeNm } = args;
  const resolveTree = args.resolveTree ?? resolveDependencyTree;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-app-install-"));

  let packed: PackedPackage;
  try {
    packed = await fetchPackageTarball(spec, path.join(workDir, "pack"));
  } catch (err: unknown) {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      code: "fetch_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (args.expectedPackageName && packed.name !== args.expectedPackageName) {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      code: "package_invalid",
      message: `包名与配置不一致：配置=${args.expectedPackageName}，tarball=${packed.name}`,
    };
  }

  // per-app 私有树（阶段 3a）：本应用的一切（本体 / 依赖 / 声明 / 解析索引）
  // 都落在 `plugins/apps/<enc>/` 下，所有权清晰、跨应用零干扰。
  const appRoot = appRootDir(pluginsDir, packed.name);
  const appNm = appNodeModulesDir(pluginsDir, packed.name);

  let tree: ResolvedDependency[];
  try {
    tree = await resolveTree(spec, path.join(workDir, "resolve"), packed.name);
  } catch (err: unknown) {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      code: "resolve_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  // 解包一次（installPackedPackage 的同款链路拆开用）：身份校验 + 读取
  // manifest.bundledDeps（§3.2 分支 2 零安装的判定输入）都发生在这里，
  // 随后 commit 的 placePackageInto 直接消费本次解包，不重复提取。
  const extractDir = path.join(workDir, "extract-app");
  let sourceDir: string;
  let bundledSet: ReadonlySet<string>;
  try {
    sourceDir = await extractPackageTarball(packed.tarball, extractDir);
    const identity = await readPackageIdentity(sourceDir);
    if (identity.name !== packed.name) {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      return {
        ok: false,
        code: "package_invalid",
        message: `tarball 包名与 pack 输出不一致：pack=${packed.name}，package.json=${identity.name ?? "(缺 name)"}`,
      };
    }
    if (identity.version !== packed.version) {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      return {
        ok: false,
        code: "package_invalid",
        message: `tarball 版本与 pack 输出不一致：pack=${packed.version}，package.json=${identity.version ?? "(缺 version)"}`,
      };
    }
    const manifestSrc = await fs
      .readFile(path.join(sourceDir, "dist", "manifestMeta.js"), "utf-8")
      .catch(() => null);
    bundledSet = new Set(manifestSrc ? parseManifestBundledDeps(manifestSrc) : []);
  } catch (err: unknown) {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      code: "package_invalid",
      message: `应用包安装失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // 纯数据 manifest（握手前置的判定输入）：**静态文本解析**，绝不求值——
  // manifestMeta.js 是第三方产物，「零副作用」只是构建管线约定而非运行期
  // 强制，require/import 求值即握手前执行攻击者可控代码（安全模型红线，
  // docs/app-update-plan.md §3 原则 3）。解析口径与 parseManifestBundledDeps
  // 同族（构建期断言保证 manifest 为纯数据字面量，正则可稳定提取）。
  //   - 文件缺失 → null → legacy 通道（真正旧构建，显式接受的残余风险）；
  //   - 文件在但提不出 id（损坏/混淆/故意 throw）→ 直接拒绝——绝不静默
  //     降级 legacy（那会变成「绕过前置握手」的逃逸通道）。
  let manifest: StagedManifestData | null = null;
  const manifestSrc = await fs
    .readFile(path.join(sourceDir, "dist", "manifestMeta.js"), "utf-8")
    .catch(() => null);
  if (manifestSrc !== null) {
    manifest = parseManifestMetaStatic(manifestSrc);
    if (!manifest?.id) {
      return {
        ok: false,
        code: "package_invalid",
        message:
          "dist/manifestMeta.js 存在但提不出合法 manifest（损坏、混淆或不合规产物）——" +
          "前置握手无法在不执行包代码的前提下完成，已拒绝安装。请用 @ginkgolab/app-build 当前版本重新打包。",
      };
    }
  }

  // 冻结校验必须在"落地任何东西"之前：一旦装了一半再报错，树就处于半新半旧状态。
  const previousIndex = await readResolvedIndex(appRoot);
  const drift: Array<{ name: string; recorded: string; resolved: string }> = [];
  for (const dep of tree) {
    if (dep.name === packed.name || bundledSet.has(dep.name)) continue;
    const recorded = previousIndex[dep.name];
    if (!recorded) continue;
    // 比较必须用**本次真正会落地的版本**：命中白名单且主版本一致的依赖由
    // runtime 供给（平台版本胜出），其余按解析版本落 registry——判定口径必须
    // 与 commit 期供给循环完全一致，否则每个 runtime 供给的依赖都会误报漂移。
    const runtimeSource = resolveRuntimePackageSource(dep.name, runtimeNm);
    const runtimeVersion = runtimeSource ? await readRuntimeVersion(runtimeSource) : undefined;
    const effective =
      runtimeSource &&
      isRuntimeSuppliedAllowed(dep.name) &&
      runtimeVersion !== undefined &&
      majorOf(runtimeVersion) === majorOf(dep.version)
        ? runtimeVersion
        : dep.version;
    if (recorded.version !== effective) {
      drift.push({ name: dep.name, recorded: recorded.version, resolved: effective });
    }
  }

  return {
    ok: true,
    staged: {
      pluginsDir,
      spec,
      runtimeNm,
      workDir,
      stagingDir: sourceDir,
      packed,
      tree,
      bundledSet,
      manifest,
      appRoot,
      appNm,
      previousIndex,
      drift,
    },
  };
}

/** 释放 staging（409 / 失败路径调用；commit 成功路径同样必须调用） */
export function disposeStagedAppPackage(staged: StagedAppPackage): Promise<void> {
  return fs.rm(staged.workDir, { recursive: true, force: true }).catch(() => {});
}

/**
 * commit：staged 落地插件树——冻结拒绝 → 原子换入 → 闭包供给 → 声明 → 索引。
 *
 * 前置条件：调用方已完成全部握手（兼容性/权限/全权确认）；本函数不再校验
 * manifest 语义，只做物理落地。workDir 的释放归调用方（组合层统一 dispose）。
 */
export async function commitStagedPackage(
  staged: StagedAppPackage
): Promise<InstallAppPackageOutcome> {
  const { pluginsDir, spec, runtimeNm, packed, tree, bundledSet, appNm, appRoot, previousIndex, drift, stagingDir, workDir } = staged;

  if (drift.length > 0 && process.env.GINKGO_APP_INSTALL_FROZEN === "1") {
    return {
      ok: false,
      code: "resolve_failed",
      message:
        `冻结安装拒绝执行：${drift.length} 个依赖与上次记录的版本不一致（` +
        drift
          .slice(0, 5)
          .map((d) => `${d.name} ${d.recorded}→${d.resolved}`)
          .join("，") +
        `）。确认可以变更后清除 ${resolvedIndexPath(appRoot)} 再装，或取消 GINKGO_APP_INSTALL_FROZEN。`,
    };
  }

  let targetDir: string;
  try {
    targetDir = await placePackageInto(appNm, packed.name, stagingDir);
  } catch (err: unknown) {
    return {
      ok: false,
      code: "package_invalid",
      message: `应用包安装失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

    const declared: Record<string, string> = {};
    const fromRuntime: string[] = [];
    const downloaded: string[] = [];
    const skippedOptional: string[] = [];
    const bundled: string[] = [];
    const versionDrift: InstalledAppPackage["versionDrift"] = [];

    for (const dep of tree) {
      if (dep.name === packed.name) continue;
      // 分支 2（§3.2）：manifest.bundledDeps 命中 = 产物自包含 → 零安装。
      // 仍登记声明（按解析版本），"按声明重装"时可复现，但不下载不 symlink。
      if (bundledSet.has(dep.name)) {
        declared[dep.name] = dep.version;
        bundled.push(dep.name);
        continue;
      }
      // @types/* 是纯类型声明（.d.ts stub），运行期零消费——且部分老版本
      // （如 @types/node@14）tarball 成员根不满足 package/ 前缀，解包守卫会
      // 正确拒绝。跳过不进下载队列（同 optional 语义，0.4.2 安装实测）。
      if (dep.name.startsWith("@types/")) {
        skippedOptional.push(dep.name);
        continue;
      }
      const source = resolveRuntimePackageSource(dep.name, runtimeNm);
      const runtimeVersion = source ? await readRuntimeVersion(source) : undefined;
      // 白名单闸门（守卫 ③：per-app symlink 供给 ⊆ CONTRACT ∪ HEAVY）+ 主版本
      // semver 前置判定（设计 §3.2 分支 1/3）：命中白名单且主版本一致才允许
      // runtime 供给；否则（含白名单但主版本漂移）落 registry 真实目录，
      // per-app 版本独立。非白名单包绝不经 runtime symlink（闭包不是通用通道）。
      const target = path.join(appNm, dep.name);
      if (
        source &&
        isRuntimeSuppliedAllowed(dep.name) &&
        runtimeVersion !== undefined &&
        majorOf(runtimeVersion) === majorOf(dep.version)
      ) {
        try {
          await provisionDependency(source, target);
          fromRuntime.push(dep.name);
          // 以**盘上实际生效**的版本声明：已在位的真实目录（历史安装）优先保留，
          // 声明必须与磁盘一致，否则下一次重装按错误版本推断
          const effectiveVersion =
            (await fs
              .readFile(path.join(target, "package.json"), "utf-8")
              .then((raw) => (JSON.parse(raw) as { version?: string }).version)
              .catch(() => undefined)) ?? dep.version;
          declared[dep.name] = effectiveVersion;
          if (effectiveVersion !== dep.version) {
            versionDrift.push({
              name: dep.name,
              wanted: dep.version,
              provided: effectiveVersion,
            });
          }
        } catch (err: unknown) {
          await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
          return {
            ok: false,
            code: "dependency_fetch_failed",
            message: describeDependencyFailure(
              packed.name,
              dep.name,
              err instanceof Error ? err.message : String(err)
            ),
            missing: [dep.name],
          };
        }
        continue;
      }
      if (dep.optional) {
        skippedOptional.push(dep.name);
        continue;
      }
      try {
        await installDependencyFromRegistry(
          appNm,
          dep,
          path.join(workDir, "deps")
        );
        declared[dep.name] = dep.version;
        downloaded.push(dep.name);
      } catch (err: unknown) {
        await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
        return {
          ok: false,
          code: "dependency_fetch_failed",
          message: describeDependencyFailure(
            packed.name,
            `${dep.name}@${dep.version}`,
            err instanceof Error ? err.message : String(err)
          ),
          missing: [dep.name],
        };
      }
    }

    // 平台运行时固定主版本（扁平单版本树，不支持 npm 的嵌套多版本）。
    // 补丁/次版本漂移属正常（runtime 是发布时的锁定组合）；大版本漂移理论上已被
    // 白名单 semver 闸门拦在 registry 侧，此告警只作防御性兜底（闸门被绕过时留痕）。
    const majorDrift = versionDrift.filter(
      (d) => majorOf(d.wanted) !== majorOf(d.provided)
    );
    // 只对**直接声明**的依赖告警：间接依赖多为内联产物的传递树，噪音大于信号
    const directDeps = new Set(
      Object.keys(
        ((await fs
          .readFile(path.join(targetDir, "package.json"), "utf-8")
          .then(JSON.parse)
          .catch(() => ({}))) as { dependencies?: Record<string, string> }).dependencies ?? {}
      )
    );
    const actionable = majorDrift.filter((d) => directDeps.has(d.name));
    if (actionable.length > 0) {
      console.warn(
        `[apps] ${packed.name} 有 ${actionable.length} 个直接依赖的大版本与平台运行时不同（runtime 胜出，应把该依赖内联进产物）: ` +
          actionable
            .slice(0, 4)
            .map((d) => `${d.name}(want ${d.wanted}, have ${d.provided})`)
            .join(", ")
      );
    }

    const recordedSpec = recordedSpecFor(spec, packed.version);
    await declareAppDependencies(pluginsDir, packed.name, {
      ...declared,
      [packed.name]: recordedSpec,
    });

    // 记录本次解析结果：同应用再装时可见漂移，冻结模式下可阻断。
    // 产物自包含（bundled）的依赖不落索引——它们由产物供给，无"上次装过"可比性。
    const nextIndex: ResolvedIndex = { ...previousIndex };
    for (const dep of tree) {
      if (dep.name === packed.name || bundledSet.has(dep.name)) continue;
      nextIndex[dep.name] = {
        version: declared[dep.name] ?? dep.version,
        ...(dep.integrity ? { integrity: dep.integrity } : {}),
        source: fromRuntime.includes(dep.name) ? "runtime" : "registry",
      };
    }
    await writeResolvedIndex(appRoot, nextIndex);

    return {
      ok: true,
      installed: {
        packageName: packed.name,
        ...(drift.length > 0 ? { treeDrift: drift } : {}),
        version: packed.version,
        targetDir,
        declared,
        fromRuntime,
        downloaded,
        bundled,
        skippedOptional,
        versionDrift,
        ...(packed.integrity ? { integrity: packed.integrity } : {}),
      },
    };
}

/**
 * installAppPackage（兼容组合层）：stage + commit + staging 释放。
 *
 * 行为与旧单段流水线逐字节等价（取物 → 解析 → 解包 → 换入 → 供给 → 声明 →
 * 索引，workDir 在 finally 释放）；所有既有调用方
 * （packageManager.installPackage / repairInstalledSnapshot）零改动继续可用。
 * 新调用方（updatePackage）应直接使用 stage/commit 两段，在中间插入握手。
 */
export async function installAppPackage(args: {
  pluginsDir: string;
  spec: string;
  runtimeNm: string;
  /** 期望的包名（配置已知时用于交叉校验，tarball 形态则从 pack 输出得到） */
  expectedPackageName?: string | null;
  /** 测试注入：替换 npm 解析（默认走真实 registry） */
  resolveTree?: DependencyResolver;
}): Promise<InstallAppPackageOutcome> {
  const staged = await stageAppPackage(args);
  if (!staged.ok) return staged;
  try {
    return await commitStagedPackage(staged.staged);
  } finally {
    await disposeStagedAppPackage(staged.staged);
  }
}
