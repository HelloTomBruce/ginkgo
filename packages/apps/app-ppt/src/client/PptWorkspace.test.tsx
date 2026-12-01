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
});
