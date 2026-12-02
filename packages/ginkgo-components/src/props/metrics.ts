/**
 * metrics 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";

/** MetricCard：组件描述（进 Prompt 组件文档） */
export const metricCardDescription =
  "展示单个核心数据指标（KPI）、变化幅度及趋势徽章，支持可选 sparkline 迷你走势图";

/** MetricCard：props（声明顺序 = DSL 位置参数顺序） */
export const metricCardProps = z.object({
  title: z.string().describe("指标卡片标题"),
  value: z.union([z.string(), z.number()]).describe("指标核心数值"),
  change: z.string().optional().describe("环比或同比变化率"),
  trend: z.enum(["up", "down", "neutral"]).optional().describe("趋势方向"),
  subtext: z.string().optional().describe("补充说明文本"),
  sparkline: z.array(z.number()).optional().describe("迷你走势图数值数组，如近7天数据"),
  });

/** GaugeProgress：组件描述（进 Prompt 组件文档） */
export const gaugeProgressDescription =
  "目标达成度与核心进度条组件，用于展示年度/季度 KPI、预算消耗进度与超额达成状况";

/** GaugeProgress：props（声明顺序 = DSL 位置参数顺序） */
export const gaugeProgressProps = z.object({
  title: z.string().optional().describe("目标指标标题"),
  description: z.string().optional().describe("副标题或周期说明"),
  current: z.union([z.number(), z.string()]).describe("当前实际完成数值"),
  target: z.union([z.number(), z.string()]).describe("预定目标数值"),
  unit: z.string().optional().describe("指标单位"),
  subtext: z.string().optional().describe("底部辅助说明"),
  });
