/**
 * data 类组件的 props / description 单一事实来源。
 *
 * React 面（组件文件）与 Schema 面（serverLibrary）共同引用本文件——
 * 改字段只需改一处，Prompt 组件文档、AST 校验与浏览器渲染自动同步。
 * 本文件必须保持**零 React 依赖**（仅 zod / chart-spec），服务端才能安全引用。
 */
import { z } from "zod";

/** DataTable：组件描述（进 Prompt 组件文档） */
export const dataTableDescription =
  "交互式明细数据表格，支持前端搜索、列排序和一键导出CSV";

/** DataTable：props（声明顺序 = DSL 位置参数顺序） */
export const dataTableProps = z.object({
  title: z.string().optional().describe("表格标题"),
  columns: z.array(
    z.object({
      key: z.string().describe("列字段键名"),
      header: z.string().describe("列显示表头名称"),
      align: z.enum(["left", "center", "right"]).optional().describe("对齐方式"),
    })
  ).optional().describe("表头定义"),
  data: z.array(z.record(z.string(), z.any())).describe("行数据数组"),
  searchable: z.boolean().optional().describe("是否启用搜索框"),
  queryId: z.string().optional().describe("数据查询绑定 ID"),
  pageSize: z.number().optional().describe("每页行数（缺省 20；传 0 表示不分页）"),
  });

/** RankingList：组件描述（进 Prompt 组件文档） */
export const rankingListDescription =
  "高密排行榜组件，用于展示 Top N 核心实体、名次徽章及占比微进度条";

/** RankingList：props（声明顺序 = DSL 位置参数顺序） */
export const rankingListProps = z.object({
  title: z.string().optional().describe("排行榜标题"),
  subtitle: z.string().optional().describe("副标题或统计周期"),
  items: z.array(
    z.object({
      label: z.string().describe("实体名称或标签"),
      value: z.union([z.string(), z.number()]).describe("核心数值"),
      secondary: z.string().optional().describe("辅助说明，如环比变化"),
      ratio: z.number().optional().describe("0~1 之间的归一化占比（缺省自动计算）"),
    })
  ).describe("排名项列表"),
  maxDisplay: z.number().optional().describe("默认展示条数，默认 5"),
  valueFormat: z.enum(["number", "currency", "percent", "duration", "text"]).optional().describe("数值格式化类型"),
  });
