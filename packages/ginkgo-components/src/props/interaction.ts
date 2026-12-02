/**
 * interaction 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";

/** AnalyticsFilterBar：组件描述（进 Prompt 组件文档） */
export const analyticsFilterBarDescription =
  "交互式筛选控件。声明模式（推荐）：传 filterField {sourceId, field, table} 后选项从数据源字段去重值拉取，选择即联动刷新同页 SpecChart（零 LLM）；演示模式（不传 filterField）：三控件表单 + 提交触发 AI 重新计算";

/** AnalyticsFilterBar：props（声明顺序 = DSL 位置参数顺序） */
export const analyticsFilterBarProps = z.object({
  title: z.string().optional().describe("表单标题"),
  defaultChannel: z.string().optional().describe("默认选中的渠道（演示模式）"),
  defaultMetric: z.string().optional().describe("默认选中的指标维度（演示模式）"),
  filterField: z
    .object({
      sourceId: z.string().describe("数据源 id（当前激活源）"),
      field: z.string().describe("筛选字段名（需为同页 SpecChart 的维度/过滤字段）"),
      table: z.string().describe("数据表名"),
      label: z.string().optional().describe("展示名（缺省 = field）"),
    })
    .optional()
    .describe("声明模式开关：提供后渲染数据驱动下拉并与 SpecChart 联动"),
  filterName: z.string().optional().describe("$filter.<name> 写入键名（缺省 = filterField.field）"),
  });

/** ActionButton：组件描述（进 Prompt 组件文档） */
export const actionButtonDescription =
  "交互动作按钮，支持触发客户端本地工具执行 (Run)、修改状态 (Set) 或向 Agent 发送提示词 (ToAssistant)";

/** ActionButton：props（声明顺序 = DSL 位置参数顺序） */
export const actionButtonProps = z.object({
  label: z.string().describe("按钮文案"),
  variant: z.enum(["primary", "secondary", "outline", "success", "danger"]).optional().describe("按钮样式主题"),
  icon: z.enum(["play", "download", "copy", "link", "zap"]).optional().describe("图标类型"),
  prompt: z.string().optional().describe("点击后向 AI 发送的分析提问"),
  action: z.any().optional().describe("结构化动作流配置"),
  });

/** ReactiveSimulator：组件描述（进 Prompt 组件文档） */
export const reactiveSimulatorDescription =
  "响应式预算模拟与本地实时试算器，集成响应式状态绑定、表单约束校验与客户端一键导出";

/** ReactiveSimulator：props（声明顺序 = DSL 位置参数顺序） */
export const reactiveSimulatorProps = z.object({
  title: z.string().optional().describe("试算器标题"),
  defaultBudget: z.number().optional().describe("默认模拟预算金额"),
  channelName: z.string().optional().describe("聚焦分析渠道"),
  currentCac: z.number().optional().describe("基准获客成本 CAC"),
  cvrRate: z.number().optional().describe("预估转化率"),
  });

/** PlanReviewCard：组件描述（进 Prompt 组件文档） */
export const planReviewCardDescription =
  "分析规划确认卡（Plan-first 规划阶段专用）：复述问题 + 数据基础徽标 + 分步思路（含图表选型）+ 澄清问题选项，用户点选后一键确认触发执行；仅用于规划轮次，不要在执行轮次产出";

/** PlanReviewCard：props（声明顺序 = DSL 位置参数顺序） */
export const planReviewCardProps = z.object({
  title: z.string().describe("规划标题，如：渠道 CAC 分析思路确认"),
  question: z.string().optional().describe("对用户原始问题的复述"),
  sources: z.array(z.string()).optional().describe("数据基础徽标：源/表/字段或已验证的采样结论"),
  steps: z
    .array(
      z.object({
        title: z.string().describe("步骤标题"),
        detail: z.string().optional().describe("步骤说明"),
        chart: z.string().optional().describe("该步骤计划使用的可视化组件，如 FunnelChart / ReportLayout + MetricCard"),
      })
    )
    .min(1)
    .describe("有序分析步骤"),
  clarifications: z
    .array(
      z.object({
        question: z.string().describe("澄清问题"),
        options: z.array(z.string()).optional().describe("可选答案，渲染为可点选 chips"),
        default: z.string().optional().describe("默认假设：用户未选择时按此执行"),
      })
    )
    .optional()
    .describe("不明确的点；每题必须带 options 或 default"),
  confirmLabel: z.string().optional().describe("确认按钮文案，默认「按此思路开始分析」"),
  methods: z
    .array(z.string())
    .optional()
    .describe("本规划采用的方法卡 id 列表（如 ['pareto','trend']，1-2 个）；服务端据此注入方法详情，必须与标题/步骤中出现的方法一致"),
  });
