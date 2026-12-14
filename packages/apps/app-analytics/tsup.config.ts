import path from "node:path";
import fs from "node:fs/promises";
import { defineConfig } from "tsup";
import { createRuntimeShimPlugin } from "../../../scripts/tsup-shims.mjs";

/**
 * 构建配置（2026-12 单一应用模型迁移 Phase 2，app-ppt 同款 serverEntry 模式）。
 *
 * 分组语义：
 *   - definition / client：workspace 发布链形态——@ginkgolab/* 依赖已发布，
 *     保持 external（react 系显式列出，依赖项由 tsup 对 package.json
 *     dependencies 的自动 external 兜底）；banner "use client"。
 *   - server / isomorphic / manifestMeta / install：安装形态例外——
 *     @ginkgolab/* 与 zod/ai 全部内联，产物自包含（plugins 安装树曾因缺依赖包
 *     载入失败，docs/single-app-model-plan.md §3.1 Tier 2 规则）。内联依赖的
 *     CJS 传递链（cross-spawn 等）由入口级 createRequire banner 解锁——
 *     **banner 与 noExternal 必须成对存在**，拆掉 banner 会触发
 *     "Dynamic require of ... is not supported"（2026-12 实测）。
 *   - client-runtime：插件 IIFE（__GINKGO_PLUGIN__），react 系走宿主运行时
 *     shim，其余依赖内联为单文件（含 analyticsLibrary 与 recharts——浏览器端
 *     自包含，不依赖消费方依赖树）。
 *
 * 数据库/文件驱动（pg、mysql2、@duckdb/node-api、exceljs、@clickhouse/client）
 * 保持 external（Tier 3 已发布三方库，消费方依赖树正常安装；@duckdb 含原生
 * 绑定绝不可内联），由 package.json dependencies 声明 + 显式列表双保险。
 */
const external = [
  "react",
  "react-dom",
  "lucide-react",
  "radix-ui",
  "@openuidev/lang-core",
  "@openuidev/react-lang",
  // node:sqlite 必须显式 external：esbuild 会把内联源码里的静态
  // `import ... from "node:sqlite"` 改写成裸 "sqlite"，运行时报
  // Cannot find package 'sqlite'（ginkgo-datasources tsup 同款已知坑）
  "node:sqlite",
  /^recharts(\/.*)?$/,
  /^@duckdb\/.*/,
  /^mysql2(\/.*)?$/,
  /^pg(\/.*)?$/,
  "exceljs",
  "@clickhouse/client",
];

/**
 * 发布产物修正（ginkgo-datasources 同款已知坑）：esbuild 会把内联源码里的静态
 * `import ... from "node:sqlite"` 改写成裸 `"sqlite"`（显式 external 也拦不住
 * ——2026-12 实测），消费方运行时报 `Cannot find package 'sqlite'`。
 *
 * 为什么在产物级修而不是改源码：源码改写（createRequire / 拼 specifier）会让
 * Next 编译期分析报错；仓库内构建是源码直编，产物级替换两条构建链各走各的。
 * 多入口版：扫描 dist 全部 ESM 产物逐个替换；server 入口必然装配 datasources
 * sqlite 方言，修正后仍无 node:sqlite 即抛错（esbuild 行为变化不静默产出坏包）。
 */
