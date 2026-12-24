import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  checkAppCompatibility,
  currentHostRuntime,
  type AppPackageDefinition,
} from "@ginkgolab/app-sdk";
import { recordDevLink, type DevLinkRecord } from "./devLinks";
import { alignManifestVersion } from "./appSpec";

/**
 * Dev Link 应用加载器。
 *
 * 与安装链路（packageManager）共享同一套不变量：
 * - 入口必须是**构建后的 JS 产物**（优先 `publishConfig.exports["."]`，因为
 *   开发态 `exports["."]` 通常指向 `src/*.ts`，直接 import 会把 TS 源码喂给
 *   production Node runtime）；
 * - `manifest.package` 必须与 package.json name 一致（防冒名）；
 * - `engines.platform` / `clientAbi` 兼容性校验复用 app-sdk 纯函数；
 * - 入口/客户端入口必须落在链接目录内（防 `../` 越界读取）。
 *
 * 与安装链路的差异（开发工具的显式取舍）：
 * - 不执行 onInstall/onUninstall/onUpdate（链接不是安装）；
 * - 不做权限 409 握手——`ginkgo dev`/`ginkgo link` 是显式授权动作；但
 *   `manifest.permissions` + `toolPermissions` 的工具级过滤照常生效；
 * - 不做插件闭包 provisioning——运行期 external 依赖由应用仓库自己的
 *   node_modules 提供。
 */

/** 与 seedInstaller / 接入规范一致的 id 词汇（防路径键注入与拼写漂移） */
const APP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const JS_ENTRY_RE = /\.(?:m?js)$/i;
const CLIENT_ENTRY_RE = /\.(?:global\.)?(?:m?js)$/i;

export interface DevAppLoadSuccess {
  ok: true;
  app: AppPackageDefinition;
  appRoot: string;
  packageName: string;
  entryPath: string;
  clientEntryPath?: string;
  /** 兼容性未声明（放行 + 告警）时的原因 */
  compatWarning?: string;
}

export interface DevAppLoadFailure {
  ok: false;
  appRoot: string;
  packageName?: string;
  entryPath?: string;
  error: string;
}

export type DevAppLoadResult = DevAppLoadSuccess | DevAppLoadFailure;

/** 应用包 package.json 的最小读取形态 */
interface AppPackageJson {
  name?: unknown;
  /** npm 实发版本（展示事实单一来源；漂移时以此对齐 manifest.version） */
  version?: unknown;
  type?: unknown;
  exports?: unknown;
  publishConfig?: { exports?: unknown };
}

/**
 * 从 package.json 解析「构建后的 server install 入口」。
 *
 * 解析优先级：`publishConfig.exports["."]` 的 `import`/`default` →
 * `exports["."]`（字符串或 {import,default}，且必须指向 JS 产物）。
 * 开发态 `exports` 指向 TS 源码时明确拒绝并给出修复指引。
 */
export function resolveBuildEntry(
  pkgJson: AppPackageJson,
  appRoot: string
): { ok: true; entryPath: string } | { ok: false; error: string } {
  const publishExports = pkgJson.publishConfig?.exports;
  const exportsField = pkgJson.exports;
  const pickFrom = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const candidate = record.import ?? record.default;
      if (typeof candidate === "string") return candidate;
    }
    return undefined;
  };

  const publishRoot = (publishExports ?? undefined) as Record<string, unknown> | undefined;
  let entryRel = pickFrom(publishRoot?.["."]);
  let fromPublish = true;
  if (!entryRel && exportsField !== undefined) {
    // 开发态 exports 支持 string / {import,default} / {"."} 三种形态
    fromPublish = false;
    const exportsMap = exportsField as Record<string, unknown> | string;
    if (typeof exportsMap === "string") {
      entryRel = exportsMap;
    } else if ("." in exportsMap) {
      entryRel = pickFrom(exportsMap["."]);
    } else {
      entryRel = pickFrom(exportsMap);
    }
  }
  if (!entryRel) {
    return {
      ok: false,
      error:
        "无法解析构建入口：package.json 缺少 publishConfig.exports[\".\"]（或 exports[\".\"]）——请按应用接入规范提供 install 根出口",
    };
  }
  if (!JS_ENTRY_RE.test(entryRel)) {
    return {
      ok: false,
      error: fromPublish
        ? `publishConfig.exports["."] 必须指向构建后的 JS 产物（当前 ${entryRel}）`
        : `exports["."] 指向的不是构建产物（${entryRel}）——开发态请先构建，或在 publishConfig.exports 声明 dist 入口`,
    };
  }
  const entryPath = path.resolve(appRoot, entryRel);
  const normalizedRoot = path.resolve(appRoot) + path.sep;
  if (!entryPath.startsWith(normalizedRoot) && entryPath !== path.resolve(appRoot)) {
    return { ok: false, error: `构建入口解析越出应用目录：${entryRel}` };
  }
  return { ok: true, entryPath };
}

