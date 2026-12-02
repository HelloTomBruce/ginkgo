/**
 * 组件 kit 的 **Schema 面**（服务端安全：无 React、无 JSX）。
 *
 * 每个定义只保留 `component: () => null`，props / description 全部引用
 * `src/props/*` 的单一事实来源——与 React 面同源，因此：
 *   改 props 或描述 → System Prompt 的组件文档、DSL AST 校验、浏览器渲染**同时**跟随。
 *
 * 用 `@openuidev/lang-core`（isomorphic 纯实现）而非 `react-lang`：后者会拖入 React，
 * 服务端组装 Prompt 时无法使用。
 *
 * ⚠️ 新增组件时：先在 `src/props/<域>.ts` 加 props/description，再在此加两行薄壳，
 *    并同步在该组件的 React 面 Def 引用同一份定义。
 */
import { defineComponent, createLibrary } from "@openuidev/lang-core";

import {
  rootProps,
  rootDescription,
  reportLayoutProps,
  reportLayoutDescription,
  focusLayoutProps,
  focusLayoutDescription,
  comparisonLayoutProps,
  comparisonLayoutDescription,
  monitoringLayoutProps,
  monitoringLayoutDescription,
  cohortRetentionLayoutProps,
  cohortRetentionLayoutDescription,
  metricGridProps,
  metricGridDescription,
} from "./props/layout";
import {
  analyticsChartProps,
  analyticsChartDescription,
  specChartProps,
  specChartDescription,
  comboChartProps,
  comboChartDescription,
  funnelChartProps,
  funnelChartDescription,
  radarChartProps,
  radarChartDescription,
  contributionHeatmapProps,
  contributionHeatmapDescription,
} from "./props/charts";
import {
  dataTableProps,
  dataTableDescription,
  rankingListProps,
  rankingListDescription,
} from "./props/data";
import {
  metricCardProps,
  metricCardDescription,
  gaugeProgressProps,
  gaugeProgressDescription,
} from "./props/metrics";
import {
  insightBoxProps,
  insightBoxDescription,
  actionPlanCardProps,
  actionPlanCardDescription,
  activityTimelineProps,
  activityTimelineDescription,
} from "./props/insight";
import {
  analyticsFilterBarProps,
  analyticsFilterBarDescription,
  actionButtonProps,
  actionButtonDescription,
  reactiveSimulatorProps,
  reactiveSimulatorDescription,
  planReviewCardProps,
  planReviewCardDescription,
} from "./props/interaction";

// ===== 各组件 Schema 面（props 引用 ./props/* 单一事实来源）=====

export const serverRoot = defineComponent({
  name: "Root",
  description: rootDescription,
  props: rootProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverReportLayout = defineComponent({
  name: "ReportLayout",
  description: reportLayoutDescription,
  props: reportLayoutProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverFocusLayout = defineComponent({
  name: "FocusLayout",
  description: focusLayoutDescription,
  props: focusLayoutProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverComparisonLayout = defineComponent({
  name: "ComparisonLayout",
  description: comparisonLayoutDescription,
  props: comparisonLayoutProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverMonitoringLayout = defineComponent({
  name: "MonitoringLayout",
  description: monitoringLayoutDescription,
  props: monitoringLayoutProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverCohortRetentionLayout = defineComponent({
  name: "CohortRetentionLayout",
  description: cohortRetentionLayoutDescription,
  props: cohortRetentionLayoutProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverMetricGrid = defineComponent({
  name: "MetricGrid",
  description: metricGridDescription,
  props: metricGridProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverAnalyticsChart = defineComponent({
  name: "AnalyticsChart",
  description: analyticsChartDescription,
  props: analyticsChartProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverSpecChart = defineComponent({
  name: "SpecChart",
  description: specChartDescription,
  props: specChartProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverComboChart = defineComponent({
  name: "ComboChart",
  description: comboChartDescription,
  props: comboChartProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverFunnelChart = defineComponent({
  name: "FunnelChart",
  description: funnelChartDescription,
  props: funnelChartProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverRadarChart = defineComponent({
  name: "RadarChart",
  description: radarChartDescription,
  props: radarChartProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverContributionHeatmap = defineComponent({
  name: "ContributionHeatmap",
  description: contributionHeatmapDescription,
  props: contributionHeatmapProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverDataTable = defineComponent({
  name: "DataTable",
  description: dataTableDescription,
  props: dataTableProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverRankingList = defineComponent({
  name: "RankingList",
  description: rankingListDescription,
  props: rankingListProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverMetricCard = defineComponent({
  name: "MetricCard",
  description: metricCardDescription,
  props: metricCardProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverGaugeProgress = defineComponent({
  name: "GaugeProgress",
  description: gaugeProgressDescription,
  props: gaugeProgressProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverInsightBox = defineComponent({
  name: "InsightBox",
  description: insightBoxDescription,
  props: insightBoxProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverActionPlanCard = defineComponent({
  name: "ActionPlanCard",
  description: actionPlanCardDescription,
  props: actionPlanCardProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverActivityTimeline = defineComponent({
  name: "ActivityTimeline",
  description: activityTimelineDescription,
  props: activityTimelineProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverAnalyticsFilterBar = defineComponent({
  name: "AnalyticsFilterBar",
  description: analyticsFilterBarDescription,
  props: analyticsFilterBarProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverActionButton = defineComponent({
  name: "ActionButton",
  description: actionButtonDescription,
  props: actionButtonProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverReactiveSimulator = defineComponent({
  name: "ReactiveSimulator",
  description: reactiveSimulatorDescription,
  props: reactiveSimulatorProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});
export const serverPlanReviewCard = defineComponent({
  name: "PlanReviewCard",
  description: planReviewCardDescription,
  props: planReviewCardProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

export const serverLibrary = createLibrary({
  components: [
    serverRoot,
    serverReportLayout,
    serverFocusLayout,
    serverComparisonLayout,
    serverMonitoringLayout,
    serverCohortRetentionLayout,
    serverMetricGrid,
    serverAnalyticsChart,
    serverSpecChart,
    serverComboChart,
    serverFunnelChart,
    serverRadarChart,
    serverContributionHeatmap,
    serverDataTable,
    serverRankingList,
    serverMetricCard,
    serverGaugeProgress,
    serverInsightBox,
    serverActionPlanCard,
    serverActivityTimeline,
    serverAnalyticsFilterBar,
    serverActionButton,
    serverReactiveSimulator,
    serverPlanReviewCard,
  ],
  root: "Root",
});
