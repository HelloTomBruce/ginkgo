import { defineConfig } from "tsup";
import { createRuntimeShimPlugin } from "../../../scripts/tsup-shims.mjs";
import { assertBundledDeps } from "../../../packages/ginkgo-app-build/bundledDeps.mjs";

/**
 * 构建配置（2026-12 单一应用模型迁移 Phase 1，app-ppt 同款 serverEntry 模式）。
 *
 * 分组语义：
 *   - definition / client：workspace 发布链形态——@ginkgolab/* 依赖已发布，
 *     保持 external（react 系显式列出，依赖项由 tsup 对 package.json
 *     dependencies 的自动 external 兜底）；banner "use client"。
 *   - server / manifestMeta / install：安装形态例外——@ginkgolab/* 与 zod/ai
 *     全部内联，产物自包含（plugins 安装树曾因缺 diagram 载入失败，
 *     2026-12 实测）。
 *     内联依赖的 CJS 传递链（cross-spawn 等）由入口级 createRequire banner
 *     解锁——**banner 与 noExternal 必须成对存在**，拆掉 banner 会触发
 *     "Dynamic require of ... is not supported"（2026-12 实测）。
 *
 * dsh-browser-view（@ginkgolab/browser 的三方依赖）保持 external：
 *   Tier 3 已发布三方库走消费方依赖树（本包 dependencies 直接声明，npm 安装
 *   本包 → dsh-browser-view → playwright-core 正常落地）；内联会把
 *   playwright-core 折进产物（体积与动态 require 双重不可行）。
 *
 * @ginkgolab/browser 声明为 devDependencies（依赖面与内联策略对齐）：
 *   browser 是 private 未发布 workspace 包——作为 runtime dependency 会把
 *   `workspace:*` 带进 tarball manifest，干净目录 npm 安装必然 404（Tier 2
 *   规则：未发布的 workspace 包一律内联进产物，故 dist 自包含 browser 全量；
 *   devDependencies 仅维系 workspace 源码形态的链接，pnpm pack 不打包它）。
 */
const external = ["react", "react-dom", "lucide-react", "dsh-browser-view"];

const runtimeShimPlugin = createRuntimeShimPlugin(import.meta.dirname);

/**
 * 服务端/安装入口通用项（app-ppt 同款）：
 *   - external：react 系（服务端面不消费，防御性列出）+ dsh-browser-view（Tier 3）
 *   - noExternal：@ginkgolab/* 逐项显式枚举（见下方清单处 ⚠️ 注释：seed 形态
 *     产物必须全内联，新增 workspace 依赖必须同步枚举 + manifest.bundledDeps）
 *     + ajv / ajv-formats（M3 白名单，见清单处注释）
 *   - banner：ESM 产物注入 createRequire——被内联 CJS 链的 builtin/external
 *     require 走真实解析而非抛错
 */
const serverEntry = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  target: "es2022" as const,
  external,
  // M3（产物审计实测）：ajv / ajv-formats 原经 @modelcontextprotocol/sdk
  // 传递链 phantom 依赖 runtime 闭包供给；内联进产物后闭包可收敛（阶段 2 白名单）。
  // ⚠️ 显式枚举，非程序化规则（外仓同款注释是历史遗留，勿照抄语义）：
  // @ginkgolab/sandbox、@ginkgolab/diagram、dsh-browser-view **刻意不在本清单**
  // ——有状态/重依赖包保持 external，由宿主闭包供给（contractAllowlist
  // RUNTIME_SUPPLIED_L2 / HEAVY_DEP_ALLOWLIST 白名单，见 pluginTree
  // provisionContractClosure）。新增 workspace 依赖须同步：本清单（内联时）或
  // contractAllowlist（external 时）+ manifest.bundledDeps，漏项即载入失败。
  noExternal: ["@ginkgolab/app-sdk", "@ginkgolab/app-kit", "@ginkgolab/models", "@ginkgolab/components", "@ginkgolab/web", "ajv", "ajv-formats"] as (string | RegExp)[],
  banner: {
    js: "import { createRequire as __ginkgoCreateRequire } from 'node:module';\nconst require = __ginkgoCreateRequire(import.meta.url);",
  },
};

export default defineConfig([
  {
    entry: {
      definition: "src/index.ts",
      client: "src/client/index.ts",
    },
    format: ["esm"],
    dts: true,
    splitting: false,
    target: "es2022",
    external: ["react", "react-dom", "lucide-react"],
    banner: {
      js: '"use client";',
    },
  },
  {
    // 服务端安全入口（server / manifestMeta / install）：**不加** "use client"
    // install 是 npm 安装根出口（宿主从 plugins 目录 resolve 裸包名加载）。
    entry: {
      server: "src/server/index.ts",
      manifestMeta: "src/manifestMeta.ts",
      install: "src/install.ts",
    },
    ...serverEntry,
    // 构建期一致性断言：
    // manifest.bundledDeps 必须与产物实际内联面一致，不一致即构建失败。
    onSuccess: async () => {
      await assertBundledDeps({ cwd: import.meta.dirname });
    },
  },
  {
    // 客户端插槽组件入口（npm 安装形态）：IIFE + 约定全局名，react 走宿主
    // 运行时 shim，其余依赖内联为单文件（app-ppt/analytics 同款）。
    entry: {
      "client-runtime": "src/clientRuntime.ts",
    },
    format: ["iife"],
    globalName: "__GINKGO_PLUGIN__",
    // browser 平台：esbuild 将 process.env.NODE_ENV 静态替换为 "production"
    // （IIFE 在浏览器执行，无 Node process 全局——缺此项残留 96 处
    // process.env 引用导致 ReferenceError（实测）；analytics/video/ppt 同款）
    platform: "browser" as const,
    target: "es2022",
    splitting: false,
    dts: false,
    minify: true,
    // IIFE 必须全量内联 @ginkgolab/*（浏览器自包含 = clientAbi 契约）；
    // 显式声明而非继承 base——base 的 noExternal 已按 Tier 收窄（服务端面）
    noExternal: [/^@ginkgolab\//] as (string | RegExp)[],
    esbuildPlugins: [runtimeShimPlugin as never],
  },
]);
