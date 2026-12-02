/**
 * insight 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";

/** InsightBox：组件描述（进 Prompt 组件文档） */
export const insightBoxDescription =
  "高亮展示关键分析结论、行动建议或异常警报";

/** InsightBox：props（声明顺序 = DSL 位置参数顺序） */
export const insightBoxProps = z.object({
  type: z.enum(["tip", "info", "warning", "success"]).optional().describe("提示框类型"),
  title: z.string().optional().describe("提示标题"),
  content: z.string().describe("提示详细内容与分析洞察"),
  });

/** ActionPlanCard：组件描述（进 Prompt 组件文档） */
export const actionPlanCardDescription =
  "大模型归因后给出的具体落地措施与优化行动清单，支持交互式点击触发进一步深度拆解";

/** ActionPlanCard：props（声明顺序 = DSL 位置参数顺序） */
export const actionPlanCardProps = z.object({
  title: z.string().optional().describe("行动建议清单标题"),
  description: z.string().optional().describe("行动清单背景说明"),
  actions: z.array(
    z.object({
      title: z.string().describe("具体执行措施描述"),
      priority: z.enum(["high", "medium", "low"]).optional().describe("优先级：high 高优, medium 中优, low 日常"),
      impact: z.string().optional().describe("预期收益"),
      owner: z.string().optional().describe("建议责任人"),
      status: z.enum(["todo", "in_progress", "done"]).optional().describe("状态"),
    })
  ).describe("行动建议项列表"),
  });

/** ActivityTimeline：组件描述（进 Prompt 组件文档） */
export const activityTimelineDescription =
  "垂直事件时间线，用于展示 GitLab Merge Request 合并历史、版本发版里程碑或业务事件流";

/** ActivityTimeline：props（声明顺序 = DSL 位置参数顺序） */
export const activityTimelineProps = z.object({
  title: z.string().optional().describe("时间线标题"),
  description: z.string().optional().describe("说明描述"),
  items: z.array(
    z.object({
      time: z.string().describe("发生时间或日期"),
      title: z.string().describe("事件主标题"),
      desc: z.string().optional().describe("详细描述"),
      status: z.enum(["success", "warning", "error", "info"]).optional().describe("节点状态"),
      author: z.string().optional().describe("关联人员或作者"),
      tag: z.string().optional().describe("分支或版本标签"),
    })
  ).describe("时间线事件列表"),
  });
