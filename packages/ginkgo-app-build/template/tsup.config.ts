import { defineConfig } from "tsup";
import { serverInstallBuild, clientRuntimeBuild } from "@ginkgolab/app-build/presets";

/**
 * Ginkgo 应用双入口构建（@ginkgolab/app-build 预设）：
 * - dist/install.js：安装根出口（宿主经它加载应用）
 * - dist/client-runtime.global.js：客户端 IIFE（manifest.clientEntry 指向它）
 *
 * 本地开发：`pnpm dev`（watch）+ `ginkgo dev ./本目录` —— 产物变化平台自动重启。
 */
export default defineConfig([
  serverInstallBuild({ entry: { install: "src/install.ts" }, dts: false }),
  clientRuntimeBuild({ entry: { "client-runtime": "src/clientRuntime.tsx" } }),
]);