async function fixNodeSqliteSpecifiers(): Promise<void> {
  const distDir = path.resolve("dist");
  let patched = 0;
  for (const file of await fs.readdir(distDir)) {
    if (!file.endsWith(".js")) continue;
    const target = path.join(distDir, file);
    const content = await fs.readFile(target, "utf-8");
    if (!content.includes('from "sqlite"')) continue;
    await fs.writeFile(target, content.replaceAll('from "sqlite"', 'from "node:sqlite"'), "utf-8");
    patched++;
  }
  // 硬断言（批次 C+ 后）：datasources 已外部化——server 入口必须含对它的裸 require
  //（运行期由 CLI runtime 镜像供给）；若因 esbuild 行为变化消失，说明 server 入口
  // 的 datasources 装配断了，必须查明而不是静默产出坏包。
  const server = await fs.readFile(path.join(distDir, "server.js"), "utf-8").catch(() => "");
  if (!server.includes('"@ginkgolab/datasources"')) {
    throw new Error(
      "[tsup] server.js 未引用 @ginkgolab/datasources——datasources 外部化后应出现裸 require；" +
        "若 esbuild 行为变化，请核对本函数是否仍需要"
    );
  }
  // 产物内的裸 "sqlite" specifier 修正仍然保留（防御性：datasources 外部后本产物
  // 一般不再含内联 sqlite 方言，修正退化为无操作）。
  if (server.includes('from "sqlite"')) {
    throw new Error(
      "[tsup] server.js 仍含裸 sqlite specifier——消费方运行时会找不到该包"
    );
  }
  // 零修正且 server 已正确 = esbuild 已原生产出 node:sqlite：属于**成功**，
  // 不再视为配置失效（旧实现在此抛错，方向反了：上游修好时构建反而失败）。
  if (patched === 0) {
    console.log("[tsup] 产物的 sqlite specifier 已由 esbuild 正确产出，无需修正");
  }
}

/**
 * 服务端/安装入口通用项（app-ppt 同款）：
 *   - external：react 系（服务端面不消费，防御性列出）+ 数据库/文件驱动
 *   - noExternal：/^@ginkgolab\//（程序化规则——workspace 包一律内联，不依赖
 *     plugins 快照完整性；新增 workspace 依赖零配置生效）+ zod（消费方依赖树
 *     漂移免疫）+ ai（datasources/harness-core 链的传递依赖）
 *   - banner：ESM 产物注入 createRequire——被内联 CJS 链的 builtin/external
 *     require 走真实解析而非抛错
 */
const serverEntry = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  platform: "node" as const,
  target: "node22" as const,
  external,
  noExternal: ["@ginkgolab/app-sdk", "@ginkgolab/chart-spec", "@ginkgolab/models", "@ginkgolab/components"] as (string | RegExp)[],
  banner: {
    js: "import { createRequire as __ginkgoCreateRequire } from 'node:module';\nconst require = __ginkgoCreateRequire(import.meta.url);",
  },
  // 只对含 sqlite 方言的本组入口生效；其它组无副作用
  onSuccess: fixNodeSqliteSpecifiers,
};

/**
 * 插件运行时 shim：把 react / react/jsx-runtime / @openuidev/react-lang 改写
 * 到读取 window.__GINKGO_RUNTIME__ 的本地 shim——插件 IIFE 与宿主共用同一
 * React 实例（否则 hooks 报 Invalid hook call），UI 运行时同理由宿主提供
 * （app-ppt 已验证模式）。
 */
const runtimeShimPlugin = createRuntimeShimPlugin(import.meta.dirname);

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
    external,
    banner: {
      js: '"use client";',
    },
  },
  {
    // 服务端安全入口（server / isomorphic / manifestMeta / install）：
    // **不加** "use client"。install 是 npm 安装根出口（宿主从 plugins 目录
    // resolve 裸包名加载）。
    entry: {
      server: "src/server/index.ts",
      isomorphic: "src/isomorphic/index.ts",
      dashboardCapture: "src/isomorphic/dashboardCapture.ts",
      manifestMeta: "src/manifestMeta.ts",
      install: "src/install.ts",
    },
    ...serverEntry,
  },
  {
    // 客户端插槽组件入口（第三方应用形态）：IIFE + 约定全局名，
    // react 走宿主运行时 shim，其余依赖内联为单文件。
    entry: {
      "client-runtime": "src/clientRuntime.ts",
    },
    format: ["iife"],
    globalName: "__GINKGO_PLUGIN__",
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
