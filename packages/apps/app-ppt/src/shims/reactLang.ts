/**
 * @openuidev/react-lang 运行时 shim（构建期将 `@openuidev/react-lang` 解析到此文件）。
 *
 * 与 react shim 同理：插件不自带这份 UI 运行时——宿主已在
 * window.__GINKGO_RUNTIME__ 暴露同一实例。复用宿主实现避免插件 bundle
 * 重复内联（体积从 ~2MB 降到仅组件代码），也保证解析器/渲染器同源。
 */
const rt = (globalThis as unknown as {
  __GINKGO_RUNTIME__?: { createLibrary?: unknown; defineComponent?: unknown };
}).__GINKGO_RUNTIME__;

if (!rt?.createLibrary || !rt?.defineComponent) {
  throw new Error(
    "[ginkgo-plugin] 宿主运行时缺失：window.__GINKGO_RUNTIME__.{createLibrary,defineComponent}"
  );
}

export const createLibrary = rt.createLibrary as (...args: never[]) => unknown;
export const defineComponent = rt.defineComponent as never;
