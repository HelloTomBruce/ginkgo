import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 服务端包/依赖定位契约（Node-only 子路径 `@ginkgolab/app-sdk/package-resolution`）。
 *
 * 背景：应用的 server 代码在 dev 源码通道会被 Next/Turbopack 打进
 * `.next/server/chunks`，`import.meta.url` 不再指向应用包，静态
 * `require.resolve("pkg/package.json")` 还可能被改写成内部模块 id；而 pnpm
 * workspace 的依赖并不提升到仓库根 node_modules。直接 `createRequire(import.meta.url)`
 * 会导致「本地装了依赖却解析不到」（app-video 的 hyperframes 即为此类）。
 *
 * 本模块提供统一的定位顺序（按进程缓存）：
 *   1. from-anchor：显式锚定包（如自身应用包）的 node_modules（dev workspace）；
 *   2. module-anchor：沿当前模块 / cwd 的祖先目录查 node_modules（生产插件
 *      安装、standalone、普通 Node 调用的标准解析算法）；
 *   3. workspace：向上扫描本仓库 `packages/*`、`packages/apps/*` 的包与
 *      `node_modules`（dev 源码通道 / pnpm 非提升布局）；
 *   4. plugin-home：GINKGO_HOME / ~/.ginkgo 的 plugins 安装树（兜底）。
 *
 * 关键约束：不使用 `createRequire(import.meta.url).resolve(<动态名>)`——Next/
 * Turbopack 编译期会对其报 `Can't resolve <dynamic>`，且静态字面量还会被改写成
 * 内部模块 id。这里只做纯文件系统定位，结果不依赖打包器或 `import.meta.url`
 * 是否仍在包内。
 *
 * 调用方仍应自行校验版本/文件名等语义（本模块只负责定位，不判断兼容性）。
 */

export type PackageResolutionStrategy =
  | "from-anchor"
  | "module-anchor"
  | "workspace"
  | "plugin-home";

export interface ResolvedPackageRoot {
  packageName: string;
  /** 包根目录（含 package.json） */
  root: string;
  /** package.json 绝对路径 */
  packageJson: string;
  strategy: PackageResolutionStrategy;
}

export interface ResolvePackageRootOptions {
  /**
   * 依赖的锚定包名（如应用自身 `@ginkgolab/app-video`）：
   * 优先从该包根目录下的 node_modules 解析目标依赖，避免多 workspace 包
   * 同依赖版本不一致时命中错误副本。
   */
  from?: string;
}

const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const resolutionCache = new Map<string, ResolvedPackageRoot | null>();

function packageJsonName(packageJson: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(packageJson, "utf8")) as {
      name?: unknown;
    };
    return typeof parsed.name === "string" ? parsed.name : undefined;
  } catch {
    return undefined;
  }
}

function toResolution(
  packageName: string,
  packageJson: string,
  strategy: PackageResolutionStrategy
): ResolvedPackageRoot | undefined {
  if (packageJsonName(packageJson) !== packageName) return undefined;
  return {
    packageName,
    root: path.dirname(packageJson),
    packageJson,
    strategy,
  };
}

function packageJsonIn(nodeModulesDir: string, packageName: string): string {
  const segments = packageName.split("/");
  return path.join(nodeModulesDir, ...segments, "package.json");
}

