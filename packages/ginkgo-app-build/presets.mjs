/**
 * Ginkgo 应用包的 tsup 双入口预设（@ginkgolab/app-build/presets）。
 *
 * 两个产物的契约（docs/app-integration-guide.md §4.10/§4.11）：
 * - **serverInstallBuild**：安装根出口（manifest + 纯数据 client + 全量 server）。
 *   `@ginkgolab/*` 与 zod 一律内联（noExternal）——不依赖消费方 plugins 快照
 *   完整性，zod 内联防消费方 zod@3 漂移拒载；入口级 createRequire banner 解锁
 *   被内联 CJS 传递链（cross-spawn 等）的 builtin/external require。
 *   **banner 与 noExternal 必须成对存在**（拆掉 banner 触发
 *   "Dynamic require of ... is not supported"，实测）。
 * - **clientRuntimeBuild**：`manifest.clientEntry` 的 IIFE（globalName
 *   `__GINKGO_PLUGIN__`），react 系走宿主运行时 shim（同 React 实例），
 *   UI 运行时（@openuidev/react-lang / @ginkgolab/components）内联。
 *
 * 用法（应用 tsup.config.ts）：
 * ```ts
 * import { defineConfig } from "tsup";
 * import { serverInstallBuild, clientRuntimeBuild } from "@ginkgolab/app-build/presets";
 *
 * export default defineConfig([
 *   serverInstallBuild({ cwd: import.meta.dirname }),
 *   clientRuntimeBuild({ cwd: import.meta.dirname }),
 * ]);
 * ```
 */
import fssync from "node:fs";
import path from "node:path";
import { createRuntimeShimPlugin } from "./index.mjs";
import { assertBundledDeps } from "./bundledDeps.mjs";
import { assertManifestVersionConsistency } from "./manifestVersion.mjs";

/** 安装形态扫描排除的出口键（发布链形态客户端入口，非 server 侧供给面） */
const SCAN_SKIP_ENTRIES = new Set(["definition", "client"]);

/** 服务端面防御性 external：不消费 react 系，显式列出防误打包 */
export const DEFAULT_EXTERNAL = ["react", "react-dom", "lucide-react"];

/** 内联 CJS 传递链的 builtin/external require 解锁 banner（与 noExternal 成对） */
export const REQUIRE_BANNER =
  "import { createRequire as __ginkgoCreateRequire } from 'node:module';\nconst require = __ginkgoCreateRequire(import.meta.url);";

/** 安装形态默认服务端出口集（官方五应用同款） */
export const DEFAULT_SERVER_ENTRIES = {
  definition: "src/index.ts",
  server: "src/server/index.ts",
  manifestMeta: "src/manifestMeta.ts",
  install: "src/install.ts",
};

/**
 * 默认客户端出口按存在性探测（.tsx 优先——标准 JSX 形态；.ts 兼容旧工程）。
 * tsup 以项目 cwd 解析相对 entry，这里的探测用同一 cwd 口径。
 */
const DEFAULT_CLIENT_ENTRY_CANDIDATES = ["src/clientRuntime.tsx", "src/clientRuntime.ts"];

export function resolveDefaultClientEntry() {
  for (const candidate of DEFAULT_CLIENT_ENTRY_CANDIDATES) {
    if (fssync.existsSync(path.resolve(process.cwd(), candidate))) {
      return { "client-runtime": candidate };
    }
  }
  // 两者都不存在：取首选形态，让 tsup 报出明确的入口缺失错误
  return { "client-runtime": DEFAULT_CLIENT_ENTRY_CANDIDATES[0] };
}

/**
 * 服务端安装入口（tsup 配置对象；传给 defineConfig 数组的一项）。
 *
 * @param {object} [options]
 * @param {Record<string, string>} [options.entry] 出口映射（默认官方五应用同款）
 * @param {boolean} [options.dts=true] 是否产出类型声明
 * @param {(string|RegExp)[]} [options.noExternal] 内联清单（默认 @ginkgolab/* + zod）
 * @param {string[]} [options.external] 外置清单（默认 react 系）
 * @param {object} [options.tsup] 其余 tsup 配置覆盖（outDir/clean 等）
 */
export function serverInstallBuild(options = {}) {
  const {
    entry = DEFAULT_SERVER_ENTRIES,
    dts = true,
    noExternal = [/^@ginkgolab\//, "zod"],
    external = DEFAULT_EXTERNAL,
    tsup: overrides = {},
  } = options;
  // 构建期一致性断言：
  // manifest.bundledDeps 必须与产物实际内联面逐项相等，不一致即构建失败。
  // 扫描口径 = 安装形态 server 侧出口（排除发布链 definition/client）。
  const scanEntries = Object.keys(entry)
    .filter((key) => !SCAN_SKIP_ENTRIES.has(key))
    .map((key) => `${key}.js`);
  return {
    // 安装根出口由宿主从 plugins 目录 resolve 裸包名加载；exports 条件须含
    // "default"——安装器用 CJS require.resolve 解析。**不加** "use client"。
    entry,
    format: ["esm"],
    dts,
    splitting: false,
    target: "es2022",
    external,
    noExternal,
    banner: { js: REQUIRE_BANNER },
    onSuccess: async () => {
      await assertBundledDeps({ entries: scanEntries });
      // 版本身份断言（2026-12-24 app-ppt 漂移实测）：manifest.version 与
      // package.json 不一致的包，平台安装/更新握手会硬拒绝（用户侧死锁）——
      // 构建期是发布者能行动的最早闸门，漂移即构建失败。
      await assertManifestVersionConsistency();
    },
    ...overrides,
  };
}

/**
 * 客户端 IIFE 入口（tsup 配置对象）。
 *
 * @param {object} [options]
 * @param {Record<string, string>} [options.entry] 出口映射（默认按存在性探测：
 *        src/clientRuntime.tsx 优先，兼容 src/clientRuntime.ts）
 * @param {boolean} [options.minify=true]
 * @param {object} [options.tsup] 其余 tsup 配置覆盖
 */
export function clientRuntimeBuild(options = {}) {
  const {
    entry,
    minify = true,
    tsup: overrides = {},
  } = options;
  return {
    entry: entry ?? resolveDefaultClientEntry(),
    format: ["iife"],
    globalName: "__GINKGO_PLUGIN__",
    platform: "browser",
    target: "es2022",
    splitting: false,
    dts: false,
    minify,
    esbuildPlugins: [createRuntimeShimPlugin()],
    ...overrides,
  };
}
