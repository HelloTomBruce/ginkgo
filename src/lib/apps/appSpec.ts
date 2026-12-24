import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";
import { getPluginsDir } from "@/lib/storagePaths";
import { appNodeModulesDir, appPackageDir, appRootDir } from "./pluginTree";
import os from "node:os";

/**
 * 应用包 spec 的校验与模块解析（单一实现）。
 *
 * 这是安装链路的**信任边界**：`packageSpec` 直接来自 HTTP 请求体，最终会喂给
 * npm 取物（`npm pack`，见 pluginTree）并被 `import()` 执行。因此校验必须白名单化
 * （只接受 `@scope/name[@semver]` 与显式开启时的本地 tarball），而不是黑名单过滤。
 */

/** npm 包名长度上限（与 npm 规范一致） */
const MAX_SPEC_LENGTH = 214;

const SCOPED_NPM_SPEC =
  /^(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)(?:@([~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?))?$/;

/** 允许被当作包名的最小形态（`.tgz` 安装后需从 package.json 反查） */
export type PackageSpecKind = "npm" | "tarball";

export interface ValidPackageSpec {
  kind: PackageSpecKind;
  /** 原样传给 npm 取物（`npm pack`）的 spec */
  spec: string;
  /** npm 包名；tarball 形态安装前未知，为 null */
  packageName: string | null;
}

export type PackageSpecValidation =
  | { ok: true; value: ValidPackageSpec }
  | { ok: false; reason: string };

/**
 * 校验安装 spec。
 *
 * 拒绝清单（返回原因，不抛错）：
 *   - 空 / 超长；
 *   - 含 `..`（路径穿越）、空白、shell 元字符；
 *   - 非 `@scope/name[@semver]` 形态的裸包名（避免把 `lodash` 之类的
 *     非 Ginkgo 包装进插件区）；
 *   - 本地 tarball 未显式开启（`GINKGO_ALLOW_LOCAL_APP_PACKAGE=1`）。
 */
export function validatePackageSpec(
  raw: unknown,
  env: Record<string, string | undefined> = process.env
): PackageSpecValidation {
  if (typeof raw !== "string") {
    return { ok: false, reason: "packageSpec 必须是字符串" };
  }
  const spec = raw.trim();
  if (!spec) {
    return { ok: false, reason: "packageSpec 不能为空" };
  }
  if (spec.length > MAX_SPEC_LENGTH) {
    return { ok: false, reason: `packageSpec 超过 ${MAX_SPEC_LENGTH} 字符上限` };
  }
  if (spec.includes("..")) {
    return { ok: false, reason: "packageSpec 不允许包含 '..'（路径穿越）" };
  }
  // 白名单正则本身已排除 shell 元字符；此处显式拦截空白以给出更明确的提示
  if (/\s/.test(spec)) {
    return { ok: false, reason: "packageSpec 不允许包含空白字符" };
  }

  const npmMatch = SCOPED_NPM_SPEC.exec(spec);
  if (npmMatch) {
    return {
      ok: true,
      value: { kind: "npm", spec, packageName: npmMatch[1] },
    };
  }

  const isLocalTarball =
    (spec.startsWith("file:") || spec.startsWith("/")) &&
    (spec.endsWith(".tgz") || spec.endsWith(".tar.gz"));
  if (isLocalTarball) {
    if (env.GINKGO_ALLOW_LOCAL_APP_PACKAGE !== "1") {
      return {
        ok: false,
        reason:
          "本地包安装默认关闭：如需从本地 tarball 安装，请设置 GINKGO_ALLOW_LOCAL_APP_PACKAGE=1",
      };
    }
    return { ok: true, value: { kind: "tarball", spec, packageName: null } };
  }

  return {
    ok: false,
    reason:
      "packageSpec 形态非法：仅接受 @scope/name 或 @scope/name@1.2.3（本地 tarball 需显式开启）",
  };
}

// ========== 模块解析与加载 ==========

type LoadedModule = ({ default?: AppPackageDefinition } &
  Partial<AppPackageDefinition>) | undefined;

/**
 * 确保插件目录存在（createRequire 需要其 package.json 作为解析锚点）。
 */
export async function ensurePluginsDir(): Promise<string> {
  const pluginsDir = getPluginsDir();
  await fs.mkdir(pluginsDir, { recursive: true });
  const pkgJsonPath = path.join(pluginsDir, "package.json");
  try {
    await fs.access(pkgJsonPath);
  } catch {
    await fs.writeFile(
      pkgJsonPath,
      JSON.stringify(
        {
          name: "ginkgo-plugins",
          description: "Ginkgo dynamic installed plugins and apps",
          private: true,
          dependencies: {},
        },
        null,
        2
      ),
      "utf-8"
    );
  }
  return pluginsDir;
}

/**
 * 从绝对路径加载第三方应用模块。
 *
 * 四条通道都必须保留，缺一不可：
 *   1. `new Function` 动态 import：说明符不进打包器分析图，生产环境最可靠
 *      （Next 的 Turbopack 会把 `import(变量)` 改写为内置 loader，对任意绝对
 *      路径报 "Cannot find module as expression is too dynamic"）；
 *   2. 源内 `import()` + ignore 注释：vite/vitest 语境（vmThreads）经 SSR
 *      转译后可用真实加载（devAppLoader 同款实证形态）；生产打包器被注释
 *      约束跳过分析，等价原生 import；
 *   3. 原生 `import()`（经 Function 构造绕开打包器）——与 1 相同保留为兜底；
 *      vitest 的 vm 沙箱没有动态 import 回调
 *      （ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING）；
 *   4. createRequire：Node ≥ 22.12 支持 `require(esm)`（真实 Node 环境；
 *      vitest vm 桥接的 require 不支持 ESM——.mjs/.js 均报 CJS 解析错）。
 */
export async function loadModuleFromFile(
  entryPath: string,
  packageName: string
): Promise<LoadedModule> {
  const errors: string[] = [];
  const detail = (e: unknown) => (e instanceof Error ? e.message : String(e));

  // 1. new Function 动态 import（生产主通道）
  try {
    const nativeImport = new Function(
      "specifier",
      "return import(specifier)"
    ) as (specifier: string) => Promise<LoadedModule>;
    const viaNative = await nativeImport(pathToFileURL(entryPath).href);
    if (viaNative) return viaNative;
    errors.push("native-import: 模块返回空");
  } catch (err) {
    errors.push(`native-import: ${detail(err)}`);
  }

  // 2. 源内 import() + ignore 注释（vite/vitest 语境；生产等价原生）
  try {
    const viaSourceImport = (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ pathToFileURL(entryPath).href
    )) as LoadedModule;
    if (viaSourceImport) return viaSourceImport;
    errors.push("source-import: 模块返回空");
  } catch (err) {
    errors.push(`source-import: ${detail(err)}`);
  }

  // 3. createRequire（真实 Node 环境的 require(esm) 兜底）
  try {
    const localRequire = createRequire(entryPath);
    const viaRequire = localRequire(entryPath) as LoadedModule;
    if (viaRequire) return viaRequire;
    errors.push("require: 模块返回空");
  } catch (err) {
    errors.push(`require: ${detail(err)}`);
  }

  throw new Error(`包 "${packageName}" 载入失败（${errors.join("；")}）`);
}

