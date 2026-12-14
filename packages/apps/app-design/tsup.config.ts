import { defineConfig } from "tsup";

/**
 * 构建配置（2026-12 单一应用模型迁移 Phase 1，app-ppt 同款 serverEntry 模式）。
 *
 * 分组语义：
 *   - definition / client：workspace 发布链形态——@ginkgolab/* 依赖已发布，
 *     保持 external（react 系显式列出，依赖项由 tsup 对 package.json
 *     dependencies 的自动 external 兜底）；banner "use client"。
 *   - server / manifestMeta / install：安装形态例外——@ginkgolab/* 与 zod
 *     全部内联，产物自包含（plugins 安装树曾因缺依赖包载入失败，
 *     docs/single-app-model-plan.md §3.1 Tier 2 规则）。内联依赖的 CJS
 *     传递链（cross-spawn 等）由入口级 createRequire banner 解锁——
 *     **banner 与 noExternal 必须成对存在**，拆掉 banner 会触发
 *     "Dynamic require of ... is not supported"（2026-12 实测）。
 *     旧策略（全 external）的注释理由「内联体积翻倍」针对的是全量内联；
 *     安装形态是一次性成本，可接受（方案 §9 风险登记册）。
 */
const external = ["react", "react-dom", "lucide-react"];

/**
 * 服务端/安装入口通用项（app-ppt 同款）：
 *   - external：react 系（服务端面不消费，防御性列出）
 *   - noExternal：/^@ginkgolab\//（程序化规则——workspace 包一律内联，不依赖
 *     plugins 快照完整性；新增 workspace 依赖零配置生效）+ zod（消费方依赖树
 *     漂移免疫）
 *   - banner：ESM 产物注入 createRequire——被内联 CJS 链的 builtin/external
 *     require 走真实解析而非抛错
 */
const serverEntry = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  target: "es2022" as const,
  external,
  noExternal: ["@ginkgolab/app-sdk", "@ginkgolab/chart-spec", "@ginkgolab/models"] as (string | RegExp)[],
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
  },
]);
