import { describe, it, expect } from "vitest";
import {
  nextActionFor,
  stageLabel,
  stageProgress,
  workflowTable,
  STAGE_ORDER,
  type DeckStageName,
} from "./deckWorkflow";

/**
 * 阶段机词汇层契约：readonly 文案不含执行工具名（plan 同源纪律由生成层保证），
 * full 文案含 previewDsl 指引；速查表与 nextAction 同一出处。
 */

const ALL_STAGES: DeckStageName[] = [
  "empty",
  "invalid",
  "drafting",
  "preview_ready",
  "filling",
  "deliverable",
];

describe("deckWorkflow 阶段机词汇层", () => {
  it("readonly 文案全阶段零 compile_deck / previewDsl 字样（plan 同源纪律的生成层保证）", () => {
    for (const stage of ALL_STAGES) {
      const text = nextActionFor(stage, "readonly");
      expect(text, `${stage} readonly 文案泄漏 compile_deck`).not.toContain("compile_deck");
      expect(text, `${stage} readonly 文案泄漏 previewDsl`).not.toContain("previewDsl");
    }
  });

  it("full 文案在关键阶段携带确定性指引（previewDsl 原样粘贴 / 编译工具名）", () => {
    expect(nextActionFor("preview_ready", "full")).toContain("previewDsl");
    expect(nextActionFor("preview_ready", "full")).toContain("原样粘贴");
    expect(nextActionFor("drafting", "full")).toContain("compile_deck");
    expect(nextActionFor("empty", "full")).toContain("spec 草稿");
    // 编译策略分层：填充期 validate 自修、交付期一次性 compile
    const filling = nextActionFor("filling", "full");
    expect(filling).toContain("validate_deck");
    expect(filling).toContain("compile_deck");
    expect(filling).toContain("一次性");
    // 分批推进：单轮时长受看门狗约束（每批结束回复，deck_status 接续）
    expect(filling).toContain("每批 4-6 页");
    expect(filling).toContain("deck_status");
    expect(filling).toContain("接续");
  });

  it("workflowTable：每阶段一行，readonly/full 同 stage 不同文案", () => {
    const ro = workflowTable("readonly");
    const fu = workflowTable("full");
    for (const stage of STAGE_ORDER) {
      expect(ro).toContain(stageLabel(stage));
      expect(fu).toContain(stageLabel(stage));
    }
    expect(ro).toContain("deck_status");
    expect(ro).not.toContain("compile_deck");
    expect(fu).toContain("compile_deck");
  });

  it("stageProgress：主序列五段、invalid 落回 0", () => {
    expect(stageProgress("drafting")).toEqual({ index: 1, total: 5 });
    expect(stageProgress("deliverable")).toEqual({ index: 4, total: 5 });
    expect(stageProgress("invalid").index).toBe(0);
  });
});
