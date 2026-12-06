/**
 * @vitest-environment jsdom
 */
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { DiagramExportPreviewCard } from "./DiagramExportPreviewCard";

const PNG_RESULT = {
  ok: true,
  format: "png",
  outputPath: "architecture@2x.png",
  bytes: 2048,
  previewUrl: "/api/workspace?appId=general&sessionId=s1&filePath=architecture%402x.png",
};

describe("DiagramExportPreviewCard 对话流图片卡", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("位图结果直接用 raw 二进制 URL 渲染 img 与下载链接", () => {
    const { container } = render(<DiagramExportPreviewCard tool={{ result: PNG_RESULT }} />);
    const img = screen.getByAltText("导出图片：architecture@2x.png");
    expect(img).toHaveAttribute("src", `${PNG_RESULT.previewUrl}&raw=true`);
    const link = screen.getByText("下载 architecture@2x.png").closest("a");
    expect(link).toHaveAttribute("href", `${PNG_RESULT.previewUrl}&raw=true`);
    expect(screen.getByText("2 KB")).toBeInTheDocument();
    expect(container.querySelector("figure")).toBeInTheDocument();
  });

  it("SVG 结果经 JSON 文本通道转 dataUri 渲染（不走 raw 内联）", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ path: "arch.svg", content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <DiagramExportPreviewCard
        tool={{
          result: { ...PNG_RESULT, format: "svg", outputPath: "arch.svg", bytes: 512, previewUrl: PNG_RESULT.previewUrl },
        }}
      />,
    );
    await waitFor(() => {
      const img = screen.getByAltText("导出图片：arch.svg");
      expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    });
    expect(fetchMock).toHaveBeenCalledWith(PNG_RESULT.previewUrl);
    // SVG 不提供 raw 下载链接（服务端 raw 分支对 SVG 回落 octet-stream）
    expect(screen.queryByText(/下载 /)).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("ok 不为 true 或形态不符时交给宿主兜底（渲染 null）", () => {
    const { container } = render(
      <DiagramExportPreviewCard tool={{ result: { ok: false, outputPath: "x.png" } }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("无 previewUrl（会话无 ID）时展示工作台引导文案", () => {
    render(
      <DiagramExportPreviewCard
        tool={{ result: { ok: true, format: "png", outputPath: "a.png" } }}
      />,
    );
    expect(screen.getByText(/可在右侧工作台查看 a\.png/)).toBeInTheDocument();
  });
});
