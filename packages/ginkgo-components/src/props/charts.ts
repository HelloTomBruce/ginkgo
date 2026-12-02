/**
 * charts 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";
import { ChartSpecSchema } from "@ginkgolab/chart-spec";

/** AnalyticsChart：组件描述（进 Prompt 组件文档） */
export const analyticsChartDescription =
  "多维数据可视化图表，支持折线图(line)、柱状图(bar)、面积图(area)和饼图(pie)";

/** AnalyticsChart：props（声明顺序 = DSL 位置参数顺序） */
export const analyticsChartProps = z.object({
  type: z.enum(["line", "bar", "area", "pie"]).describe("图表类型"),
  title: z.string().optional().describe("图表标题"),
  description: z.string().optional().describe("图表副标题或说明"),
  xAxisKey: z.string().optional().default("name").describe("X轴对应的数据键名"),
  data: z.array(z.record(z.string(), z.any())).describe("结构化图表数据数组"),
  series: z.array(
    z.object({
      key: z.string().describe("对应数据对象中的字段名"),
      label: z.string().optional().describe("显示标签"),
      color: z.string().optional().describe("颜色代码"),
    })
  ).optional().describe("数据序列配置"),
  height: z.number().optional().describe("图表容器高度（像素）"),
  queryId: z.string().optional().describe("数据查询绑定 ID"),
  });

/** SpecChart：组件描述（进 Prompt 组件文档） */
export const specChartDescription =
  "语义声明图表：不直接给渲染数据，而是声明 ChartSpec（维度 dims×指标 meas×过滤 filters×图形类型 chartType），系统按声明物化数据并可零 LLM 刷新；改 spec.chartType 可换图不换数据。报表统计场景优先用本组件";

/** SpecChart：props（声明顺序 = DSL 位置参数顺序） */
export const specChartProps = z.object({
  title: z.string().optional().describe("图表标题（缺省用 spec.title）"),
  spec: ChartSpecSchema.describe(
    "ChartSpec 声明对象：dims(维度数组)/meas(指标数组+聚合)/chartType(图形) 必填；filters/sort/limit/style 可选；sourceId 填当前激活数据源 id"
  ),
  table: z.string().optional().describe("数据表名（刷新物化用，describe_table 可见的表）"),
  data: z
    .array(z.record(z.string(), z.any()))
    .optional()
    .describe("物化行数组（生成期由取数结果填充；不要凭空编造数据行）"),
  height: z.number().optional().describe("图表高度（像素）"),
  });

/** ComboChart：组件描述（进 Prompt 组件文档） */
export const comboChartDescription =
  "双轴量率复合图：支持柱状图（绝对量，归属左Y轴）与折线图（比率/均值，归属右Y轴）同屏展示，适用于既要看总量又要看转化率或同比的复合场景";

/** ComboChart：props（声明顺序 = DSL 位置参数顺序） */
export const comboChartProps = z.object({
  title: z.string().optional().describe("图表标题"),
  description: z.string().optional().describe("图表副标题或口径说明"),
  xAxisKey: z.string().optional().default("name").describe("X轴对应的数据键名"),
  data: z.array(z.record(z.string(), z.any())).describe("结构化图表数据数组"),
  series: z
    .array(
      z.object({
        key: z.string().describe("对应数据对象中的字段名"),
        label: z.string().optional().describe("显示标签"),
        type: z.enum(["bar", "line"]).describe("图形类型：bar 为柱状图，line 为折线图"),
        yAxis: z
          .enum(["left", "right"])
          .optional()
          .describe("所归属的 Y 轴（bar 默认 left，line 默认 right）"),
        unit: z.string().optional().describe("单位，如 '%' 或 '万'"),
      })
    )
    .describe("系列配置列表"),
  height: z.number().optional().describe("高度（像素）"),
  leftAxisUnit: z.string().optional().describe("左 Y 轴单位"),
  rightAxisUnit: z.string().optional().describe("右 Y 轴单位"),
  });

/** FunnelChart：组件描述（进 Prompt 组件文档） */
export const funnelChartDescription =
  "业务转化旅程与流失漏斗图，用于获客流程、商机跟进与留存各阶段流失率分析";

/** FunnelChart：props（声明顺序 = DSL 位置参数顺序） */
export const funnelChartProps = z.object({
  title: z.string().optional().describe("漏斗图标题"),
  description: z.string().optional().describe("说明描述"),
  stages: z.array(
    z.object({
      name: z.string().describe("阶段名称"),
      value: z.number().describe("该阶段数值量"),
      conversion: z.string().optional().describe("转化率说明"),
      subtext: z.string().optional().describe("补充说明"),
    })
  ).describe("漏斗阶段序列"),
  unit: z.string().optional().describe("数值单位"),
  });

/** RadarChart：组件描述（进 Prompt 组件文档） */
export const radarChartDescription =
  "多维能力与指标画像雷达图，用于销售代表综合胜任力、代码仓库质量多维体检与对比";

/** RadarChart：props（声明顺序 = DSL 位置参数顺序） */
export const radarChartProps = z.object({
  title: z.string().optional().describe("雷达图标题"),
  description: z.string().optional().describe("图表说明"),
  data: z.array(z.record(z.string(), z.any())).describe("结构化极坐标数据数组"),
  angleKey: z.string().optional().default("metric").describe("极坐标维度键名"),
  series: z.array(
    z.object({
      key: z.string().describe("对应数据字段名"),
      name: z.string().optional().describe("系列名称"),
      color: z.string().optional().describe("颜色代码"),
    })
  ).optional().describe("系列配置"),
  height: z.number().optional().describe("高度"),
  });

/** ContributionHeatmap：组件描述（进 Prompt 组件文档） */
export const contributionHeatmapDescription =
  "活跃度与密度热力图，用于研发团队 Commit 活跃度分布、时段流量或高频获客密度分析";

/** ContributionHeatmap：props（声明顺序 = DSL 位置参数顺序） */
export const contributionHeatmapProps = z.object({
  title: z.string().optional().describe("热力图标题"),
  description: z.string().optional().describe("说明描述"),
  data: z.array(
    z.object({
      date: z.string().optional().describe("日期"),
      day: z.string().optional().describe("星期"),
      count: z.number().describe("频次数值"),
      label: z.string().optional().describe("悬浮标签"),
    })
  ).describe("热力分布数据点"),
  color: z.enum(["green", "blue", "purple"]).optional().describe("色系主题"),
  });
