/**
 * 看板 isomorphic 域（自 analytics 应用包下沉，L2 唯一事实来源）：
 * ```ginkgo 看板 DSL 的确定性变换/时间宏/取数行提取/快照导入导出/记录类型——
 * 渲染器（UiSpecRenderer/analyticsLibrary）与本域同包，DSL 变换跟着渲染走。
 *
 * 零 node 依赖、零 React 依赖：宿主收藏链路与 analytics 服务端（物化/重放）
 * 共用同一实现。
 *
 * 注意：dashboardCapture（活看板捕获，依赖 react-lang 解析器与组件库定义）
 * 单独经 "./dashboard-capture" 子出口导出——不得并入本出口，
 * 否则 server 路由链（dashboards → dashboardStore → 本出口）会把
 * React 客户端组件拉进服务端 bundle。
 */
export * from "./transforms";
export * from "./timeMacros";
export * from "./queryRows";
export * from "./dashboardSnapshot";
export * from "./dashboardTypes";
