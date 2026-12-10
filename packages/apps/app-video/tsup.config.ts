import path from "node:path";
import { defineConfig } from "tsup";

/**
 * 发布构建（路线 B）：`@ginkgolab/*` 依赖链已发布，统一 external——不再内联。
 *
 * ⚠ zod 不在此列（全部内联）：插件运行环境的依赖树可能与清单漂移
 * （如消费方装有 zod@3），external 会在运行时解析到旧版。内联后产物自包含
 * （app-ppt 同款决策，详见其 tsup.config.ts 注释）。
 */
const external = [/^@ginkgolab\//, "react", "react-dom", "lucide-react"];

/**
 * 插件运行时 shim：把 react / react/jsx-runtime / @openuidev/react-lang 改写
 * 到读取 window.__GINKGO_RUNTIME__ 的本地 shim——插件 IIFE 与宿主共用同一
 * React 实例（否则 hooks 报 Invalid hook call），UI 运行时同理由宿主提供。
 */
const runtimeShimPlugin = {
  name: "ginkgo-runtime-shims",
  setup(build: {
    onResolve: (
      opts: { filter: RegExp },
      cb: (args: { path: string }) => { path: string } | undefined
    ) => void;
  }) {
    const shims = path.resolve(__dirname, "src/shims");
    build.onResolve({ filter: /^react$/ }, () => ({
      path: path.join(shims, "react.ts"),
    }));
    build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
      path: path.join(shims, "jsxRuntime.ts"),
    }));
    build.onResolve({ filter: /^@openuidev\/react-lang$/ }, () => ({
      path: path.join(shims, "reactLang.ts"),
    }));
  },
};

export default defineConfig([
  {
    // 服务端安全入口（install 是 npm 安装根出口，宿主从 plugins 目录
    // resolve 裸包名加载；exports 条件须含 "default"——安装器用 CJS
    // require.resolve 解析）。不加 "use client" banner。
    entry: {
      definition: "src/index.ts",
      server: "src/server/index.ts",
      manifestMeta: "src/manifestMeta.ts",
      install: "src/install.ts",
    },
    format: ["esm"],
    dts: true,
    splitting: false,
    target: "es2022",
    // 安装形态自包含（app-ppt 同款策略，2026-12）：@ginkgolab/* 全部内联——
    // plugins 安装树曾因缺依赖包载入失败（diagram 案例）；zod 内联防消费方
    // zod@3 漂移拒载。
    //
    // ⚠️ 内联的 CJS 传递链（cross-spawn 等）依赖入口级 createRequire banner
    // 解锁 builtin/external require——**banner 与 noExternal 必须成对存在**，
    // 拆掉 banner 会触发 "Dynamic require of ... is not supported"（实测）。
    external: ["react", "react-dom", "lucide-react"],
    noExternal: [/^@ginkgolab\//, "zod"],
    banner: {
      js: "import { createRequire as __ginkgoCreateRequire } from 'node:module';\nconst require = __ginkgoCreateRequire(import.meta.url);",
    },
  },
  {
    // 客户端插槽入口（IIFE + __GINKGO_PLUGIN__）：与 ppt 同款全内联——
    // react 走宿主运行时 shim，@openuidev/react-lang 与 @ginkgolab/components
    // 一并内联（浏览器端自包含，不依赖消费方依赖树）。
    entry: {
      "client-runtime": "src/clientRuntime.ts",
    },
    format: ["iife"],
    globalName: "__GINKGO_PLUGIN__",
    platform: "browser",
    target: "es2022",
    splitting: false,
    dts: false,
    minify: true,
    esbuildPlugins: [runtimeShimPlugin as never],
  },
]);

