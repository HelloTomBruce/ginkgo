/**
 * react 运行时 shim（构建期将 `react` 解析到此文件）。
 *
 * 插件 IIFE 不能自带 React——必须与宿主共用同一实例（否则 hooks 抛
 * "Invalid hook call"）。宿主在 window.__GINKGO_RUNTIME__ 暴露 { React, jsxRuntime }。
 */
const rt = (globalThis as unknown as {
  __GINKGO_RUNTIME__?: { React: Record<string, unknown> };
}).__GINKGO_RUNTIME__;

if (!rt?.React) {
  throw new Error("[ginkgo-plugin] 宿主运行时缺失：window.__GINKGO_RUNTIME__.React");
}

const R = rt.React;

export const createElement = R.createElement as (...args: never[]) => unknown;
export const Fragment = R.Fragment as unknown;
export const forwardRef = R.forwardRef as (...args: never[]) => unknown;
export const memo = R.memo as (...args: never[]) => unknown;
export const createContext = R.createContext as (...args: never[]) => unknown;
export const useContext = R.useContext as (...args: never[]) => unknown;
export const useState = R.useState as (...args: never[]) => unknown;
export const useEffect = R.useEffect as (...args: never[]) => unknown;
export const useLayoutEffect = R.useLayoutEffect as (...args: never[]) => unknown;
export const useMemo = R.useMemo as (...args: never[]) => unknown;
export const useCallback = R.useCallback as (...args: never[]) => unknown;
export const useRef = R.useRef as (...args: never[]) => unknown;
export const useReducer = R.useReducer as (...args: never[]) => unknown;
export const useId = R.useId as (...args: never[]) => unknown;
export const useTransition = R.useTransition as (...args: never[]) => unknown;
export const useSyncExternalStore = R.useSyncExternalStore as (...args: never[]) => unknown;
// React 18+ API：@openuidev/react-lang 等 UI 运行时依赖（宿主 React 实例提供）
export const useInsertionEffect = R.useInsertionEffect as (...args: never[]) => unknown;
export const useDeferredValue = R.useDeferredValue as (...args: never[]) => unknown;
export const useDebugValue = R.useDebugValue as (...args: never[]) => unknown;
export const useImperativeHandle = R.useImperativeHandle as (...args: never[]) => unknown;
export const useOptimistic = R.useOptimistic as (...args: never[]) => unknown;
export const Children = R.Children as unknown;
export const cloneElement = R.cloneElement as (...args: never[]) => unknown;
export const isValidElement = R.isValidElement as (...args: never[]) => unknown;
export const Component = R.Component as unknown;
export const PureComponent = R.PureComponent as unknown;

export default R;