/** 从 cwd 与当前模块位置向上收集候选目录（去重、有界） */
function ancestorDirs(): string[] {
  const dirs: string[] = [];
  const starts: string[] = [process.cwd()];
  try {
    starts.push(path.dirname(fileURLToPath(import.meta.url)));
  } catch {
    // import.meta.url 不可用时仅用 cwd
  }
  for (const start of starts) {
    let dir = path.resolve(/*turbopackIgnore: true*/ start);
    for (let depth = 0; depth < 12; depth += 1) {
      if (!dirs.includes(dir)) dirs.push(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return dirs;
}

/** 列出某目录下的 workspace 包目录（packages/* 与 packages/apps/*） */
function workspacePackageDirs(workspaceRoot: string): string[] {
  const dirs: string[] = [];
  for (const group of ["packages", path.join("packages", "apps")]) {
    const groupDir = path.join(/*turbopackIgnore: true*/ workspaceRoot, group);
    try {
      for (const entry of fs.readdirSync(
        /*turbopackIgnore: true*/ groupDir,
        { withFileTypes: true }
      )) {
        if (entry.isDirectory()) {
          dirs.push(path.join(/*turbopackIgnore: true*/ groupDir, entry.name));
        }
      }
    } catch {
      // 该目录不是 workspace 布局，跳过
    }
  }
  return dirs;
}

function tryAncestorNodeModules(
  packageName: string,
  dirs: string[]
): ResolvedPackageRoot | undefined {
  for (const ancestor of dirs) {
    // 祖先目录本身就是 node_modules（如 plugins/node_modules）时直接查其子路径
    if (path.basename(ancestor) === "node_modules") {
      const inSelf = packageJsonIn(ancestor, packageName);
      const resolved = toResolution(packageName, inSelf, "module-anchor");
      if (resolved) return resolved;
    }
    const candidate = packageJsonIn(
      path.join(ancestor, "node_modules"),
      packageName
    );
    const resolved = toResolution(packageName, candidate, "module-anchor");
    if (resolved) return resolved;
  }
  return undefined;
}

function tryWorkspace(
  packageName: string,
  dirs: string[]
): ResolvedPackageRoot | undefined {
  for (const ancestor of dirs) {
    // 1) 祖先目录自身的 node_modules（如根链路）
    const direct = packageJsonIn(path.join(ancestor, "node_modules"), packageName);
    const directResolved = toResolution(packageName, direct, "workspace");
    if (directResolved) return directResolved;

    const pkgDirs = workspacePackageDirs(ancestor);
    if (pkgDirs.length === 0) continue;
    // 2) 自身就是目标包（如 monorepo 的 @ginkgolab/diagram）
    for (const pkgDir of pkgDirs) {
      const candidate = path.join(pkgDir, "package.json");
      const resolved = toResolution(packageName, candidate, "workspace");
      if (resolved) return resolved;
    }
    // 3) 其它 workspace 包的 node_modules（pnpm 非提升布局：hyperframes / @duckdb）
    for (const pkgDir of pkgDirs) {
      const candidate = packageJsonIn(
        path.join(pkgDir, "node_modules"),
        packageName
      );
      const resolved = toResolution(packageName, candidate, "workspace");
      if (resolved) return resolved;
    }
  }
  return undefined;
}

function tryPluginHome(packageName: string): ResolvedPackageRoot | undefined {
  const homes = new Set<string>();
  for (const env of [process.env.GINKGO_RESOLVED_HOME, process.env.GINKGO_HOME]) {
    if (env?.trim()) homes.add(path.resolve(/*turbopackIgnore: true*/ env.trim()));
  }
  try {
    homes.add(path.join(os.homedir(), ".ginkgo"));
  } catch {
    // ignore
  }
  for (const home of homes) {
    const pluginsNodeModules = path.join(home, "plugins", "node_modules");
    const direct = packageJsonIn(pluginsNodeModules, packageName);
    const directResolved = toResolution(packageName, direct, "plugin-home");
    if (directResolved) return directResolved;

    // 插件应用各自嵌套的 node_modules（pnpm 隔离安装）
    const scopeDir = path.join(pluginsNodeModules, "@ginkgolab");
    try {
      for (const entry of fs.readdirSync(
        /*turbopackIgnore: true*/ scopeDir,
        { withFileTypes: true }
      )) {
        if (!entry.isDirectory()) continue;
        const nested = packageJsonIn(
          path.join(/*turbopackIgnore: true*/ scopeDir, entry.name, "node_modules"),
          packageName
        );
        const resolved = toResolution(packageName, nested, "plugin-home");
        if (resolved) return resolved;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

function resolveUncached(
  packageName: string,
  options?: ResolvePackageRootOptions
): ResolvedPackageRoot | undefined {
  if (options?.from) {
    const anchor = resolvePackageRoot(options.from);
    if (anchor) {
      const nested = packageJsonIn(
        path.join(anchor.root, "node_modules"),
        packageName
      );
      const resolved = toResolution(packageName, nested, "from-anchor");
      if (resolved) return resolved;
    }
  }

  const dirs = ancestorDirs();
  const moduleAnchor = tryAncestorNodeModules(packageName, dirs);
  if (moduleAnchor) return moduleAnchor;

  const workspace = tryWorkspace(packageName, dirs);
  if (workspace) return workspace;

  return tryPluginHome(packageName);
}

/**
 * 定位一个已安装包（返回包根与 package.json 路径）。
 * 找不到返回 undefined（由调用方给出带修复指引的错误）。
 */
export function resolvePackageRoot(
  packageName: string,
  options?: ResolvePackageRootOptions
): ResolvedPackageRoot | undefined {
  if (!PACKAGE_NAME_PATTERN.test(packageName)) return undefined;
  const cacheKey = `${packageName}\u0000${options?.from ?? ""}`;
  if (resolutionCache.has(cacheKey)) {
    return resolutionCache.get(cacheKey) ?? undefined;
  }
  const resolved = resolveUncached(packageName, options);
  resolutionCache.set(cacheKey, resolved ?? null);
  return resolved;
}

/** 测试/诊断用：清空进程内定位缓存 */
export function clearPackageResolutionCacheForTesting(): void {
  resolutionCache.clear();
}