/** 解析 manifest.clientEntry 的绝对路径（存在性校验交给调用方统一做） */
export function resolveClientEntryPath(
  clientEntry: string | undefined,
  appRoot: string
): { ok: true; clientEntryPath?: string } | { ok: false; error: string } {
  if (!clientEntry) return { ok: true };
  if (!CLIENT_ENTRY_RE.test(clientEntry)) {
    return { ok: false, error: `manifest.clientEntry 不是 JS 产物：${clientEntry}` };
  }
  const clientEntryPath = path.resolve(appRoot, clientEntry);
  const normalizedRoot = path.resolve(appRoot) + path.sep;
  if (!clientEntryPath.startsWith(normalizedRoot)) {
    return { ok: false, error: `manifest.clientEntry 解析越出应用目录：${clientEntry}` };
  }
  return { ok: true, clientEntryPath };
}

/**
 * linked 应用入口加载：三级策略覆盖「生产 Next 运行时」与「vitest 测试环境」。
 *
 * 1. `new Function` 动态 import：说明符不进打包器分析图，生产环境最可靠；
 *    但 vitest 的 VM 上下文没有动态 import 回调（ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING）；
 * 2. 原生 `import()` + ignore 注释：阻止 Turbopack/webpack 改写说明符，
 *    vitest/纯 Node 下是原生 ESM 语义；
 * 3. createRequire：Node ≥22.12 原生支持 require(esm)，兜底极端环境。
 */
