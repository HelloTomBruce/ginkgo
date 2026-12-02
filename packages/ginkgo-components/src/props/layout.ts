/**
 * layout 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";

/** Root：组件描述（进 Prompt 组件文档） */
export const rootDescription =
  "页面顶级布局容器";

/** Root：props（声明顺序 = DSL 位置参数顺序） */
export const rootProps = z.object({
  children: z.array(z.any()).describe("子组件列表"),
  });

/** ReportLayout：组件描述（进 Prompt 组件文档） */
export const reportLayoutDescription =
  "BI 报表布局模板：页头 + KPI 横排区 + 双列图表区 + 全宽明细区 + 结论区。适用于周期性综合复盘（经营/获客/迭代月报季报）；单一主题深钻时直接用 Root 平铺组件";

/** ReportLayout：props（声明顺序 = DSL 位置参数顺序） */
export const reportLayoutProps = z.object({
  title: z.string().describe("报表标题"),
  subtitle: z.string().optional().describe("周期或范围说明，如：2026 Q3 · 全渠道"),
  kpis: z.array(z.any()).optional().describe("KPI 横排区：直接传 MetricCard 数组（模板自动 4 列栅格，勿嵌套 MetricGrid）"),
  charts: z.array(z.any()).optional().describe("双列图表区：AnalyticsChart/FunnelChart/RadarChart/GaugeProgress 等数组"),
  detail: z.array(z.any()).optional().describe("全宽明细区：DataTable 数组"),
  insights: z.array(z.any()).optional().describe("结论区：InsightBox/ActionPlanCard 数组"),
  controls: z.any().optional().describe("全局控制区：AnalyticsFilterBar 等筛选组件"),
  });

/** FocusLayout：组件描述（进 Prompt 组件文档） */
export const focusLayoutDescription =
  "深钻归因布局模板：主图区（2/3 宽）+ 侧栏洞察（1/3 窄列）+ 底部明细。适用于单一主题的根因分析与归因（为什么 X 上升/下降）；多主题综合复盘用 ReportLayout";

/** FocusLayout：props（声明顺序 = DSL 位置参数顺序） */
export const focusLayoutProps = z.object({
  title: z.string().describe("深钻主题标题，如：为什么 Q3 CAC 上升"),
  subtitle: z.string().optional().describe("聚焦对象或范围说明"),
  main: z.array(z.any()).optional().describe("主分析区：核心趋势/对比图表数组（AnalyticsChart/FunnelChart/RadarChart）"),
  side: z.array(z.any()).optional().describe("侧栏洞察（1/3 窄列，仅放紧凑结论件）：InsightBox/GaugeProgress/单个 MetricCard 或 MetricGrid；ActionPlanCard/ActivityTimeline/DataTable 等内容密集组件须放 detail"),
  detail: z.array(z.any()).optional().describe("底部全宽明细区：DataTable 数组"),
  controls: z.any().optional().describe("全局控制区：AnalyticsFilterBar 等筛选组件"),
  });

/** ComparisonLayout：组件描述（进 Prompt 组件文档） */
export const comparisonLayoutDescription =
  "左右对比布局模板：带对比对象标签的双栏面板 + 底部结论区。适用于 A/B 测试、两个渠道/仓库/成员/版本间的横向对比；多主题综合复盘用 ReportLayout";

/** ComparisonLayout：props（声明顺序 = DSL 位置参数顺序） */
export const comparisonLayoutProps = z.object({
  title: z.string().describe("对比主题标题"),
  subtitle: z.string().optional().describe("对比范围或口径说明"),
  leftLabel: z.string().optional().describe("左栏对比对象名，如：TikTok Ads"),
  left: z.array(z.any()).optional().describe("左栏内容数组：MetricCard/AnalyticsChart 等"),
  rightLabel: z.string().optional().describe("右栏对比对象名，如：Google Ads"),
  right: z.array(z.any()).optional().describe("右栏内容数组"),
  verdict: z.array(z.any()).optional().describe("底部结论区：InsightBox 数组"),
  controls: z.any().optional().describe("全局控制区：AnalyticsFilterBar 等筛选组件"),
  });

/** MonitoringLayout：组件描述（进 Prompt 组件文档） */
export const monitoringLayoutDescription =
  "监控巡检与告警排查模板：包含健康状态指示、异动指标网格、异常日志/事件明细及应急处置建议，适用于系统稳定性复盘、流量异动告警排查";

/** MonitoringLayout：props（声明顺序 = DSL 位置参数顺序） */
export const monitoringLayoutProps = z.object({
  title: z.string().describe("巡检/告警主题标题"),
  subtitle: z.string().optional().describe("检测范围或周期说明"),
  status: z.enum(["normal", "warning", "critical"]).optional().describe("整体健康状态"),
  statusBanner: z.any().optional().describe("顶部状态横幅或核心警报摘要（如 InsightBox）"),
  controls: z.any().optional().describe("控制筛选区：AnalyticsFilterBar 等"),
  anomalies: z.array(z.any()).optional().describe("异动指标网格：MetricCard 数组"),
  details: z.any().optional().describe("异常明细区：DataTable 或 ActivityTimeline"),
  actions: z.array(z.any()).optional().describe("应急预案与处置建议：ActionPlanCard 或 ActionButton 数组"),
  });

/** CohortRetentionLayout：组件描述（进 Prompt 组件文档） */
export const cohortRetentionLayoutDescription =
  "留存与队列流转分析模板：包含核心留存指标（次留/7日留存）、队列矩阵、衰减曲线及归因结论，适用于用户增长、版本次日/长周期留存复盘";

/** CohortRetentionLayout：props（声明顺序 = DSL 位置参数顺序） */
export const cohortRetentionLayoutProps = z.object({
  title: z.string().describe("模板标题，如：用户全周期留存追踪"),
  subtitle: z.string().optional().describe("口径说明或周期"),
  controls: z.any().optional().describe("控制筛选区：AnalyticsFilterBar 等"),
  kpis: z.array(z.any()).optional().describe("留存核心指标：次留/7留/30留 MetricCard 数组"),
  heatmapMatrix: z.any().optional().describe("队列留存矩阵：DataTable 等组件"),
  decayTrend: z.any().optional().describe("留存衰减趋势走势图：AnalyticsChart 或 ComboChart"),
  verdict: z.array(z.any()).optional().describe("归因结论区：InsightBox 数组"),
  });

/** MetricGrid：组件描述（进 Prompt 组件文档） */
export const metricGridDescription =
  "并排布局多个 MetricCard 指标卡的栅格容器";

/** MetricGrid：props（声明顺序 = DSL 位置参数顺序） */
export const metricGridProps = z.object({
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional().describe("网格列数"),
  children: z.array(z.any()).describe("子组件列表"),
  });
