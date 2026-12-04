import { describe, it, expect } from "vitest";
import { pptAppPackage, pptManifest, pptClient } from "./index";
import { pptDeliverable } from "./server";
import { buildPptSystemPrompt } from "./prompt";

/**
 * 交付物契约与消息扩展一致性：
 * planConfirm patterns 必须能命中 prompt 对模型收尾话术的硬性要求（子串匹配），
 * deliverable 证据标记必须能命中 compile_deck 收尾时报告的产物路径。
 */
describe("app-ppt 交付物与协作契约", () => {
  it("deliverable 证据标记绑定编译产物 .pptx（仅写 decks/spec 不放行）", () => {
    expect(pptDeliverable.evidenceMarkers).toEqual([".pptx"]);
    expect(pptDeliverable.toolDescription).toContain("compile_deck");
    expect(pptDeliverable.toolDescription).toContain("终态");
    expect(pptDeliverable.rejectReason).toContain("不能宣告 completed");
    expect(pptDeliverable.wrapUpWithArtifact).toContain(".pptx");
  });

  it("finish_task 空跑防护：仅写 spec 路径或空文本被拒，含 .pptx 才放行", () => {
    // 契约层断言：rejectReason 存在（实际拒绝机制在 @ginkgolab/llm 终态工具，见 handler 测试）
    const sampleFinalText = "本轮演示已全部完成。产物：decks/launch-2026.pptx 与 decks/launch-2026.html";
    const hit = pptDeliverable.evidenceMarkers!.some((m) => sampleFinalText.includes(m));
    expect(hit).toBe(true);

    const specOnlyText = "已将草稿写入 decks/deck.spec.json，尚未编译";
    expect(pptDeliverable.evidenceMarkers!.some((m) => specOnlyText.includes(m))).toBe(false);

    const emptyText = "";
    const missed = pptDeliverable.evidenceMarkers!.some((m) => emptyText.includes(m));
    expect(missed).toBe(false);
  });

  it("planConfirm patterns 命中 prompt plan 段的收尾话术", () => {
    const planPrompt = buildPptSystemPrompt({ appId: "ppt", mode: "plan" });
    const { patterns } = pptClient.messageExtensions!.planConfirm!;
    const promptEnding = "若认可上述方案，请确认大纲，确认后我将开始逐页设计。";
    const hitByPrompt = patterns.some((p) => planPrompt.includes(p));
    const hitByModelOutput = patterns.some((p) => promptEnding.includes(p));
    expect(hitByPrompt).toBe(true);
    expect(hitByModelOutput).toBe(true);
    expect(pptClient.messageExtensions!.planConfirm!.label).toContain("确认大纲");
    expect(pptClient.messageExtensions!.planConfirm!.actionPrompt).toContain("版式");
  });

  it("方法卡与 plan 流程自洽：宣称交付物含 pptx（manifest 宣称一致性复查）", () => {
    expect(pptManifest.description).toContain(".pptx");
    expect(pptClient.welcomeMessage).toContain(".pptx");
    for (const q of pptClient.presetQueries) {
      expect(q.text.length).toBeGreaterThan(6);
    }
    // 静态包与导出的 deliverable 归属同一应用
    expect(pptAppPackage.manifest.id).toBe("ppt");
  });
});
