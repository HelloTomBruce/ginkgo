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

  it("风格库视图渲染 4 个风格档卡片（色板/恒暗徽标）", async () => {
    const stylePayload = {
      styles: [
        {
          key: "swiss",
          label: "瑞士国际主义（红黑栅格）",
          forceDark: false,
          decor: "bar",
          motion: { transition: "push", pacing: "精确干脆：轻推与擦除，短时长", overrideLayouts: ["bullets", "two-col"] },
          imagery: { guidance: "几何精确：红黑大色块，无渐变无阴影无圆角", colors: [{ key: "brand", hex: "#d93a2b" }, { key: "gold", hex: "#111111" }] },
          palettes: {
            light: { bg: "#f4f4f2", card: "#ffffff", fg: "#111111", subtle: "#555555", brand: "#d93a2b", brandSoft: "#fbe9e7", gold: "#111111", border: "#d9d9d6", muted: "#ebebe8" },
            dark: { bg: "#141414", card: "#1e1e1e", fg: "#f2f2f0", subtle: "#9e9e9a", brand: "#ff5a47", brandSoft: "#3a1f1c", gold: "#f2f2f0", border: "#333333", muted: "#1a1a1a" },
          },
        },
        {
          key: "dark-tech",
          label: "暗色科技（恒暗·青紫霓虹）",
          forceDark: true,
          decor: "none",
          motion: { transition: "wipe", pacing: "渐显发光：柔和淡入为主", overrideLayouts: [] },
          imagery: { guidance: "深空霓虹：青色发光线条", colors: [{ key: "brand", hex: "#22d3ee" }] },
          palettes: {
            light: { bg: "#0a0f1e", card: "#101a30", fg: "#dbe7ff", subtle: "#7d92b8", brand: "#22d3ee", brandSoft: "#0e2a4d", gold: "#a78bfa", border: "#1c2c4a", muted: "#0d1526" },
            dark: { bg: "#0a0f1e", card: "#101a30", fg: "#dbe7ff", subtle: "#7d92b8", brand: "#22d3ee", brandSoft: "#0e2a4d", gold: "#a78bfa", border: "#1c2c4a", muted: "#0d1526" },
          },
        },
      ],
      total: 2,
    };
    stubFetch([
      { match: (url) => url.includes("/api/apps/ppt/action"), body: stylePayload },
    ]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);

    // 切换到风格库视图
    const tab = screen.getByText("风格库");
    tab.click();

    const swissLabel = await screen.findByText("瑞士国际主义（红黑栅格）");
    expect(screen.getByText("暗色科技（恒暗·青紫霓虹）")).toBeTruthy();
    expect(screen.getByText(/风格库为只读投影/)).toBeTruthy();

    // 点击卡片 → 弹窗展示详细信息（动效性格/配图气质/双调色板）
    swissLabel.closest("button")!.click();
    expect(await screen.findByText("动效性格")).toBeTruthy();
    expect(screen.getByText(/精确干脆/)).toBeTruthy();
    expect(screen.getByText("配图气质")).toBeTruthy();
    expect(screen.getByText(/几何精确/)).toBeTruthy();
    expect(screen.getByText("亮色调色板")).toBeTruthy();
    expect(screen.getByText("暗色调色板")).toBeTruthy();
    // 关闭弹窗
    screen.getByText(/风格库为只读投影/);
    const overlay = document.querySelector(".fixed.inset-0.z-50") as HTMLElement;
    overlay.click();
    expect(await screen.findByText("瑞士国际主义（红黑栅格）")).toBeTruthy();
  });

  it("旧服务端投影缺 motion/imagery 时不崩溃（归一化兜底，版本混装窗口期）", async () => {
    // 模拟旧 dispatchAction 响应：无 motion/imagery 字段
    const legacyPayload = {
      styles: [
        {
          key: "classic",
          label: "经典（青玉×秋金）",
          forceDark: false,
          decor: "tick",
          palettes: {
            light: { bg: "#f6f8f7", card: "#ffffff", fg: "#17231f", subtle: "#5c6b66", brand: "#0d9488", brandSoft: "#dcf2ee", gold: "#a16207", border: "#e3e9e7", muted: "#eef2f1" },
            dark: { bg: "#0f1613", card: "#182420", fg: "#e8efec", subtle: "#9aaba5", brand: "#2dd4bf", brandSoft: "#1d3a34", gold: "#eab308", border: "#25332e", muted: "#1c2a25" },
          },
        },
      ],
      total: 1,
    };
    stubFetch([{ match: (url) => url.includes("/api/apps/ppt/action"), body: legacyPayload }]);
    render(<PptWorkspace data={null} onClose={() => {}} sessionId="s1" appId="ppt" />);

    screen.getByText("风格库").click();
    const card = await screen.findByText("经典（青玉×秋金）");
    // 点击卡片 → 弹窗打开且无 crash（motion/imagery 走兜底）
    card.closest("button")!.click();
    expect(await screen.findByText("动效性格")).toBeTruthy();
    expect(screen.getByText("配图气质")).toBeTruthy();
    expect(screen.getByText("切页动效：淡入")).toBeTruthy(); // 缺省 fallback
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
