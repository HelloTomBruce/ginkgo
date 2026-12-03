import path from "node:path";
import { defineConfig } from "tsup";

/**
 * 发布构建（路线 B）：`@ginkgolab/*` 依赖链已发布，统一 external——不再内联。
 * pptxgenjs（编译器运行时依赖）保持 external，由消费方安装。
 *
 * ⚠ zod 不在此列（三面构建全部内联）：插件运行环境的依赖树可能与清单漂移
 * （如消费方装有 zod@3），external 会在运行时解析到旧版，产出 Zod 3 schema，
 * 被 openui 的 assertV4Schema 拒载（OpenUI 要求 Zod 4）。内联后产物自包含，
 * schema 一律由构建期锁定的 zod@4 构造，对消费方依赖树免疫。
 */
const external = [/^@ginkgo\//, "react", "react-dom", "lucide-react", "pptxgenjs", "sharp"];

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
    // tsup 默认把 dependencies 自动 external——zod 必须强制内联（见 external 注释）
    noExternal: ["zod"],
    banner: {
      js: '"use client";',
    },
  },
  {
    // 服务端安全入口（server / manifestMeta / install）：**不加** "use client"
    // install 是 npm 安装根出口（宿主从 plugins 目录 resolve 裸包名加载）
    entry: {
      server: "src/server/index.ts",
      manifestMeta: "src/manifestMeta.ts",
      install: "src/install.ts",
    },
    format: ["esm"],
    dts: true,
    splitting: false,
    target: "es2022",
    external,
    // 同上：zod 内联，schema 构造不依赖消费方依赖树里的 zod 版本
    noExternal: ["zod"],
  },
  {
    // 客户端插槽组件入口（第三方应用形态）：IIFE + 约定全局名，
    // react 走宿主运行时 shim，其余依赖内联为单文件。
    entry: {
      "client-runtime": "src/clientRuntime.ts",
    },
    format: ["iife"],
    globalName: "__GINKGO_PLUGIN__",
    platform: "browser",
    target: "es2022",
    splitting: false,
    dts: false,
    minify: false,
    esbuildPlugins: [runtimeShimPlugin as never],
  },
]);
