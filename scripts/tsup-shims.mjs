/**
 * 插件 IIFE 运行时 shim 插件（仓库内薄壳）。
 *
 * 唯一实现已收敛到 `@ginkgolab/app-build`（packages/ginkgo-app-build）——
 * shim 源文件与插件同包分发，供官方应用（仓库内）与外仓应用共用同一份。
 * 本文件仅为仓库内应用的既有导入路径（`../../../scripts/tsup-shims.mjs`）
 * 保持稳定；外仓应用请直接 `import { createRuntimeShimPlugin } from "@ginkgolab/app-build"`。
 */
export { createRuntimeShimPlugin } from "../packages/ginkgo-app-build/index.mjs";
