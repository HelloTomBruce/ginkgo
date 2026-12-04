import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PptWorkspace } from "./PptWorkspace";

/** 按请求路由 mock：POST deck_status / GET /api/workspace 文件内容 */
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

const deckPayload = {
  decksDir: "decks",
  total: 1,
  decks: [
    {
      deckId: "launch-2026",
      spec: { path: "decks/launch-2026.spec.json", updatedAt: 1 },
      html: { path: "decks/launch-2026.html", updatedAt: 2 },
      pptx: { path: "decks/launch-2026.pptx", updatedAt: 2 },
      needsCompile: false,
    },
  ],
};

describe("PptWorkspace 幻灯片产物工作台", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("无产物时渲染空态引导（界面只是状态投影）", async () => {
    stubFetch([
      {
        match: (url) => url.includes("/api/apps/ppt/action"),
        body: { decksDir: "decks", decks: [], total: 0 },
      },
    ]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);
    expect(await screen.findByText("幻灯片工作台就绪")).toBeTruthy();
  });

  it("列出 deck 三件套状态并放映已编译 HTML", async () => {
    stubFetch([
      {
        match: (url, init) =>
          url.includes("/api/apps/ppt/action") &&
          String(init?.body ?? "").includes("deck_status"),
        body: deckPayload,
      },
      {
        match: (url) =>
          url.includes("/api/workspace") && url.includes("launch-2026.html"),
        body: { content: "<!doctype html><html><body>deck-html</body></html>" },
      },
    ]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);

    expect(await screen.findByText("launch-2026")).toBeTruthy();
    await waitFor(() => {
      const iframe = document.querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc")).toContain("deck-html");
      expect(iframe?.getAttribute("sandbox")).toContain("allow-scripts");
    });
    // pptx 路径可见（主交付物指引）
    expect(screen.getByTitle(/launch-2026\.pptx/)).toBeTruthy();
    expect(screen.queryByText("待重编译")).toBeNull();
  });

  it("spec 已修改未编译时投影「待重编译」标记", async () => {
    stubFetch([
      {
        match: (url, init) =>
          url.includes("/api/apps/ppt/action") &&
          String(init?.body ?? "").includes("deck_status"),
        body: {
          decksDir: "decks",
          total: 1,
          decks: [
            {
              deckId: "stale-deck",
              spec: { path: "decks/stale-deck.spec.json", updatedAt: 9 },
              html: { path: "decks/stale-deck.html", updatedAt: 1 },
              pptx: { path: "decks/stale-deck.pptx", updatedAt: 1 },
              needsCompile: true,
            },
          ],
        },
      },
      {
        match: (url) => url.includes("stale-deck.html"),
        body: { content: "<html>stale</html>" },
      },
    ]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);
    expect(await screen.findByText("待重编译")).toBeTruthy();
  });

  it("仅 spec 未编译的 deck 投影引导（让 agent 调用 compile_deck）", async () => {
    stubFetch([
      {
        match: (url, init) =>
          url.includes("/api/apps/ppt/action") &&
          String(init?.body ?? "").includes("deck_status"),
        body: {
          decksDir: "decks",
          total: 1,
          decks: [
            {
              deckId: "spec-only",
              spec: { path: "decks/spec-only.spec.json", updatedAt: 1 },
              html: null,
              pptx: null,
              needsCompile: true,
            },
          ],
        },
      },
    ]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);
    expect(await screen.findByText(/spec 已就绪，尚未编译/)).toBeTruthy();
    expect(screen.getByText(/compile_deck/)).toBeTruthy();
  });

  it("优先使用宿主注入的 request，并支持点击「下载 .pptx」拉取 Blob 下载", async () => {
    const createObjectURL = vi.fn(() => "blob:pptx-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const customRequest = vi.fn(async (input: string) => {
      if (input.includes("/api/apps/ppt/action")) {
        return {
          ok: true,
          json: async () => deckPayload,
        } as Response;
      }
      if (input.includes("raw=true")) {
        return {
          ok: true,
          blob: async () => new Blob(["pptx-bytes"], { type: "application/octet-stream" }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ content: "<html><body>ok</body></html>" }),
      } as Response;
    });

    render(
      <PptWorkspace
        data={null}
        onClose={() => {}}
        sessionId="s1"
        appId="ppt"
        request={customRequest}
      />
    );

    const downloadBtn = await screen.findByRole("button", { name: "下载 .pptx" });
    downloadBtn.click();

    await waitFor(() => {
      expect(
        customRequest.mock.calls.some(([url]) =>
          String(url).includes("launch-2026.pptx") && String(url).includes("raw=true")
        )
      ).toBe(true);
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });
    clickSpy.mockRestore();
  });

  it("切换 sessionId 且新会话返回 404 时立即清空上一会话产物", async () => {
    const req = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes('"s1"')) {
        return { ok: true, json: async () => deckPayload } as Response;
      }
      return { ok: false, json: async () => null } as Response;
    });

    const { rerender } = render(
      <PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" request={req} />
    );
    expect(await screen.findByText("launch-2026")).toBeTruthy();

    rerender(
      <PptWorkspace data={null} onClose={() => {}} sessionId="s2" appId="ppt" request={req} />
    );
    expect(await screen.findByText("幻灯片工作台就绪")).toBeTruthy();
    expect(screen.queryByText("launch-2026")).toBeNull();
  });

  it("尚未编译正式 html 时展示 layouts-preview 兜底预览", async () => {
    stubFetch([
      {
        match: (url, init) =>
          url.includes("/api/apps/ppt/action") &&
          String(init?.body ?? "").includes("deck_status"),
        body: {
          decksDir: "decks",
          total: 1,
          decks: [
            {
              deckId: "layout-draft",
              spec: { path: "decks/layout-draft.spec.json", updatedAt: 1 },
              html: null,
              pptx: null,
              preview: { path: "decks/layout-draft-layouts-preview.html", updatedAt: 2 },
              needsCompile: true,
            },
          ],
        },
      },
      {
        match: (url) => url.includes("layout-draft-layouts-preview.html"),
        body: { content: "<html><body>layouts-preview</body></html>" },
      },
    ]);

    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);
    expect(await screen.findAllByText("版式预览")).toHaveLength(2);
    await waitFor(() => {
      const iframe = document.querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc")).toContain("layouts-preview");
    });
  });
});