/**
 * 用已知版本对齐 manifest.version（展示事实单一来源的**纯函数核**）。
 *
 * npm 包版本（package.json）是唯一事实来源：应用中心展示、检查更新、
 * client-entry 缓存键都以它为准；manifestMeta 的 version 是构建期字面量，
 * 与包版本无同步机制，漂移即在此统一对齐。version 非非空字符串或定义缺
 * manifest 时原样返回（对齐是展示修正，不伪造结构——缺 manifest 交由
 * 上游 id 校验给出准确报错）。
 */
export function alignManifestVersion(
  definition: AppPackageDefinition,
  version: unknown
): AppPackageDefinition {
  if (typeof version === "string" && version && definition.manifest) {
    definition.manifest = { ...definition.manifest, version };
  }
  return definition;
}

/**
 * 以磁盘 package.json 的 version 校正 manifest.version（见纯函数核头注）。
 * package.json 不可读（异常布局）时保留构建期值，不阻断载入
 * （对齐是展示修正；安装/更新通道另有一致性硬校验，见 appHandshake）。
 */
async function alignManifestVersionWithDisk(
  definition: AppPackageDefinition,
  pkgJsonPath: string
): Promise<AppPackageDefinition> {
  try {
    const raw = await fs.readFile(pkgJsonPath, "utf-8");
    return alignManifestVersion(
      definition,
      (JSON.parse(raw) as { version?: unknown }).version
    );
  } catch {
    return definition;
  }
}

