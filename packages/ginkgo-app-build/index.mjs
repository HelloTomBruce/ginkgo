/**
 * 插件 IIFE 运行时 shim 的 esbuild 插件（@ginkgolab/app-build）。
 *
 * 为什么需要：npm 安装形态的应用客户端产物是 **IIFE**，`react` /
 * `react/jsx-runtime` / `@openuidev/react-lang` 三个模块必须改写为读取
 * `window.__GINKGO_RUNTIME__` 的本地实现——插件与宿主共用同一 React 实例
 * （否则 hooks 抛 "Invalid hook call"），UI 运行时同理由宿主提供。
 *
 * shim 符号面必须与宿主 `src/lib/apps/clientRuntimeBridge.ts` 严格同源；
 * 本包 `shims/` 是唯一事实来源（历史教训：ppt/video/analytics 三份副本
 * 的 reactLang 已不同步，2026-12 收敛）。
 *
 * 用法（应用 tsup.config.ts）：
 * ```ts
 * import { createRuntimeShimPlugin } from "@ginkgolab/app-build";
 * // 或经预设自动注入：import { clientRuntimeBuild } from "@ginkgolab/app-build/presets";
 * const runtimeShimPlugin = createRuntimeShimPlugin();
 * ```
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHIM_FILES = [
  { filter: /^react$/, file: "react.ts" },
  { filter: /^react\/jsx-runtime$/, file: "jsxRuntime.ts" },
  { filter: /^@openuidev\/react-lang$/, file: "reactLang.ts" },
];

// shim 源文件随包分发（files 含 shims/），相对本模块解析——
// 仓库内（workspace 源码直用）与 npm 安装形态同一行为
const SHIMS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "shims"
);

/**
 * 构造 runtime shim 插件（esbuild 兼容，tsup esbuildPlugins 直接可用）。
 *
 * @param {string} [deprecatedFromDir] 兼容旧签名（仓库内应用曾传
 *   `import.meta.dirname` 以定位共享 shims 目录）——现忽略；shim 相对本包解析。
 * @returns esbuild plugin
 */
export function createRuntimeShimPlugin(deprecatedFromDir) {
  if (deprecatedFromDir) {
    // 轻提示一次性即可（严格不抛错：旧配置不该因此构建失败）
    console.warn(
      "[app-build] createRuntimeShimPlugin(dir) 的 dir 参数已废弃：shim 相对 @ginkgolab/app-build 包解析，无需传参"
    );
  }
  return {
    name: "ginkgo-runtime-shims",
    setup(build) {
      for (const { filter, file } of SHIM_FILES) {
        build.onResolve({ filter }, () => ({ path: path.join(SHIMS_DIR, file) }));
      }
    },
  };
}
