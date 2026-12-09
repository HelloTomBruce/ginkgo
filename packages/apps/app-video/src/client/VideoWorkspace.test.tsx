/**
 * @vitest-environment jsdom
 *
 * VideoWorkspace 工作台骨架测试（request 全 fake，零网络）：
 * 1. Tab 面完整（7 个标签）+ 概览空态；
 * 2. Tab 切换驱动对应动作加载（变量 Tab 空态 / 故事板 Tab 空态）；
 * 3. request fake 按 action 分发，断言动作网关调用形态（payload 透传）。
 *
 * 卡片宽进严出与选择动作见 proposalCards.test.tsx；此处只锁工作台壳。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VideoWorkspace } from "./VideoWorkspace";

/** 按 action 分发的动作网关 fake：默认空清单；可注入覆盖 */
function makeRequest(
  overrides: Record<string, Record<string, unknown>> = {}
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) ?? "{}") as { action?: string };
    const action = body.action ?? "";
    const payload =
      overrides[action] ??
      ({ ok: true, projects: [], renders: [], snapshots: [], groups: [], warnings: [] } as Record<string, unknown>);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

afterEach(cleanup);

describe("VideoWorkspace 工作台骨架", () => {
  it("Tab 面完整 + 概览空态（沙箱无工程）", async () => {
    const request = makeRequest();
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={request} data={{}} onClose={() => {}} />);
    for (const label of ["概览", "预览", "故事板", "变量", "时间线", "检查", "成片"]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    await waitFor(() => expect(screen.getByText(/沙箱内还没有 HyperFrames 工程/)).toBeTruthy());
    // 挂载即拉清单：projects/renders/snapshots 三动作已发
    const called = vi.mocked(request).mock.calls.map(([, init]) => (JSON.parse((init?.body as string) ?? "{}") as { action?: string }).action);
    expect(called).toContain("video_list_projects");
    expect(called).toContain("video_list_renders");
    expect(called).toContain("video_list_snapshots");
  });

  it("变量 Tab：空声明显示引导文案；动作经 payload 透传", async () => {
    const request = makeRequest();
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={request} data={{}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText("变量").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText("变量")[0]);
    await waitFor(() => expect(screen.getByText(/工程还没有声明变量/)).toBeTruthy());
    const bodies = vi.mocked(request).mock.calls.map(([, init]) => JSON.parse((init?.body as string) ?? "{}") as { action?: string; payload?: Record<string, unknown> });
    const varsCall = bodies.find((b) => b.action === "video_list_variables");
    expect(varsCall).toBeTruthy();
    expect(varsCall?.payload).toEqual({}); // 清单类动作 payload 为空对象
  });

  it("变量 Tab：有声明时按文件分组渲染表单控件", async () => {
    const request = makeRequest({
      video_list_variables: {
        ok: true,
        project: "intro-video",
        groups: [
          {
            file: "index.html",
            compositionId: "main",
            vars: [
              { id: "headline", type: "string", label: "标题文案", default: "你好" },
              { id: "accent", type: "color", label: "强调色", default: "#C9A227" },
              { id: "speed", type: "number", label: "速度", default: 1, min: 0.5, max: 3 },
              { id: "loopBg", type: "boolean", label: "循环", default: false },
              { id: "frame", type: "enum", label: "画框", default: "biennale-yellow", options: [{ value: "biennale-yellow" }, { value: "bold-poster" }] },
            ],
          },
        ],
        warnings: [],
      },
    });
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={request} data={{}} onClose={() => {}} />);
    fireEvent.click(screen.getAllByText("变量")[0]);
    await waitFor(() => expect(screen.getByTestId("video-var-headline")).toBeTruthy());
    // 5 类型控件齐备
    expect(screen.getByTestId("video-var-headline").querySelector("input")).toBeTruthy();
    expect(screen.getByTestId("video-var-accent").querySelector("input[type=color]")).toBeTruthy();
    expect(screen.getByTestId("video-var-speed").querySelector("input[type=number]")).toBeTruthy();
    expect(screen.getByTestId("video-var-loopBg").querySelector("input[type=checkbox]")).toBeTruthy();
    expect(screen.getByTestId("video-var-frame").querySelector("[role=combobox]")).toBeTruthy();
    expect(screen.getByText("合成 main")).toBeTruthy();
  });

  it("故事板 Tab：空清单显示引导文案", async () => {
    const request = makeRequest();
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={request} data={{}} onClose={() => {}} />);
    fireEvent.click(screen.getAllByText("故事板")[0]);
    await waitFor(() => expect(screen.getByText(/暂无关键帧/)).toBeTruthy());
  });

  it("工程选择器：多工程时渲染；选中后 action 透传 project；单工程不渲染", async () => {
    const request = makeRequest({
      video_list_projects: {
        ok: true,
        projects: [
          { dir: "proj-a", title: "产品介绍片" },
          { dir: "proj-b", title: "入门教程" },
        ],
      },
    });
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={request} data={{}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("video-project-select")).toBeTruthy());
    expect(screen.getByTestId("video-project-select").textContent).toContain("自动（登记顺序）"); // 缺省自动

    // 选中 proj-b（自绘下拉：点开面板再点选项）：后续动作携带 project
    fireEvent.click(screen.getByTestId("video-project-select"));
    fireEvent.click(screen.getByRole("option", { name: "入门教程" }));
    await waitFor(() => {
      const bodies = vi.mocked(request).mock.calls.map(([, init]) => JSON.parse((init?.body as string) ?? "{}") as { action?: string; payload?: Record<string, unknown> });
      const refreshed = bodies.filter((b) => b.action === "video_list_renders");
      expect(refreshed.at(-1)?.payload?.project).toBe("proj-b");
      // 回归锁：切换工程只允许「初始 1 次 + effect 按新工程重拉 1 次」共 2 次。
      // 若 switchProject 再手动 loadData（旧闭包 project），会出现 3 次且首击废波
      expect(refreshed).toHaveLength(2);
      expect(refreshed[0]?.payload?.project).toBeUndefined(); // 初始拉取无 project
    });

    // 单工程：不渲染选择器（降噪）
    const single = makeRequest({ video_list_projects: { ok: true, projects: [{ dir: "only-one", title: "唯一工程" }] } });
    cleanup();
    render(<VideoWorkspace appId="video" sessionId="sess-ui" request={single} data={{}} onClose={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId("video-project-select")).toBeNull());
  });
});
