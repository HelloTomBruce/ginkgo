import path from "node:path";
import { defineConfig } from "tsup";

/**
 * 发布构建（路线 B）：@ginkgolab/* 依赖链已发布。
 *
 * external 策略（2026-12 重写，替换永不再命中的死正则 /^@ginkgo\//）：
 *   - external 实际生效机制 = tsup 对 package.json dependencies 的自动 external
 *     + 下面的显式列表（react 系 / pptxgenjs / sharp）；
 *   - server/install 入口例外：@ginkgolab/* 与 ai 全部内联——install 产物必须
 *     自包含（plugins 安装树曾因缺 diagram 载入失败，2026-12 实测），
 *     内联依赖的 CJS 传递链由入口级 createRequire banner 解锁。
 */
const external = ["react", "react-dom", "lucide-react", "pptxgenjs", "sharp"];

/**
 * 插件运行时 shim：把 react / react/jsx-runtime 改写到读取
 * window.__GINKGO_RUNTIME__ 的本地 shim——插件 IIFE 与宿主共用同一 React
 * 实例（否则 hooks 报 Invalid hook call）。
 */
const runtimeShimPlugin = {
  name: "ginkgo-runtime-shims",
  setup(build: {
    onResolve: (
      opts: { filter: RegExp },
      cb: (args: { path: string }) => { path: string }
    ) => void;
  }) {
    const shims = path.resolve(__dirname, "src/shims");
    build.onResolve({ filter: /^react$/ }, () => ({
      path: path.join(shims, "react.ts"),
    }));
    build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
      path: path.join(shims, "jsxRuntime.ts"),
    }));
    // UI 运行时同理由宿主提供（createLibrary 经 window.__GINKGO_RUNTIME__）
    build.onResolve({ filter: /^@openuidev\/react-lang$/ }, () => ({
      path: path.join(shims, "reactLang.ts"),
    }));
  },
};

/**
 * 服务端/安装入口通用项：
 *   - external：宿主与 plugins 安装树均具备的运行时（react 系不进服务端面）
 *   - noExternal：/^@ginkgolab\//（程序化规则——workspace 包一律内联，
 *     不依赖 plugins 快照完整性；新增 workspace 依赖零配置生效）
 *     + zod（消费方依赖树漂移免疫）+ ai（diagram 的传递依赖）
 *   - banner：ESM 产物注入 createRequire——被内联 CJS 链（cross-spawn 等）
 *     的 builtin/external require 走真实解析而非抛错
 *     （2026-12 实测：无 banner 时触发 "Dynamic require of ... is not supported"）
 */
const serverEntry = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  target: "es2022" as const,
  external,
  noExternal: [/^@ginkgolab\//, "zod", "ai"] as (string | RegExp)[],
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
    external,
    noExternal: [/^@ginkgolab\//, "zod", "ai"],
    banner: {
      js: '"use client";',
    },
  },
  {
    // 服务端安全入口（server / manifestMeta / install）：**不加** "use client"
    // install 是 npm 安装根出口（宿主从 plugins 目录 resolve 裸包名加载）。
    // components/server（serverLibrary，Prompt 组件文档面）随本入口内联。
    entry: {
      server: "src/server/index.ts",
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
    esbuildPlugins: [runtimeShimPlugin as never],
  },
]);
