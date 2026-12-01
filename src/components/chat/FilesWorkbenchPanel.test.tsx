import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { FilesWorkbenchPanel } from "./FilesWorkbenchPanel";

function stubFetch(routes: Array<{
  match: (url: string, init?: RequestInit) => boolean;
  body: unknown;
}>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const route = routes.find((r) => r.match(url, init));
    return {
      ok: Boolean(route),
      json: async () => (route ? route.body : null),
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const FILES = [
  { name: "demo.html", path: "decks/demo.html", type: "file", size: 1200, updatedAt: 2 },
  { name: "demo.pptx", path: "decks/demo.pptx", type: "file", size: 98000, updatedAt: 2 },
  { name: "demo.spec.json", path: "decks/demo.spec.json", type: "file", size: 800, updatedAt: 1 },
];

describe("FilesWorkbenchPanel 宿主通用文件产物工作台", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("无产物时渲染空态引导", async () => {
    stubFetch([
      { match: (url) => url.includes("/api/workspace") && !url.includes("filePath"), body: { files: [] } },
    ]);
    render(<FilesWorkbenchPanel data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);
    expect(await screen.findByText("产物工作台就绪")).toBeTruthy();
  });

  it("列出产物并选中 .html 以 iframe srcdoc 放映", async () => {
    stubFetch([
      { match: (url) => url.includes("/api/workspace") && !url.includes("filePath"), body: { files: FILES } },
      { match: (url) => url.includes("demo.html") && !url.includes("raw=true"), body: { content: "<!doctype html><html><body>slide</body></html>" } },
    ]);
    render(
      <FilesWorkbenchPanel data={null} onClose={() => {}} sessionId="s1" appId="ppt" workspaceTitle="幻灯片产物" />
    );

    expect(await screen.findByText("幻灯片产物")).toBeTruthy();
    expect(screen.getByText("decks/demo.pptx")).toBeTruthy();
    await waitFor(() => {
      const iframe = document.querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc")).toContain("slide");
      expect(iframe?.getAttribute("sandbox")).toContain("allow-scripts");
    });
    // 下载链接指向 raw=true 通道（二进制下载语义已存在，无需 API 变更）
    const download = document.querySelector('a[download]');
    expect(download?.getAttribute("href")).toContain("raw=true");
  });

  it("二进制文件展示下载视图（raw=true 链接）", async () => {
    stubFetch([
      { match: (url) => url.includes("/api/workspace") && !url.includes("filePath"), body: { files: FILES } },
      {
        match: (url) => url.includes("demo.pptx") && !url.includes("raw=true"),
        body: { content: "[二进制文件，暂不支持纯文本预览]", isBinary: true },
      },
      { match: (url) => url.includes("demo.html") && !url.includes("raw=true"), body: { content: "<html>x</html>" } },
    ]);
    render(<FilesWorkbenchPanel data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);

    const pptxItem = await screen.findByText("decks/demo.pptx");
    pptxItem.click();
    expect(await screen.findByText("二进制文件")).toBeTruthy();
    const download = document.querySelector('a[download]');
    expect(download?.getAttribute("href")).toContain("demo.pptx");
    expect(download?.getAttribute("href")).toContain("raw=true");
  });
});
