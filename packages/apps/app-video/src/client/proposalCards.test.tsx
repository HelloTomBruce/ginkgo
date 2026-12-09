/**
 * @vitest-environment jsdom
 *
 * 方案卡结构化选择（G2a）组件测试：
 * 1. 点击「选这条」/「用这套」→ useTriggerAction 收到确定性 prompt（含选择标识
 *    与全部决策要素）+ 非确认类 type（普通动作 ⇒ 宿主仅发送消息、保持 Plan）；
 * 2. Renderer 上下文外（useTriggerAction → undefined）按钮禁用不崩；
 * 3. 点击后进入已选态，防同卡片重复发送；
 * 4. prompt 生成器为纯函数：同一 props 恒等输出（渲染契约同源的确定性）。
 *
 * useTriggerAction 依赖 Renderer 上下文——mock 为可控桩（对齐 PlanReviewCard.test
 * 的做法）；defineComponent/createLibrary 等其余出口 spread actual 保持真实。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const triggerActionMock = vi.fn();

vi.mock("@openuidev/react-lang", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@openuidev/react-lang")>();
  return {
    ...actual,
    useTriggerAction: vi.fn(() => triggerActionMock),
  };
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  SELECT_STORYLINE_ACTION_TYPE,
  StorylineCard,
  buildStorylineSelectionPrompt,
  type StorylineCardProps,
} from "./StorylineCard";
import {
  SELECT_STYLE_BOARD_ACTION_TYPE,
  StyleBoardCard,
  buildStyleBoardSelectionPrompt,
  type StyleBoardCardProps,
} from "./StyleBoardCard";

const { useTriggerAction } = await import("@openuidev/react-lang");

// 包级 vitest 未开 globals：testing-library 的 auto-cleanup 不生效，显式清理防 DOM 跨测试残留
afterEach(cleanup);

const storylineProps: StorylineCardProps = {
  title: "问题→解法",
  logline: "从痛点场景切入，产品作为转折点收束",
  beats: [
    { duration: "3s", label: "钩子", mood: "紧张" },
    { duration: "4s", label: "冲突", mood: "焦虑" },
    { duration: "2s", label: "收束", mood: "笃定" },
  ],
  tone: "紧张→释然",
  pace: "前快后缓",
  recommended: true,
};

const styleBoardProps: StyleBoardCardProps = {
  title: "电子墨水 × 暖金",
  palette: { bg: "#1A1A18", fg: "#F4EFE6", accent: "#C9A227" },
  fonts: [
    { family: "EB Garamond", weight: "700", role: "标题" },
    { family: "Inter", weight: "400", role: "正文" },
  ],
  motion: ["power4.out", "快切 0.3s"],
  frame: "biennale-yellow",
  notes: "参考：杂志长文排版",
};

describe("StorylineCard 选择动作", () => {
  beforeEach(() => {
    triggerActionMock.mockReset();
    vi.mocked(useTriggerAction).mockReturnValue(triggerActionMock);
  });

  it("点击「选这条」发出结构化选择：确定性 prompt + 非确认类 type", () => {
    render(<StorylineCard {...storylineProps} />);
    fireEvent.click(screen.getByRole("button", { name: "选择故事线：问题→解法" }));

    expect(triggerActionMock).toHaveBeenCalledTimes(1);
    const [prompt, , action] = triggerActionMock.mock.calls[0];
    expect(prompt).toContain("选定故事线方案：《问题→解法》");
    // 决策要素全量入文案：情绪走向 / 节奏 / 节拍序列
    expect(prompt).toContain("情绪走向 紧张→释然");
    expect(prompt).toContain("节奏 前快后缓");
    expect(prompt).toContain("1. 钩子（3s·紧张）");
    expect(prompt).toContain("3. 收束（2s·笃定）");
    // 保持 Plan 语义入文案；type 命中非确认白名单 ⇒ 普通消息不改档位
    expect(prompt).toContain("挑选仅为修订意见");
    expect(action).toEqual({ type: SELECT_STORYLINE_ACTION_TYPE });
    expect(SELECT_STORYLINE_ACTION_TYPE).not.toBe("ginkgo.confirm-plan");
    expect(SELECT_STORYLINE_ACTION_TYPE).not.toBe("ginkgo.approve-build");
  });

  it("Renderer 上下文外（triggerAction undefined）按钮禁用不崩", () => {
    vi.mocked(useTriggerAction).mockReturnValue(undefined as never);
    render(<StorylineCard {...storylineProps} />);
    const button = screen.getByRole("button", {
      name: "选择故事线：问题→解法",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(triggerActionMock).not.toHaveBeenCalled();
  });

  it("点击后进入已选态，防同卡片重复发送", () => {
    render(<StorylineCard {...storylineProps} />);
    const button = screen.getByRole("button", {
      name: "选择故事线：问题→解法",
    });
    fireEvent.click(button);
    expect(screen.getByText("已选择 ✓")).toBeTruthy();
    fireEvent.click(button);
    expect(triggerActionMock).toHaveBeenCalledTimes(1);
  });

  it("prompt 生成器纯函数：同一 props 恒等输出", () => {
    const a = buildStorylineSelectionPrompt(storylineProps);
    const b = buildStorylineSelectionPrompt({ ...storylineProps });
    expect(a).toBe(b);
    expect(a).toContain("《问题→解法》");
  });

  it("可选字段缺省时 prompt 仍完整可用（宽进严出）", () => {
    const prompt = buildStorylineSelectionPrompt({
      title: "极简",
      logline: "",
      beats: [],
    });
    expect(prompt).toContain("选定故事线方案：《极简》");
    expect(prompt).toContain("（无节拍明细）");
    expect(prompt).not.toContain("情绪走向");
  });
});

describe("StyleBoardCard 选择动作", () => {
  beforeEach(() => {
    triggerActionMock.mockReset();
    vi.mocked(useTriggerAction).mockReturnValue(triggerActionMock);
  });

  it("点击「用这套」发出结构化选择：色板/字体/动效/画框全量入文案", () => {
    render(<StyleBoardCard {...styleBoardProps} />);
    fireEvent.click(screen.getByRole("button", { name: "选用风格板：电子墨水 × 暖金" }));

    expect(triggerActionMock).toHaveBeenCalledTimes(1);
    const [prompt, , action] = triggerActionMock.mock.calls[0];
    expect(prompt).toContain("选定风格板方案：《电子墨水 × 暖金》");
    expect(prompt).toContain("bg=#1A1A18");
    expect(prompt).toContain("accent=#C9A227");
    expect(prompt).toContain("EB Garamond(700)·标题");
    expect(prompt).toContain("动效 power4.out、快切 0.3s");
    expect(prompt).toContain("画框 biennale-yellow");
    expect(prompt).toContain("备注：参考：杂志长文排版");
    expect(action).toEqual({ type: SELECT_STYLE_BOARD_ACTION_TYPE });
    expect(SELECT_STYLE_BOARD_ACTION_TYPE).not.toBe("ginkgo.confirm-plan");
    expect(SELECT_STYLE_BOARD_ACTION_TYPE).not.toBe("ginkgo.approve-build");
  });

  it("Renderer 上下文外按钮禁用不崩", () => {
    vi.mocked(useTriggerAction).mockReturnValue(undefined as never);
    render(<StyleBoardCard {...styleBoardProps} />);
    const button = screen.getByRole("button", {
      name: "选用风格板：电子墨水 × 暖金",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(triggerActionMock).not.toHaveBeenCalled();
  });

  it("点击后进入已选态，防同卡片重复发送", () => {
    render(<StyleBoardCard {...styleBoardProps} />);
    const button = screen.getByRole("button", {
      name: "选用风格板：电子墨水 × 暖金",
    });
    fireEvent.click(button);
    expect(screen.getByText("已选用 ✓")).toBeTruthy();
    fireEvent.click(button);
    expect(triggerActionMock).toHaveBeenCalledTimes(1);
  });

  it("prompt 生成器纯函数：同一 props 恒等输出；可选字段缺省不产生空段", () => {
    const a = buildStyleBoardSelectionPrompt(styleBoardProps);
    expect(a).toBe(buildStyleBoardSelectionPrompt({ ...styleBoardProps }));
    const minimal = buildStyleBoardSelectionPrompt({
      title: "素板",
      palette: {},
      fonts: [],
    });
    // 可选字段缺省：prompt 恰为「选择标识 + 收尾语义」，不产生空段
    expect(minimal).toBe(
      "选定风格板方案：《素板》。请以这套风格为准继续打磨方案（确认后色板/字体将落为工程变量默认值）。"
    );
  });
});
