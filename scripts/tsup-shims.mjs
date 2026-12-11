/**
 * 插件 IIFE 运行时 shim 的 esbuild 插件（构建期共享实现）。
 *
 * 为什么共享：三个应用（app-ppt / app-video / app-analytics）各抄一份插件，
 * 只差 alias 目录；shim 符号面必须与宿主 `clientRuntimeBridge` 同源，抄本必然
 * 漂移（历史：reactLang 三份已不同步）。shim 源文件本体也收敛在
 * `packages/apps/shims/`（见其 README）。
 *
 * 用法（应用 tsup.config.ts）：
 * ```ts
 * import { createRuntimeShimPlugin } from "../tsup-shims.mjs";
 * const runtimeShimPlugin = createRuntimeShimPlugin(import.meta.dirname);
 * ```
 */
import path from "node:path";

const SHIM_FILES = [
  { filter: /^react$/, file: "react.ts" },
  { filter: /^react\/jsx-runtime$/, file: "jsxRuntime.ts" },
  { filter: /^@openuidev\/react-lang$/, file: "reactLang.ts" },
];

/**
 * @param {string} fromDir 应用包目录（通常 `import.meta.dirname`）——
 *   shim 源文件在 `<repo>/packages/apps/shims`（本文件在 scripts/，由各应用 tsup 配置引用）
 */
export function createRuntimeShimPlugin(fromDir) {
  const shimsDir = path.resolve(fromDir, "../shims");
  return {
    name: "ginkgo-runtime-shims",
    setup(build) {
      for (const { filter, file } of SHIM_FILES) {
        build.onResolve({ filter }, () => ({ path: path.join(shimsDir, file) }));
      }
    },
  };
}