/**
 * 解析并载入已安装的应用包。
 *
 * 用 `createRequire` 交给 Node 做包解析，而不是 `path.join(node_modules, spec)`：
 * 后者对 `@scope/name@1.2.3` 会拼出不存在的路径（版本号进目录名），
 * 且 `..` 可逃逸出插件目录后被 `import()` 执行。
 */
export async function resolveInstalledPackage(
  packageName: string
): Promise<AppPackageDefinition> {
  const pluginsDir = await ensurePluginsDir();
  // per-app 私有树（阶段 3a）：解析锚点指向该应用自己的 package.json →
  // createRequire 经典解析自动走 apps/<enc>/node_modules（含其契约链接与
  // 该应用私有下载依赖；不会看到其它应用的树）。
  const requireFromApp = createRequire(
    path.join(appRootDir(pluginsDir, packageName), "package.json")
  );

  let entryPath: string;
  try {
    entryPath = requireFromApp.resolve(packageName);
  } catch (err: unknown) {
    throw new Error(
      `无法在插件目录解析包 "${packageName}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const imported = await loadModuleFromFile(entryPath, packageName);
  if (!imported) {
    throw new Error(`包 "${packageName}" 未导出任何内容`);
  }
  // 启动引导（registerInstalledApps）的主载入通道：manifest.version 对齐包版本
  return alignManifestVersionWithDisk(
    (imported.default ?? imported) as AppPackageDefinition,
    path.join(appPackageDir(pluginsDir, packageName), "package.json")
  );
}

/**
 * 从 staging 目录加载应用定义（更新链路专用）。
 *
 * 为什么不走已安装路径：commit 换入新文件后路径不变，require/import 缓存
 * 命中的仍是旧模块（「re-register 是假的」）。staging 是每次更新的**全新
 * 临时路径**——模块缓存天然未命中，新旧代码零混淆；且加载发生在 rename
 * 事务 commit 之前，onUpdate 失败时回滚语义最干净（代码树全程未动）。
 */
export async function loadAppDefinitionFromDir(
  stagingDir: string,
  packageName: string
): Promise<AppPackageDefinition> {
  const requireFromStaging = createRequire(path.join(stagingDir, "package.json"));
  let entryPath: string;
  try {
    entryPath = requireFromStaging.resolve(packageName);
  } catch (err: unknown) {
    throw new Error(
      `无法在 staging 目录解析包 "${packageName}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  const imported = await loadModuleFromFile(entryPath, packageName);
  if (!imported) {
    throw new Error(`包 "${packageName}" 未导出任何内容`);
  }
  // stagingDir 即 tarball 解包根（含 package.json）；更新/种子通道同口径对齐
  return alignManifestVersionWithDisk(
    (imported.default ?? imported) as AppPackageDefinition,
    path.join(stagingDir, "package.json")
  );
}

/**
 * 以**全新模块身份**载入一个已安装包的定义（绕过 Node/vite 的 ESM 模块缓存）。
 *
 * 为什么存在：模块缓存按**路径**索引，而应用重装/更新时包路径不变——
 * 直接 resolveInstalledPackage 会命中旧模块，「re-register 是假的」。
 * install 通道 finalize（AppPackageManager）与任何「同路径换内容后需要
 * 新代码」的场景共用本原语；更新通道另有 staging 版（loadAppDefinitionFromDir
 * + 全新临时路径），两条通道解决的是同一个问题，闭包布局语义必须经由本
 * 文件与 pluginTree 的官方助手，禁止旁路手搓枚举。
 *
 * 机制与布局契约（布局事实唯一来源是 pluginTree 的 appPackageDir /
 * appNodeModulesDir / provisionContractClosure，见其注释）：
 * 1. **本体真实拷贝**到临时根——符号链接方案实测无效（Node CJS resolve 与
 *    vite-node 均将 symlink realpath 折叠回插件树原路径，缓存照样命中）；
 * 2. **兄弟依赖闭包 symlink 供入**：遍历 appNodeModulesDir（node_modules
 *    **根**——scoped 包的 dirname(pkgDir) 是 @scope 层，取错层 = 顶层外置
 *    依赖整体落空，app-video/hyperframes 安装回归实测）；依赖多为 **symlink
 *    形态**（provisionContractClosure linked 模式 → runtime 共享树），Dirent
 *    isDirectory() 对 symlink 为 false，必须 isSymbolicLink() 一并算目录；
 *    @scope 目录展开一层取 scoped 兄弟（跳过本体自身）；
 * 3. 入口解析走拷贝副本（require.resolve 基于副本 package.json，exports/main
 *    与本体同构）→ 副本内唯一路径 → 模块缓存必不命中；副本内 bare import
 *    经 symlink 链命中既有闭包（依赖不经宿主注册，其缓存命中无碍）。
 */
export async function loadInstalledDefinitionFresh(
  packageName: string
): Promise<AppPackageDefinition> {
  const pluginsDir = getPluginsDir();
  const pkgDir = appPackageDir(pluginsDir, packageName);
  const appNm = appNodeModulesDir(pluginsDir, packageName);
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-fresh-load-"));
  try {
    const nm = path.join(tmpRoot, "node_modules");
    await fs.cp(pkgDir, path.join(nm, packageName), { recursive: true });
    const dirLike = (d: { isDirectory(): boolean; isSymbolicLink(): boolean }) =>
      d.isDirectory() || d.isSymbolicLink();
    const entries = await fs.readdir(appNm, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const src = path.join(appNm, entry.name);
      if (path.resolve(src) === path.resolve(pkgDir)) continue;
      if (dirLike(entry) && entry.name.startsWith("@")) {
        const children = await fs.readdir(src, { withFileTypes: true }).catch(() => []);
        for (const child of children) {
          const childSrc = path.join(src, child.name);
          if (path.resolve(childSrc) === path.resolve(pkgDir)) continue;
          if (!dirLike(child)) continue;
          const link = path.join(nm, entry.name, child.name);
          await fs.mkdir(path.dirname(link), { recursive: true });
          await fs.symlink(childSrc, link, "dir").catch((err: unknown) => {
            // win32 无开发者模式时 symlink EPERM——静默吞掉会让副本的外置
            // import MODULE_NOT_FOUND 且无从排查
            console.warn(`[appSpec] 闭包 symlink 供入失败（${entry.name}/${child.name}）:`, err instanceof Error ? err.message : err);
          });
        }
      } else if (dirLike(entry)) {
        const link = path.join(nm, entry.name);
        await fs.mkdir(path.dirname(link), { recursive: true });
        await fs.symlink(src, link, "dir").catch((err: unknown) => {
          console.warn(`[appSpec] 闭包 symlink 供入失败（${entry.name}）:`, err instanceof Error ? err.message : err);
        });
      }
    }
    const entry = createRequire(
      path.join(nm, packageName, "package.json")
    ).resolve(packageName);
    const imported = await loadModuleFromFile(entry, packageName);
    if (!imported) {
      throw new Error(`包 "${packageName}" 未导出任何内容`);
    }
    // 安装 finalize 的 fresh 载入通道：manifest.version 对齐包版本
    return alignManifestVersionWithDisk(
      (imported.default ?? imported) as AppPackageDefinition,
      path.join(pkgDir, "package.json")
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}
