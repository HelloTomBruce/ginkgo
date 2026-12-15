/**
 * analytics isomorphic 层薄壳（域下沉后唯一事实来源在
 * @ginkgolab/components/dashboard）——包内消费面（dashboardStore/物化/重放/
 * httpRoutes 经 `@ginkgolab/app-analytics/isomorphic` 自名引用）保持不变。
 *
 * 注意：dashboardCapture 经 "./dashboardCapture" 子出口薄壳再导出
 * （@ginkgolab/components/dashboard-capture），独立子出口约束不变。
 */
export * from "@ginkgolab/components/dashboard";
