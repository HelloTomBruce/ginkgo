import { describe, it, expect } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { buildPptSystemPrompt } from "./prompt";
import { SLIDE_LAYOUTS } from "./pptSpec";

function ctxOf(
  mode: AppServerContext["mode"],
  confirm?: boolean
): AppServerContext {
  return {
    appId: "ppt",
    sessionId: "test-sess-ppt-2",
    mode,
    ...(confirm ? { confirm } : {}),
  };
}

/**
 * prompt 契约：工具宣称与 getTools 装配同源（permission 同参数派生），
 * 修订纪律与 spec 规范段结构稳定（TASK-009 快照基线的语义锚点）。
 */
describe("buildPptSystemPrompt 演示工坊系统提示词", () => {
  it("包含演示设计方法论与 slide-spec 规范段", () => {
    const prompt = buildPptSystemPrompt(ctxOf("build"));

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
    const prompt = buildPptSystemPrompt(ctxOf("build", true));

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
    // 草稿预览通道全模式可见：只读阶段用户要求版式设计时，模型必须会输出 ginkgo DSL
    // （纯消息内容，无需写权限；sess_60a22d7e 教训——删掉调用形态后模型只能手造 JSON 形态）
    expect(prompt).toContain("调用形态");
    expect(prompt).toContain("按位置传参");
    expect(prompt).toContain("```ginkgo");
    expect(prompt).toContain("参数表");
    expect(prompt).toContain('"hero": 96');
    // 工作流速查（阶段机生成）+ 流程工具（plan 档装配）：契约驱动而非散文记忆
    expect(prompt).toContain("工作流速查");
    expect(prompt).toContain("deck_status");
    expect(prompt).toContain("validate_deck");
    // diagram 能力概览进 plan 档（方案标注示意图需求），但不宣称创作流工具名（同源纪律）
    expect(prompt).toContain("diagram 布局");
    expect(prompt).not.toContain("diagram_get_spec");
    expect(prompt).not.toContain("diagram_check");
    // deck 级 palette/typeScale 覆盖字段进 base 段（自定义 token 固化通道）
    expect(prompt).toContain("palette");
    expect(prompt).toContain("typeScale");
    // spec-first 纪律：plan 档不宣称 compile 工具与 previewDsl（那是 execute 权威预览的概念）
    expect(prompt).not.toContain("compile_deck");
    expect(prompt).not.toContain("previewDsl");
    // Plan 档裁剪执行期细则，显著瘦身
    expect(prompt).not.toContain("## 修订纪律");
    expect(prompt).not.toContain("玻璃拟态配方");
    expect(prompt.length).toBeLessThan(buildPptSystemPrompt(ctxOf("build", true)).length);
    // 注意：配图色板表（hex 事实）只在 full 档工具段出现——plan 档不宣称不出现
  });

  it("build + confirm：宣称 compile_deck 与全量沙箱工具（与装配同源）", () => {
    const prompt = buildPptSystemPrompt(ctxOf("build", true));

    expect(prompt).toContain("Build · 承接已确认方案");
    expect(prompt).toContain("compile_deck");
    expect(prompt).toContain("write_file");
    expect(prompt).toContain("list_dir");
    // 配图色板表由 STYLE_PROFILES.imagery 动态生成（hex 事实同源，杜绝静态抄写漂移）
    expect(prompt).toContain("配图色板表");
    expect(prompt).toContain("#0d9488"); // classic brand hex（与 deckStyles 同源）
    // spec-first 确认工作流：previewDsl 机械生成 + 禁止手写 + 风格档参数表（同源动态生成）
    expect(prompt).toContain("SlideThumbnails");
    expect(prompt).toContain("previewDsl");
    expect(prompt).toContain("原样粘贴");
    expect(prompt).toContain("workflow.nextAction");
    expect(prompt).toContain("参数表");
    expect(prompt).toContain('"hero": 96'); // classic typeScale（动态生成）
    // 预览 = 产物铁律：自定义 token 必须写进 spec 的 deck 级覆盖字段
    expect(prompt).toContain("预览与产物同源");
    expect(prompt).toContain('"palette"');
    expect(prompt).toContain('"typeScale"');
    // diagram 创作流与产物语义（full 档 diagramLayer 段，与装配的 diagram_* 工具同源）
    expect(prompt).toContain("diagram_get_spec");
    expect(prompt).toContain("diagram_check");
    expect(prompt).toContain("diagrams/");
    expect(prompt).toContain("不能逐节点编辑"); // PPTX 位图嵌图语义如实宣称
  });

  it("build 直接轮：全功能交付语义，并包含外部/粘贴风格提示词解析规则", () => {
    const prompt = buildPptSystemPrompt(ctxOf("build"));

    expect(prompt).toContain("Direct 交互模式");
    expect(prompt).toContain("compile_deck");
    expect(prompt).toContain("粘贴风格提示词解析规则");
    expect(prompt).toContain("【视觉风格：");
  });
});
