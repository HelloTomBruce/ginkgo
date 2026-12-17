/**
 * 查询行提取与组件行属性映射（纯 isomorphic）。
 *
 * extractQueryRows 的协议级解析唯一事实来源已上移 L0（@ginkgolab/app-sdk）——
 * 工具结果 → 行数组的形状归一是工具结果协议（与 toolFailure 同域），
 * 不再经数据源能力包转手（能力间互不 import）。本文件只保留**看板组件域**的
 * 行属性映射（组件类型 → 行数组 prop 名），两者在刷新端（server-only）配合使用。
 */

export { extractQueryRows } from "@ginkgolab/app-sdk";

/** 持行数组的组件属性：组件类型 → 行数组所在 prop 名（捕获与刷新回填共用） */
export const ROW_PROP_BY_TYPE: Record<string, string> = {
  DataTable: "data",
  AnalyticsChart: "data",
  SpecChart: "data",
  RadarChart: "data",
  ContributionHeatmap: "data",
  FunnelChart: "stages",
  ActivityTimeline: "items",
  ActionPlanCard: "actions",
};

/** 查询行提取（刷新重放复用）：组件类型对应行数组 prop 名，未知类型返回 undefined */
export function rowPropFor(typeName: string): string | undefined {
  return ROW_PROP_BY_TYPE[typeName];
}
