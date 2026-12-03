/**
 * 演示工作流阶段机——词汇层（零 fs / 零 Node 依赖，prompt 与工具双侧消费）。
 *
 * 设计意图：工作流的「下一步该做什么」不再由 prompt 散文记忆，而是由
 * 确定性代码按沙箱事实推导（deckStage.inspectDeckStage）——本文件是
 * 阶段机的唯一文本出处：工具返回的 nextAction 与 prompt 的工作流速查表
 * 都从这里生成，话术与行为结构性同源。
 *
 * readonly / full 双档文案：readonly 文案刻意不含编译工具名与 previewDsl
 * 字样——「plan 档不宣称未装配能力」的同源纪律由生成层保证，而非测试 grep。
 */

export type DeckStageName =
  | "empty"
  | "invalid"
  | "drafting"
  | "preview_ready"
  | "filling"
  | "deliverable";

export type WorkflowPermission = "readonly" | "full";

export const STAGE_ORDER: readonly DeckStageName[] = [
  "empty",
  "drafting",
  "preview_ready",
  "filling",
  "deliverable",
];

interface StageText {
  /** 阶段中文名（速查表与结果卡展示用） */
  label: string;
  /** 只读档（plan）：下一步指引——不得出现 compile_deck / previewDsl 字样 */
  readonly: string;
  /** 全量档（execute/direct）：下一步指引 */
  full: string;
}

const STAGE_TEXT: Record<DeckStageName, StageText> = {
  empty: {
    label: "未开工",
    readonly: "规划叙事大纲与版式设计方案，经用户确认后申请执行权限",
    full: "撰写 spec 草稿到沙箱 decks/ 目录：meta + style + deck 级 palette/typeScale + layouts 版式库 + 每版式一页占位页",
  },
  invalid: {
    label: "spec 不合法",
    readonly: "按 issues 清单修正版式设计方案",
    full: "按 issues 清单修正 spec 后重试（页级编辑，严禁全档重写）",
  },
  drafting: {
    label: "版式设计中",
    readonly:
      "完善版式库与逐页设计方案；可先输出草稿预览（ginkgo 围栏 DSL）与用户讨论，落盘需申请执行权限",
    full: "补全 spec：layouts 版式库 + deck 级 palette/typeScale + 每版式一页占位页，然后调用 compile_deck 生成版式预览",
  },
  preview_ready: {
    label: "版式待确认",
    readonly:
      "以草稿预览（ginkgo 围栏 DSL）与用户讨论版式；权威预览在执行阶段编译后以机械生成的结果为准",
    full: "把 compile_deck 返回的 previewDsl 原样粘贴给用户确认版式（禁止手写改动）；确认后逐页填充。若页面其实已全部填充完毕（等量全模板稿），直接重新编译并报告产物交付",
  },
  filling: {
    label: "逐页填充中",
    readonly: "完善逐页填充方案（每页必配 notes）；落盘需执行权限",
    full: "逐页 layout:template + params 填充 + notes，**分批推进（每批 4-6 页）**：每批完成后调用 validate_deck 自修并简报进度，回复结束；用户说「继续」后调用 deck_status 接续（状态在磁盘，零损耗）。全部批次完成后调用 compile_deck 一次性生成交付产物",
  },
  deliverable: {
    label: "可交付",
    readonly: "总结产物路径与页数，向用户交付",
    full: "收尾：报告产物路径（PPTX 为主交付物）与页数，提示可在 PowerPoint / WPS 中继续编辑",
  },
};

/** 阶段 → 下一步指引（按权限档取文案；readonly 文案不含执行工具名） */
export function nextActionFor(stage: DeckStageName, permission: WorkflowPermission): string {
  const meta = STAGE_TEXT[stage];
  return permission === "readonly" ? meta.readonly : meta.full;
}

/** 阶段中文名 */
export function stageLabel(stage: DeckStageName): string {
  return STAGE_TEXT[stage].label;
}

/** 阶段全序（进度展示用；invalid 为 drafting 的异常分支，不入主序列） */
export function stageProgress(stage: DeckStageName): { index: number; total: number } {
  const main: readonly DeckStageName[] = STAGE_ORDER.filter((s) => s !== "invalid");
  const index = main.indexOf(stage);
  return { index: index < 0 ? 0 : index, total: main.length };
}

/**
 * 工作流速查表（prompt 生成段）：与工具返回的 nextAction 同一出处。
 * prompt 按当前权限档取表——readonly 表不含执行工具名，同源纪律由生成层保证。
 */
export function workflowTable(permission: WorkflowPermission): string {
  const rows = STAGE_ORDER.map((stage) => `- ${stageLabel(stage)}（${stage}）：${nextActionFor(stage, permission)}`);
  return ["## 工作流速查（阶段机与工具返回的 nextAction 同源；不确定下一步时调用 deck_status）", ...rows].join(
    "\n"
  );
}
