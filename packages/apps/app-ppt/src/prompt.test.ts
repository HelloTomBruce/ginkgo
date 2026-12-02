import { describe, it, expect } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { buildPptSystemPrompt } from "./prompt";
import { SLIDE_LAYOUTS } from "./pptSpec";

function ctxOf(mode: AppServerContext["mode"]): AppServerContext {
  return { appId: "ppt", sessionId: "test-sess-ppt-2", mode };
}

/**
 * prompt 契约：工具宣称与 getTools 装配同源（permission 同参数派生），
 * 修订纪律与 spec 规范段结构稳定（TASK-009 快照基线的语义锚点）。
 */
describe("buildPptSystemPrompt 演示工坊系统提示词", () => {
  it("包含演示设计方法论与 slide-spec 规范段", () => {
    const prompt = buildPptSystemPrompt(ctxOf("direct"));

    expect(prompt).toContain("演示设计智能体");
    expect(prompt).toContain("受众先行");
    expect(prompt).toContain("叙事弧");
    expect(prompt).toContain("slide-spec");
    expect(prompt).toContain("decks/deck.spec.json");
    // 全部布局枚举入 prompt（与 pptSpec 同源常量）
    for (const layout of SLIDE_LAYOUTS) {
      expect(prompt).toContain(layout);
    }
  });

  it("修订纪律：页级编辑、改完必编译、PPTX 主交付物", () => {
    const prompt = buildPptSystemPrompt(ctxOf("execute"));

    expect(prompt).toContain("页级编辑");
    expect(prompt).toContain("严禁全档重写");
    expect(prompt).toContain("PPTX 是主交付物");
    expect(prompt).toContain("每一页都必须写 notes");
  });

  it("plan 模式：只读档 + 八要素方案结构，不宣称 compile_deck（同源纪律）", () => {
    const prompt = buildPptSystemPrompt(ctxOf("plan"));

    expect(prompt).toContain("Plan 规划模式");
    expect(prompt).toContain("工作区只读");
    expect(prompt).toContain("请确认大纲");
    expect(prompt).toContain("list_dir");
    expect(prompt).not.toContain("compile_deck");

    // 八要素方案结构（背景/定位/风格/动效/叙事弧/逐页表/资产/决策点）
    expect(prompt).toContain("背景");
    expect(prompt).toContain("定位假设");
    expect(prompt).toContain("风格设计");
    expect(prompt).toContain("动效设计");
    expect(prompt).toContain("叙事弧");
    expect(prompt).toContain("逐页大纲表");
    expect(prompt).toContain("资产需求");
    expect(prompt).toContain("关键决策点");
    // 风格档四选一与布局全集进入方案指引
    for (const st of ["classic", "swiss", "editorial", "dark-tech"]) {
      expect(prompt).toContain(st);
    }
    // 注意：配图色板表（hex 事实）只在 full 档工具段出现——plan 档不宣称不出现
  });

  it("execute 模式：宣称 compile_deck 与全量沙箱工具（与装配同源）", () => {
    const prompt = buildPptSystemPrompt(ctxOf("execute"));

    expect(prompt).toContain("Build / Execute");
    expect(prompt).toContain("compile_deck");
    expect(prompt).toContain("write_file");
    expect(prompt).toContain("list_dir");
    // 配图色板表由 STYLE_PROFILES.imagery 动态生成（hex 事实同源，杜绝静态抄写漂移）
    expect(prompt).toContain("配图色板表");
    expect(prompt).toContain("#0d9488"); // classic brand hex（与 deckStyles 同源）
    // 版式对话内预览：SlideThumbnails DSL 指引 + 动态参数表（typeScale/palette 同源）
    expect(prompt).toContain("SlideThumbnails");
    expect(prompt).toContain("版式预览 DSL 参数表");
    expect(prompt).toContain('"hero": 96'); // classic typeScale（动态生成）
  });

  it("direct 模式：全功能交付语义", () => {
    const prompt = buildPptSystemPrompt(ctxOf("direct"));

    expect(prompt).toContain("Direct 交互模式");
    expect(prompt).toContain("compile_deck");
  });
});
