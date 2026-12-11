/**
 * react/jsx-runtime shim（构建期将 `react/jsx-runtime` 解析到此文件）。
 * 与宿主共用同一 jsxRuntime 实例，保证元素结构与 reconciler 一致。
 */
const rt = (globalThis as unknown as {
  __GINKGO_RUNTIME__?: {
    jsxRuntime: { jsx: unknown; jsxs: unknown; Fragment: unknown };
    React: { Fragment: unknown };
  };
}).__GINKGO_RUNTIME__;

if (!rt?.jsxRuntime) {
  throw new Error("[ginkgo-plugin] 宿主运行时缺失：window.__GINKGO_RUNTIME__.jsxRuntime");
}

export const jsx = rt.jsxRuntime.jsx as (...args: never[]) => unknown;
export const jsxs = rt.jsxRuntime.jsxs as (...args: never[]) => unknown;
export const Fragment = rt.jsxRuntime.Fragment as unknown;
