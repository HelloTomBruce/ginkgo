/**
 * @vitest-environment jsdom
 */
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { DiagramToolPreviewCard } from "./DiagramToolPreviewCard";

const CHECK_OK = {
  ok: true,
  relativePath: "diagrams/arch.html",
  previewUrl: "/api/workspace?appId=ppt&sessionId=s1&filePath=diagrams%2Farch.html",
  findings: [],
};

describe("DiagramToolPreviewCard 对话流校验预览卡", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("拉取 previewUrl 的 JSON 投影后经沙箱 iframe 预览", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ path: "diagrams/arch.html", content: "<svg role=\"img\"></svg>" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<DiagramToolPreviewCard tool={{ result: CHECK_OK }} />);

    await waitFor(() => {
      const iframe = container.querySelector("iframe");
      expect(iframe).toBeInTheDocument();
      // 安全红线：沙箱 iframe 禁 allow-same-origin
      expect(iframe!.getAttribute("sandbox")).toBe("allow-scripts");
      expect(iframe!.getAttribute("srcdoc")).toContain("<svg");
    });
    expect(screen.getByText("校验通过")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(CHECK_OK.previewUrl);
  });

  it("校验不过时展示待修复徽章与 findings 清单", () => {
    render(
      <DiagramToolPreviewCard
        tool={{
          result: {
            ...CHECK_OK,
            ok: false,
            previewUrl: undefined,
            findings: [{ source: "selfCheck", message: "文本溢出节点框" }],
          },
        }}
      />,
    );
    expect(screen.getByText(/待修复 · 1 项/)).toBeInTheDocument();
    expect(screen.getByText(/\[selfCheck\] 文本溢出节点框/)).toBeInTheDocument();
  });

  it("拉取失败时展示降级文案（不阻断卡片）", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("HTTP 404"));
    vi.stubGlobal("fetch", fetchMock);
    render(<DiagramToolPreviewCard tool={{ result: CHECK_OK }} />);

    await waitFor(() => {
      expect(screen.getByText(/预览加载失败（HTTP 404）/)).toBeInTheDocument();
    });
  });

  it("结果形态不符（无 ok 布尔）时交给宿主兜底（渲染 null）", () => {
    const { container } = render(<DiagramToolPreviewCard tool={{ result: { outputPath: "x.html" } }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
