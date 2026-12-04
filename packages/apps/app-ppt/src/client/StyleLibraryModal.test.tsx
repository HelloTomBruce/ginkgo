import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { StyleLibraryModal } from "./StyleLibraryModal";
import { STYLE_PRESETS, STYLE_PROMPT_PREFIX } from "./styleLibrary";

describe("StyleLibraryModal 左侧栏风格模板预览与带入", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("关闭态不渲染；打开态展示分类筛选、12 套真实预览卡及一键带入输入框", async () => {
    const onSelectPrompt = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <StyleLibraryModal open={false} onClose={onClose} onSelectPrompt={onSelectPrompt} />
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(
      <StyleLibraryModal open={true} onClose={onClose} onSelectPrompt={onSelectPrompt} />
    );
    expect(screen.getByRole("dialog", { name: "幻灯片风格模板库" })).toBeTruthy();
    expect(screen.getByText(/12 套/)).toBeTruthy();

    // 分类筛选：切换到「科技发布」，仅保留该分类风格
    fireEvent.click(screen.getByRole("button", { name: "科技发布" }));
    expect(screen.getByText("发布会黑金（舞台大字冲击）")).toBeTruthy();
    expect(screen.queryByText("瑞士国际主义（红黑栅格）")).toBeNull();

    // 关键词检索
    const searchInput = screen.getByLabelText("筛选风格");
    fireEvent.change(searchInput, { target: { value: "黑金" } });
    expect(screen.getByText("发布会黑金（舞台大字冲击）")).toBeTruthy();
    expect(screen.queryByText("Bento 科技卡片（模块化产品）")).toBeNull();

    // 点击卡片中的「应用风格」→ 追加带入 promptSnippet（携带 replacePrefix）并自动收起弹窗
    fireEvent.click(screen.getByRole("button", { name: "应用风格" }));
    const keynote = STYLE_PRESETS.find((s) => s.key === "keynote-obsidian")!;
    expect(onSelectPrompt).toHaveBeenCalledWith(keynote.promptSnippet, {
      append: true,
      replacePrefix: STYLE_PROMPT_PREFIX,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("支持复制风格提示词、查看详情并按 Escape 关闭", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const onClose = vi.fn();
    const onSelectPrompt = vi.fn();

    render(
      <StyleLibraryModal open={true} onClose={onClose} onSelectPrompt={onSelectPrompt} />
    );

    // 复制第一张卡片的提示词
    const copyBtns = screen.getAllByRole("button", { name: "复制" });
    fireEvent.click(copyBtns[0]!);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(STYLE_PRESETS[0]!.promptSnippet);
    });

    // 打开详情弹窗，可点击「应用此风格到输入框」
    fireEvent.click(screen.getByLabelText(`预览风格 ${STYLE_PRESETS[0]!.label}`));
    expect(await screen.findByText(/风格提示词（可直接粘贴至输入框）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "应用此风格到输入框" }));
    expect(onSelectPrompt).toHaveBeenCalledWith(STYLE_PRESETS[0]!.promptSnippet, {
      append: true,
      replacePrefix: STYLE_PROMPT_PREFIX,
    });

    // Escape 关闭弹层
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
