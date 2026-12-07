/**
 * docsContract：README 布局契约表的单一事实源。
 *
 * prompt.ts 内嵌契约段是模型面唯一出口；本模块是**文档投影**——README 表格
 * 从 SLIDE_LAYOUTS / CHART_LAYOUT_TYPES / 行列预算常量生成（代码 → 文档单向），
 * 防双处手抄漂移（历史事故：README chart 行漏同步 11 型扩展，评审才拦下）。
 *
 * 消费方：
 * - docsContract.test.ts：防漂移门禁（README 区块 ≠ 本模块输出即红）；
 * - scripts/gen-docs.ts：`pnpm gen:docs` 重写 README 区块。
 */
import { SLIDE_LAYOUTS, type SlideLayout } from "./pptSpec.ts";
import { CHART_LAYOUT_TYPES, CHART_TABLE_ROW_LIMIT, HEATMAP_COL_LIMIT } from "./chartSpec.ts";

export const LAYOUT_CONTRACT_BEGIN =
  "<!-- BEGIN:auto:layout-contract（scripts/gen-docs.ts 从 pptSpec/chartSpec 常量生成；手工编辑会红 docsContract.test） -->";
export const LAYOUT_CONTRACT_END = "<!-- END:auto:layout-contract -->";

/** 各布局的文档描述（新增布局必须在此登记——Record 键类型编译期强制） */
export const LAYOUT_DOCS: Record<SlideLayout, { purpose: string; fields: string }> = {
  compose: {
    purpose: "**自由构图**（设计质量核心杠杆）",
    fields:
      "compose[]（card 玻璃卡片 / text / divider / image / chip，坐标 1280×720 px，字号引用风格字阶表、颜色引用调色板 token；card 为容器原语——圆角/半透明填充/描边，HTML 渲染 rgba、PPTX 渲染 roundRect 可编辑矢量，玻璃拟态一等公民）",
  },
  title: { purpose: "封面", fields: "title / subtitle" },
  section: { purpose: "章节隔页（叙事呼吸点）", fields: "kicker（章节眉标）/ title / subtitle" },
  bullets: { purpose: "要点页（≤5 条）", fields: "title / bullets" },
  "two-col": { purpose: "双栏对比", fields: "columns[2]（heading + bullets）" },
  quote: { purpose: "金句页", fields: "quote / attribution" },
  "big-number": { purpose: "大字数据页（节奏呼吸点）", fields: "number / caption" },
  "stat-grid": { purpose: "指标网格（2-4 格）", fields: "stats[{value, label}]" },
  chart: {
    purpose: "图表页",
    fields: `chart{type: ${CHART_LAYOUT_TYPES.join("/")}}——类目族单序列 \`{labels, values}\` 或多序列 \`series\`；scatter.points、gauge.value/min/max、heatmap.rows/columns/matrix、table.tableColumns/tableRows（行 ≤${CHART_TABLE_ROW_LIMIT}、列 ≤${HEATMAP_COL_LIMIT}；combo 双轴、stacked-bar 值非负）`,
  },
  diagram: {
    purpose: "**示意图页**（出版级架构/流程/时序图，@ginkgolab/diagram 能力）",
    fields:
      "diagram{src, caption?, preferDark?}——src 为沙箱内 diagram 工具产出的自包含 .html（diagram_check 通过后引用）；deck HTML 矢量内联展平 SVG，PPTX 光栅化高清位图嵌图（可整体缩放、不可逐节点编辑，改图重编译）；preferDark 缺省跟随 deck theme",
  },
  closing: { purpose: "收尾 / CTA", fields: "title / subtitle / cta[]" },
  image: { purpose: "配图页（文左图右 / 全幅）", fields: "image{src, caption, position}" },
  template: {
    purpose: "**版式页**：引用 deck.layouts 中的版式并按槽位填充",
    fields: "template（版式 id）/ params{槽位: 值}",
  },
};

/** README 行序（文档 curated 序：compose 首行突出设计杠杆；守卫断言与 SLIDE_LAYOUTS 互为排列） */
export const DOC_ROW_ORDER: readonly SlideLayout[] = [
  "compose",
  "title",
  "section",
  "bullets",
  "two-col",
  "quote",
  "big-number",
  "stat-grid",
  "chart",
  "diagram",
  "closing",
  "image",
  "template",
];

/** 生成 README 契约区块（标题 + 表格；标题的布局种数亦从常量派生） */
export function buildLayoutContractSection(): string {
  const rows = DOC_ROW_ORDER.map((id) => {
    const doc = LAYOUT_DOCS[id];
    return `| \`${id}\` | ${doc.purpose} | ${doc.fields} |`;
  });
  return [
    `### 2.1 布局（${SLIDE_LAYOUTS.length} 种，其中 \`template\` 由版式库驱动）`,
    "",
    "| 布局 | 用途 | 关键字段 |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/** 用生成内容重写 README 区块（gen-docs 脚本逻辑，纯函数化便于测试） */
export function applyLayoutContractSection(readme: string): string {
  const begin = readme.indexOf(LAYOUT_CONTRACT_BEGIN);
  const end = readme.indexOf(LAYOUT_CONTRACT_END);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error("README 缺少 layout-contract 标记对（BEGIN/END），无法定位生成区块");
  }
  const before = readme.slice(0, begin + LAYOUT_CONTRACT_BEGIN.length);
  const after = readme.slice(end);
  return `${before}\n${buildLayoutContractSection()}\n${after}`;
}
