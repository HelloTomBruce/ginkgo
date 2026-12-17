/**
 * bundledDeps 构建期一致性断言（安装态依赖供给契约）。
 *
 * 背景（docs/plugin-dependency-isolation-design.md §3.2 分支 2 / §6.1）：
 * 安装器按 `manifest.bundledDeps` 判定「产物已自包含 → 零安装」。本断言在
 * **构建期**把该声明与产物实际内联面锁死——不一致即构建失败，把漂移拦在
 * 发布前而不是运行期。
 *
 * 事实来源取**构建产物实测**（而非 tsup noExternal 配置）：扫安装形态入口
 * 产物里的外部 import，得「仍需消费方供给的包」= external；声明依赖减去
 * external 即「产物自包含面」= bundled。`manifest.bundledDeps` 必须与之逐项
 * 相等。同时拦下未声明的外部依赖（phantom：产物 import 了但 package.json
 * dependencies 没声明）。
 *
 * 用法（tsup.config.ts，一般由 presets 自动挂：
 * `serverInstallBuild()` 的 onSuccess 默认注入）：
 * ```ts
 * import { assertBundledDeps } from "@ginkgolab/app-build/bundledDeps";
 * export default defineConfig({
 *   ...,
 *   onSuccess: () => assertBundledDeps({ cwd: import.meta.dirname }),
 * });
 * ```
 */
import fs from "node:fs/promises";
import path from "node:path";
import { builtinModules } from "node:module";

/** Node 内置模块名（含 node: 前缀变体）——不算外部依赖 */
const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

/** 合法 npm 包名形状（防把字符串里的误配当成依赖名） */
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(\/.*)?$/i;

/** 安装形态需扫描的入口产物文件（server 侧；client IIFE 自包含另行） */
export const DEFAULT_SCAN_ENTRIES = ["install.js", "server.js", "manifestMeta.js"];

/** `@scope/name/sub` → `@scope/name`；`name/sub` → `name` */
export function packageRootOf(spec) {
  if (spec.startsWith("@")) return spec.split("/").slice(0, 2).join("/");
  return spec.split("/")[0];
}

/**
 * 各类外部 import 说明符的抓取模式（esbuild 产物一个 import 一行）。
 *
 * 不含 `require("x")`：ESM 产物里外部依赖一律是静态 import（CJS 的
 * `__require(...)` 只用于 Node 内置模块，会被 BUILTINS 滤掉）；而
 * `require("...")` 字面量常出现在内联代码的 codegen 模板字符串里（ajv 的
 * `require("ajv/dist/runtime/equal")` 等）——扫它会产生假阳性。
 */
const SPECIFIER_PATTERNS = [
  // 行首静态 import/export ... from "x"
  /(?:^|\n)\s*(?:import|export)\b[^\n]*?\bfrom\s*["']([^"']+)["']/g,
  // 行首副作用 import "x"
  /(?:^|\n)\s*import\s*["']([^"']+)["']/g,
  // 动态 import("x")
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

/** 从一份已构建产物源码中提取「外部裸包说明符」（去重） */
export function extractExternalSpecifiers(source) {
  const out = new Set();
  for (const re of SPECIFIER_PATTERNS) {
    for (const m of source.matchAll(re)) {
      const spec = m[1];
      if (!spec || spec.startsWith(".") || spec.startsWith("/")) continue;
      if (BUILTINS.has(spec) || spec.startsWith("node:")) continue;
      if (!PACKAGE_NAME_RE.test(spec)) continue;
      out.add(spec);
    }
  }
  return [...out];
}

/** 从已构建产物源码中解析 manifest 声明的 bundledDeps（未声明 → undefined） */
export function parseBundledDepsFromDist(source) {
  const m = source.match(/\bbundledDeps\s*:\s*\[([^\]]*)\]/);
  if (!m) return undefined;
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
}

/**
 * 计算产物实际内联面（不抛错，纯数据；供 assertBundledDeps 与测试复用）。
 *
 * @param {{ cwd?: string, distDir?: string, entries?: string[] }} [options]
 */
export async function computeBundledDeps(options = {}) {
  const {
    cwd = process.cwd(),
    distDir = "dist",
    entries = DEFAULT_SCAN_ENTRIES,
  } = options;

  const pkg = JSON.parse(await fs.readFile(path.join(cwd, "package.json"), "utf-8"));
  const declared = Object.keys(pkg.dependencies ?? {});
  const declaredSet = new Set(declared);

  const sources = new Map();
  for (const file of entries) {
    const full = path.join(cwd, distDir, file);
    const source = await fs.readFile(full, "utf-8").catch(() => null);
    if (source !== null) sources.set(file, source);
  }
  if (sources.size === 0) {
    throw new Error(
      `[app-build] bundledDeps 断言：未找到可扫描的安装形态产物（${entries.join(", ")}）` +
        `——请确认 tsup 已构建且 distDir=${distDir}`
    );
  }

  const externalRootSet = new Set();
  for (const source of sources.values()) {
    for (const spec of extractExternalSpecifiers(source)) {
      externalRootSet.add(packageRootOf(spec));
    }
  }

  const undeclaredExternals = [...externalRootSet]
    .filter((root) => !declaredSet.has(root))
    .sort();
  const external = [...externalRootSet].filter((root) => declaredSet.has(root)).sort();
  const bundled = declared.filter((d) => !externalRootSet.has(d)).sort();

  let manifestBundledDeps;
  for (const source of sources.values()) {
    const parsed = parseBundledDepsFromDist(source);
    if (parsed !== undefined) {
      manifestBundledDeps = parsed;
      break;
    }
  }

  return { declared, external, bundled, undeclaredExternals, manifestBundledDeps };
}

/**
 * 断言 manifest.bundledDeps 与产物实际内联面一致；不一致直接 throw
 * （tsup onSuccess 里抛错即构建失败）。
 *
 * @param {{ cwd?: string, distDir?: string, entries?: string[] }} [options]
 */
export async function assertBundledDeps(options = {}) {
  const report = await computeBundledDeps(options);

  if (report.undeclaredExternals.length > 0) {
    throw new Error(
      `[app-build] phantom 依赖：产物外部 import 了未在 package.json dependencies 声明的包：` +
        `${report.undeclaredExternals.join(", ")}。请在 dependencies 中声明（或改为内联）。`
    );
  }

  if (report.manifestBundledDeps === undefined) {
    throw new Error(
      `[app-build] manifest 未声明 bundledDeps。请按本次构建计算面补齐：\n` +
        `  bundledDeps: ${JSON.stringify(report.bundled)}\n` +
        `（声明语义见 docs/plugin-dependency-isolation-design.md §3.2 分支 2）`
    );
  }

  const declaredSet = new Set(report.manifestBundledDeps);
  const bundledSet = new Set(report.bundled);
  const missing = report.bundled.filter((d) => !declaredSet.has(d)); // 实际内联但没声明
  const extra = report.manifestBundledDeps.filter((d) => !bundledSet.has(d)); // 声明了但实际外置

  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `[app-build] manifest.bundledDeps 与产物实际内联面不一致——\n` +
        (missing.length ? `  漏声明（实际已内联）：${missing.join(", ")}\n` : "") +
        (extra.length ? `  多声明（实际仍外置，需要运行时供给）：${extra.join(", ")}\n` : "") +
        `  本构建计算面：bundled=${JSON.stringify(report.bundled)}，external=${JSON.stringify(report.external)}`
    );
  }

  return report;
}
