/**
 * @openuidev/react-lang 运行时 shim（构建期将 `@openuidev/react-lang` 解析到此文件）。
 *
 * 与 react shim 同理：插件不自带这份 UI 运行时——宿主已在
 * window.__GINKGO_RUNTIME__ 暴露同一实例。复用宿主实现避免插件 bundle
 * 重复内联（体积从 ~2MB 降到仅组件代码），也保证解析器/渲染器同源。
 *
 * 符号面 = analytics 客户端 + @ginkgolab/components 全部 react-lang 消费的并集
 * （Renderer / createLibrary / createParser / defineComponent /
 * useSetFieldValue / useTriggerAction）。新增消费符号时宿主
 * clientRuntimeBridge 与本 shim 必须双端同步补出口（G2a 模式，缺一端 IIFE
 * 构建即失败，不会静默漂移）。
 */
const rt = (globalThis as unknown as {
  __GINKGO_RUNTIME__?: {
    createLibrary?: unknown;
    createParser?: unknown;
    defineComponent?: unknown;
    Renderer?: unknown;
    useTriggerAction?: unknown;
    useSetFieldValue?: unknown;
  };
}).__GINKGO_RUNTIME__;

if (!rt?.createLibrary || !rt?.defineComponent || !rt?.Renderer) {
  throw new Error(
    "[ginkgo-plugin] 宿主运行时缺失：window.__GINKGO_RUNTIME__.{createLibrary,defineComponent,Renderer}"
  );
}

export const createLibrary = rt.createLibrary as (...args: never[]) => unknown;
/**
 * UiSpec DSL 解析器（可选读取）：analytics 活看板捕获（captureDashboardQueries）
 * 用。旧宿主未暴露时为 undefined——消费方在调用点容错（捕获降级为纯快照），
 * 不做模块级硬校验（否则旧宿主下整份插件 IIFE 载入失败）。
 */
export const createParser = rt.createParser as
  | ((...args: never[]) => unknown)
  | undefined;
export const defineComponent = rt.defineComponent as never;
export const Renderer = rt.Renderer as never;

/**
 * 渲染动作触发器：仅 Renderer 上下文内有值（宿主运行时同源注入）。
 * 这三个能力是后加的（宿主 2026-12 才暴露）：缺失即 IIFE 载入失败（宽进严出），
 * 不做静默降级；宿主与插件的兼容由 clientAbi / engines 兼容门约束，不依赖版本号锁步。
 */
export const useTriggerAction = rt.useTriggerAction as never;

/**
 * 字段值直改 hooks：插件侧筛选联动控件（AnalyticsFilterBar）用。
 * 同上可选读取——旧宿主未暴露时相关控件降级（宽进严出）。
 */
export const useSetFieldValue = rt.useSetFieldValue as never;
