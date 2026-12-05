/**
 * @vitest-environment jsdom
 */
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ChatInput, compressImageFile } from "./ChatInput";

const baseProps = {
  input: "",
  isLoading: false,
  onChange: vi.fn(),
  onSubmit: vi.fn(),
};

beforeAll(() => {
  // jsdom 未实现 Blob 对象 URL：桩掉供缩略图预览使用
  Object.defineProperty(URL, "createObjectURL", {
    value: vi.fn(() => "blob:preview"),
    writable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), writable: true });
});

function pickFiles(container: HTMLElement, files: File[]): void {
  const picker = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(picker, "files", { value: files, configurable: true });
  fireEvent.change(picker);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChatInput 图片附件入口", () => {
  it("visionSupported=false：附件按钮禁用（引导勾选模型配置）", () => {
    render(<ChatInput {...baseProps} visionSupported={false} />);
    expect(screen.getByRole("button", { name: "添加图片" })).toBeDisabled();
  });

  it("visionSupported=true：选择文件出现缩略图，可移除", async () => {
    const { container } = render(<ChatInput {...baseProps} visionSupported />);
    pickFiles(container, [new File(["x"], "shot.png", { type: "image/png" })]);

    expect(await screen.findByAltText("shot.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除图片 shot.png" }));
    expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument();
  });

  it("非白名单文件被过滤", async () => {
    const { container } = render(<ChatInput {...baseProps} visionSupported />);
    pickFiles(container, [new File(["x"], "a.txt", { type: "text/plain" })]);
    expect(screen.queryByAltText("a.txt")).not.toBeInTheDocument();
  });

  it("仅有附件（无文本）也可发送；提交回调带附件并清空缩略图", async () => {
    const onSubmit = vi.fn();
    const { container } = render(
      <ChatInput {...baseProps} input="" onSubmit={onSubmit} visionSupported />
    );
    pickFiles(container, [new File(["x"], "shot.png", { type: "image/png" })]);
    await screen.findByAltText("shot.png");

    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [, items] = onSubmit.mock.calls[0];
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("shot.png");
    expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument();
  });

  it("attachmentsUploading：发送禁用并展示上传中文案", () => {
    render(<ChatInput {...baseProps} visionSupported attachmentsUploading />);
    expect(screen.getByRole("button", { name: /上传图片中/ })).toBeDisabled();
  });
});

describe("compressImageFile", () => {
  it("jsdom 无 createImageBitmap 时原样返回文件（服务端还有上限兜底）", async () => {
    const file = new File(["x"], "a.png", { type: "image/png" });
    expect(await compressImageFile(file)).toBe(file);
  });
});