async function loadModuleFromFile(
  entryPath: string
): Promise<Record<string, unknown> | undefined> {
  const errors: string[] = [];

  try {
    const nativeImport = new Function(
      "specifier",
      "return import(specifier)"
    ) as (specifier: string) => Promise<Record<string, unknown>>;
    return await nativeImport(pathToFileURL(entryPath).href);
  } catch (err) {
    errors.push(`dynamic-import: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    return (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(entryPath).href
    )) as Record<string, unknown>;
  } catch (err) {
    errors.push(`import(): ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const localRequire = createRequire(entryPath);
    return localRequire(entryPath) as Record<string, unknown>;
  } catch (err) {
    errors.push(`require: ${err instanceof Error ? err.message : String(err)}`);
  }

  throw new Error(errors.join("；"));
}

/**
 * 从链接目录加载 linked 应用定义（不注册；注册与冲突裁决在 bootstrap）。
 * 无论成败都把结果写入 devLinks 运行时状态（供 /api/apps 与 dev-status 诊断）。
 */
export async function loadDevApp(rawAppRoot: string): Promise<DevAppLoadResult> {
  const fail = (error: string, extra?: Partial<DevAppLoadFailure>): DevAppLoadFailure => {
    const failure: DevAppLoadFailure = { ok: false, appRoot: rawAppRoot, error, ...extra };
    recordDevLink(toRecord(failure));
    return failure;
  };

  let appRoot: string;
  try {
    appRoot = await fs.realpath(rawAppRoot);
    const stat = await fs.stat(appRoot);
    if (!stat.isDirectory()) throw new Error("不是目录");
  } catch (err) {
    return fail(
      `链接目录不可用：${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 1. package.json
  let pkgJson: AppPackageJson;
  let packageName = "";
  try {
    pkgJson = JSON.parse(
      await fs.readFile(path.join(appRoot, "package.json"), "utf-8")
    ) as AppPackageJson;
    if (typeof pkgJson.name !== "string" || !pkgJson.name.trim()) {
      throw new Error("package.json 缺少 name");
    }
    packageName = pkgJson.name;
  } catch (err) {
    return fail(`读取 package.json 失败：${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. 构建入口（必须存在——应用仓库尚未构建时给出可操作指引）
  const entry = resolveBuildEntry(pkgJson, appRoot);
  if (!entry.ok) return fail(entry.error, { packageName });
  let entryStat;
  try {
    entryStat = await fs.stat(entry.entryPath);
    if (!entryStat.isFile()) throw new Error("不是文件");
  } catch {
    return fail(
      `构建入口不存在：${entry.entryPath}——请先在应用仓库运行构建（如 tsup watch）`,
      { packageName, entryPath: entry.entryPath }
    );
  }
  if (pkgJson.type !== "module" && !entry.entryPath.toLowerCase().endsWith(".mjs")) {
    return fail(
      "linked 应用要求 ESM 形态（package.json \"type\": \"module\" 或 .mjs 入口），CJS 产物不支持进程级重载语义",
      { packageName, entryPath: entry.entryPath }
    );
  }

  // 3. 动态加载
  let mod: Record<string, unknown> | undefined;
  try {
    mod = await loadModuleFromFile(entry.entryPath);
  } catch (err) {
    return fail(
      `构建入口加载失败：${err instanceof Error ? err.message : String(err)}`,
      { packageName, entryPath: entry.entryPath }
    );
  }
  const candidate = (mod?.default ?? mod) as AppPackageDefinition | undefined;
  const manifest = candidate?.manifest as AppPackageDefinition["manifest"] | undefined;
  if (!candidate || !manifest || typeof manifest.id !== "string") {
    return fail("模块未导出合法的 AppPackageDefinition（缺 default/manifest.id）", {
      packageName,
      entryPath: entry.entryPath,
    });
  }
  if (!APP_ID_RE.test(manifest.id)) {
    return fail(`manifest.id 非法：${manifest.id}`, {
      packageName,
      entryPath: entry.entryPath,
    });
  }
  if (manifest.package && manifest.package !== packageName) {
    return fail(
      `manifest.package (${manifest.package}) 与实际包名 (${packageName}) 不一致`,
      { packageName, entryPath: entry.entryPath }
    );
  }

  // 版本对齐（展示事实单一来源，与 appSpec 安装链路同一纯函数核）：
  // package.json 是 npm 实发版本，manifestMeta 的 version 是构建期字面量，
  // 漂移时以包版本为准——dev-link 是开发显式意图，对齐而非拒绝
  alignManifestVersion(candidate, pkgJson.version);

  // 4. 兼容性（与安装预检同一实现；不兼容不注册）
  const compat = checkAppCompatibility(manifest, currentHostRuntime());
  if (!compat.ok) {
    return fail(`平台兼容性校验未通过：${compat.detail}`, {
      packageName,
      entryPath: entry.entryPath,
    });
  }
  // 0.4 兑现预告：未声明 engines/clientAbi 拒绝装载（与安装链路同口径）
  if (compat.ok && compat.unverified) {
    const field = compat.reason === "no-engines" ? "engines.platform" : "clientAbi";
    return fail(
      `应用未声明 ${field}（0.4 起拒绝装载未声明兼容字段的包）——请在 manifest 补充声明`,
      { packageName, entryPath: entry.entryPath }
    );
  }
  const compatWarning = undefined;

  // 5. 客户端入口（可缺失；存在性独立校验——服务端能力不受其影响）
  const clientEntry = resolveClientEntryPath(manifest.clientEntry, appRoot);
  if (!clientEntry.ok) {
    return fail(clientEntry.error, { packageName, entryPath: entry.entryPath });
  }
  const clientEntryPath = clientEntry.clientEntryPath;
  if (clientEntryPath) {
    try {
      const stat = await fs.stat(clientEntryPath);
      if (!stat.isFile()) throw new Error("不是文件");
    } catch {
      return fail(
        `manifest.clientEntry 文件不存在：${clientEntryPath}——请确认客户端 IIFE 构建产物已产出`,
        { packageName, entryPath: entry.entryPath }
      );
    }
  }

  const success: DevAppLoadSuccess = {
    ok: true,
    app: candidate,
    appRoot,
    packageName,
    entryPath: entry.entryPath,
    ...(clientEntryPath ? { clientEntryPath } : {}),
    ...(compatWarning ? { compatWarning } : {}),
  };
  recordDevLink(toRecord(success));
  return success;
}

function toRecord(
  result: DevAppLoadSuccess | DevAppLoadFailure
): DevLinkRecord {
  if (result.ok) {
    return {
      appRoot: result.appRoot,
      appId: result.app.manifest.id,
      packageName: result.packageName,
      entryPath: result.entryPath,
      ...(result.clientEntryPath ? { clientEntryPath: result.clientEntryPath } : {}),
      status: "ready",
    };
  }
  return {
    appRoot: result.appRoot,
    ...(result.packageName ? { packageName: result.packageName } : {}),
    ...(result.entryPath ? { entryPath: result.entryPath } : {}),
    status: "error",
    error: result.error,
  };
}
