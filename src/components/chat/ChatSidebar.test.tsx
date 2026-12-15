import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ChatSidebar } from "./ChatSidebar";
import { getApp } from "@/lib/apps/registry";
import type { AppDefinition } from "@/types/app";
import type { DashboardSummary } from "@ginkgolab/components/dashboard";

// Phase 4：dev 客户端通道注册种子应用的 index 定义（环境单例不再预置内置字典）
import { registerWorkspaceAppsForClient } from "@/lib/apps/workspaceAppsClientDev";
registerWorkspaceAppsForClient();

// 看板 tab 是应用声明（sidebarTabs 契约，analytics 声明形态）——宿主渲染
// 声明的任意 tab；测试用声明化 stub 而非具体应用定义（迁出后 registry 仅 general）
const DASHBOARD_TAB_APP = {
  ...getApp("general")!,
  client: {
    ...getApp("general")!.client,
    sidebarTabs: [
      { key: "dashboards", label: "看板", icon: "LayoutGrid" },
      { key: "presets", label: "推荐", icon: "Compass" },
    ],
    // 快捷动作声明（Component 弹层交宿主管理——analytics 声明形态）
    sidebarQuickActions: [
      { key: "methodology", label: "分析方法论", icon: "BookOpen", Component: () => null },
    ],
  },
};

const baseProps = {
  // 当前应用由宿主组合根解析后传入（非内置应用不在客户端打包期 registry）
  currentApp: DASHBOARD_TAB_APP,
  sessions: [],
  currentSessionId: "s1",
  editingSessionId: null,
  editingTitleText: "",
  dashboards: [] as DashboardSummary[],
  onPreviewDashboard: vi.fn(),
  onReanalyzeDashboard: vi.fn(),
  onRenameDashboard: vi.fn(),
  onDeleteDashboard: vi.fn(),
  onExportDashboard: vi.fn(),
  onImportDashboard: vi.fn(),
  onCreateNewChat: vi.fn(),
  onSelectSession: vi.fn(),
  onStartRename: vi.fn(),
  onSaveRename: vi.fn(),
  onDeleteSession: vi.fn(),
  onEditTitleChange: vi.fn(),
  onCancelEdit: vi.fn(),
  onPresetSelect: vi.fn(),
  presetQueries: [
    { id: "trend", title: "趋势与同比环比", query: "核心指标走势如何？" },
  ],
  onToggleRawLang: vi.fn(),
  onToggleDashboardTemplate: vi.fn(),
  onCreateDashboardFromTemplate: vi.fn(),
  onOpenAction: vi.fn(),
};

const SUMMARY: DashboardSummary = {
  id: "dash_ab12cd34",
  title: "Bug 收敛漏斗",
  prompt: "本迭代 Bug 收敛情况如何",
  sourceNames: ["GitLab"],
  origin: { sessionId: "s1", messageId: "m1" },
  createdAt: 100,
  updatedAt: 200,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function switchToDashboards() {
  fireEvent.click(screen.getByRole("tab", { name: /看板 \(0\)|看板 \(\d+\)/ }));
}

describe("ChatSidebar 看板库 tab", () => {
  it("三个 tab 渲染且默认在历史", () => {
    render(<ChatSidebar {...baseProps} />);
    expect(screen.getByRole("tab", { name: /历史 \(0\)/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /看板 \(0\)/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /推荐/ })).toBeInTheDocument();
    // 默认历史视图：看不到看板库空态文案
    expect(screen.queryByText(/还没有收藏的看板/)).not.toBeInTheDocument();
  });

  it("空态引导文案", () => {
    render(<ChatSidebar {...baseProps} />);
    switchToDashboards();
    expect(screen.getByText(/还没有收藏的看板/)).toBeInTheDocument();
  });

  it("列表项展示标题/prompt 摘要/源名称；点击条目触发预览", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    expect(screen.getByText("Bug 收敛漏斗")).toBeInTheDocument();
    expect(screen.getByText("本迭代 Bug 收敛情况如何")).toBeInTheDocument();
    expect(screen.getByText(/GitLab/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Bug 收敛漏斗"));
    expect(props.onPreviewDashboard).toHaveBeenCalledWith("dash_ab12cd34");
  });

  /** 打开看板卡片的「...」菜单（其余操作均收纳其中） */
  function openItemMenu() {
    fireEvent.click(
      screen.getByRole("button", { name: /看板 Bug 收敛漏斗 更多操作/ })
    );
  }

  it("重新分析收纳在菜单中：携带 prompt 且不冒泡触发预览", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    openItemMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /重新分析 Bug 收敛漏斗/ }));
    expect(props.onReanalyzeDashboard).toHaveBeenCalledWith(
      "本迭代 Bug 收敛情况如何",
      "s1"
    );
    expect(props.onPreviewDashboard).not.toHaveBeenCalled();
  });

  it("无 prompt 的条目菜单中重新分析禁用", () => {
    const props = {
      ...baseProps,
      dashboards: [{ ...SUMMARY, prompt: undefined }],
    };
    render(<ChatSidebar {...props} />);
    switchToDashboards();
    openItemMenu();
    expect(
      screen.getByRole("menuitem", { name: /重新分析 Bug 收敛漏斗/ })
    ).toBeDisabled();
  });

  it("行内重命名：菜单进入编辑 → 保存调用 onRenameDashboard", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    openItemMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /重命名看板 Bug 收敛漏斗/ }));
    const input = screen.getByRole("textbox", { name: /重命名看板 Bug 收敛漏斗/ });
    fireEvent.change(input, { target: { value: "月度报告" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onRenameDashboard).toHaveBeenCalledWith(
      "dash_ab12cd34",
      "月度报告"
    );
  });

  it("删除在菜单内二次确认，且不冒泡", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    openItemMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /删除看板 Bug 收敛漏斗/ }));
    expect(props.onDeleteDashboard).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("menuitem", { name: /确认删除看板 Bug 收敛漏斗/ })
    );
    expect(props.onDeleteDashboard).toHaveBeenCalledWith("dash_ab12cd34");
    expect(props.onPreviewDashboard).not.toHaveBeenCalled();
  });

  it("条目导出收纳在菜单中：触发 onExportDashboard 且不冒泡", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    openItemMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /导出看板 Bug 收敛漏斗/ }));
    expect(props.onExportDashboard).toHaveBeenCalledWith("dash_ab12cd34");
    expect(props.onPreviewDashboard).not.toHaveBeenCalled();
  });

  it("菜单交互：菜单外点击关闭；Escape 关闭；确认态随关闭复位", () => {
    const props = { ...baseProps, dashboards: [SUMMARY] };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    // 打开菜单 → 菜单外点击关闭
    openItemMenu();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 再次打开 → Escape 关闭
    openItemMenu();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 删除确认态随菜单关闭复位（重开后仍是「删除收藏」而非「确认删除」）
    openItemMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /删除看板 Bug 收敛漏斗/ }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    openItemMenu();
    expect(
      screen.getByRole("menuitem", { name: /删除看板 Bug 收敛漏斗/ })
    ).toBeInTheDocument();
    expect(props.onDeleteDashboard).not.toHaveBeenCalled();
  });

  it("导入：选择文件后回调 onImportDashboard，且可重复选择同一文件", () => {
    const props = { ...baseProps };
    render(<ChatSidebar {...props} />);
    switchToDashboards();

    const input = screen.getByLabelText("导入看板快照文件");
    const file = new File([JSON.stringify({ dsl: "root = Root([])" })], "a.ginkgo.json", {
      type: "application/json",
    });
    fireEvent.change(input, { target: { files: [file] } });
    expect(props.onImportDashboard).toHaveBeenCalledWith(file);
    // value 被清空：同一文件可再次触发
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { files: [file] } });
    expect(props.onImportDashboard).toHaveBeenCalledTimes(2);
  });
});

describe("ChatSidebar 底部功能栏", () => {
  it("「分析方法论」按钮触发 onOpenAction(methodology)（Component 弹层交宿主管理）", () => {
    const props = { ...baseProps };
    render(<ChatSidebar {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "分析方法论" }));
    expect(props.onOpenAction).toHaveBeenCalledWith("methodology");
  });

  it("当宿主传入通用助手的声明时，隐藏数据分析特有的看板 Tab 与方法论入口", () => {
    const props = {
      ...baseProps,
      activeAppId: "general",
      currentApp: getApp("general")!,
    };
    render(<ChatSidebar {...props} />);

    expect(screen.queryByText(/看板 \(/)).toBeNull();
    expect(screen.queryByText("分析方法论")).toBeNull();
    expect(screen.getByText("通用智能助手")).toBeDefined();
  });

  it("单视图应用（未声明 sidebarTabs）不渲染分段壳，会话列表直接展示（评审补充项）", () => {
    // 孤分段「历史 (N)」点击永远无操作——appTabs 为空时整个 tablist 不渲染。
    // 用投影对象（与 ppt 用例同模式），不依赖测试期 registry 解析
    const videoProjection = {
      manifest: { id: "video", name: "视频创作工坊" },
      client: { sidebarTabs: [] },
      server: {},
    } as unknown as AppDefinition;
    const props = {
      ...baseProps,
      activeAppId: "video",
      currentApp: videoProjection,
    };
    render(<ChatSidebar {...props} />);

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    // 历史视图内容不受影响：新建会话入口与搜索框直接可见
    expect(screen.getByRole("button", { name: /新建会话/ })).toBeInTheDocument();
  });

  it("非内置应用（演示工坊投影声明）不回落 analytics：无方法论/可视化组件入口，仅渲染自己声明的 Tab", () => {
    // 非内置应用不在客户端打包期 registry：侧栏只渲染宿主传入的声明，
    // 锁定「不得自行经 appRegistry 解析回落默认应用」的契约
    const pptProjection = {
      manifest: { id: "ppt", name: "演示工坊" },
      client: {
        sidebarTabs: [{ key: "presets", label: "推荐", icon: "Compass" }],
      },
      server: {},
    } as unknown as AppDefinition;
    const props = {
      ...baseProps,
      activeAppId: "ppt",
      currentApp: pptProjection,
    };
    render(<ChatSidebar {...props} />);

    expect(screen.queryByText("分析方法论")).toBeNull();
    expect(screen.queryByText("可视化组件")).toBeNull();
    expect(screen.queryByText(/看板 \(/)).toBeNull();
    expect(screen.getByRole("tab", { name: /推荐/ })).toBeInTheDocument();
  });

  it("通用智能助手展示自治的推荐预设指令与描述（推荐列表由宿主组装后传入）", () => {
    const props = {
      ...baseProps,
      activeAppId: "general",
      currentApp: getApp("general")!,
      // 宿主已按 general 声明的 presetQueries 组装（本组件零应用语义）
      presetQueries: [
        { id: "preset-0", title: "代码工程", query: "帮我审查并重构一段代码，提升可维护性" },
      ],
    };
    render(<ChatSidebar {...props} />);

    fireEvent.click(screen.getByRole("tab", { name: /推荐/ }));
    expect(screen.getByText("常用指令与探索场景")).toBeInTheDocument();
    expect(screen.getByText(/帮我审查并重构一段代码/)).toBeInTheDocument();
  });

  it("支持侧栏展开/收起切换与状态响应", () => {
    const onToggleCollapse = vi.fn();
    const { rerender } = render(
      <ChatSidebar {...baseProps} isCollapsed={false} onToggleCollapse={onToggleCollapse} />
    );

    const collapseBtn = screen.getByRole("button", { name: "收起侧边栏" });
    expect(collapseBtn).toBeInTheDocument();
    fireEvent.click(collapseBtn);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    // 重新渲染为已收起状态
    rerender(
      <ChatSidebar {...baseProps} isCollapsed={true} onToggleCollapse={onToggleCollapse} />
    );
    const aside = screen.getByRole("complementary", { hidden: true });
    expect(aside).toHaveAttribute("aria-hidden", "true");
    expect(aside.className).toContain("-ml-72");
  });

  it("当传入 onOpenAppStore 时，可通过 AppSwitcher 触发应用中心打开", () => {
    const onOpenAppStore = vi.fn();
    render(<ChatSidebar {...baseProps} onOpenAppStore={onOpenAppStore} />);

    const switcherBtn = screen.getByTestId("app-switcher-button");
    fireEvent.click(switcherBtn);

    const storeBtn = screen.getByTestId("open-app-store-button");
    expect(storeBtn).toBeInTheDocument();
    fireEvent.click(storeBtn);

    expect(onOpenAppStore).toHaveBeenCalledTimes(1);
  });
});

describe("ChatSidebar 会话二次确认、输出态与置顶", () => {
  const S1 = {
    id: "sess_11111111",
    appId: "analytics",
    title: "第一条会话",
    createdAt: 1000,
    updatedAt: 2000,
    messageCount: 2,
  };
  const S2 = {
    id: "sess_22222222",
    appId: "analytics",
    title: "第二条会话",
    createdAt: 1000,
    updatedAt: 1500,
    messageCount: 1,
  };

  it("删除会话弹出二次确认框：取消不删除，确认后才触发 onDeleteSession", () => {
    const onDeleteSession = vi.fn();
    const onSelectSession = vi.fn();
    render(
      <ChatSidebar
        {...baseProps}
        sessions={[S1, S2]}
        currentSessionId={S1.id}
        onDeleteSession={onDeleteSession}
        onSelectSession={onSelectSession}
      />
    );

    const deleteBtns = screen.getAllByRole("button", { name: "删除会话" });
    fireEvent.click(deleteBtns[0]);

    // 点击删除不触发选择与直接删除
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(onDeleteSession).not.toHaveBeenCalled();
    expect(screen.getByText("确认删除会话")).toBeInTheDocument();
    expect(screen.getByText(/确定删除会话「第一条会话」吗/)).toBeInTheDocument();

    // 点击取消关闭确认框且不删除
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByText("确认删除会话")).not.toBeInTheDocument();
    expect(onDeleteSession).not.toHaveBeenCalled();

    // 再次点击删除 → 点击确认删除
    fireEvent.click(screen.getAllByRole("button", { name: "删除会话" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
    expect(onDeleteSession).toHaveBeenCalledWith(expect.anything(), S1.id);
  });

  it("正在输出的会话渲染明显输出中标识与动画样式", () => {
    render(
      <ChatSidebar
        {...baseProps}
        sessions={[S1, S2]}
        currentSessionId={S1.id}
        streamingSessionIds={new Set([S2.id])}
      />
    );

    const badge = screen.getByTestId(`session-streaming-badge-${S2.id}`);
    expect(badge).toHaveTextContent("输出中");
    expect(screen.getByText("正在生成回复…")).toBeInTheDocument();
    const row = badge.closest("[data-streaming='true']");
    expect(row).not.toBeNull();
  });

  it("支持会话置顶排序与点击置顶按钮回调", () => {
    const onTogglePinSession = vi.fn();
    render(
      <ChatSidebar
        {...baseProps}
        sessions={[S1, { ...S2, pinnedAt: 5000 }]}
        currentSessionId={S1.id}
        onTogglePinSession={onTogglePinSession}
      />
    );

    // S2 虽然 updatedAt 更小但 pinnedAt 存在，应排在第一
    const titles = screen
      .getAllByText(/第一条会话|第二条会话/)
      .map((el) => el.textContent);
    expect(titles).toEqual(["第二条会话", "第一条会话"]);

    fireEvent.click(screen.getByRole("button", { name: "取消置顶会话" }));
    expect(onTogglePinSession).toHaveBeenCalledWith(expect.anything(), S2.id);

    fireEvent.click(screen.getByRole("button", { name: "置顶会话" }));
    expect(onTogglePinSession).toHaveBeenCalledWith(expect.anything(), S1.id);
  });

  it("新建工作区选择器优先：点击即唤起系统选择框，选中后自动挂载建会话", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push(`${method} ${url}`);
      if (url.startsWith("/api/workspaces") && method === "GET") {
        return json({ workspaces: [] });
      }
      if (url === "/api/workspace/pick-folder" && method === "POST") {
        return json({
          success: true,
          workspace: { id: "ws_new", name: "demo", path: "/tmp/demo" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onCreateNewChat = vi.fn();

    try {
      // workspaceMount 是应用声明能力：general 声明了，analytics 未声明
      render(
        <ChatSidebar
          {...baseProps}
          currentApp={getApp("general")!}
          onCreateNewChat={onCreateNewChat}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: /新建工作区/ }));

      // 选择器优先：点击瞬间就 POST pick-folder（不带 path），不先弹手输对话框
      await waitFor(() => {
        expect(calls.filter((c) => c.includes("pick-folder"))).toHaveLength(1);
      });
      expect(screen.queryByText("目录绝对路径")).not.toBeInTheDocument();
      expect(
        JSON.parse(String(fetchMock.mock.calls.find(([url]) => String(url) === "/api/workspace/pick-folder")?.[1]?.body))
      ).toMatchObject({ appId: expect.any(String) });

      // 选中 → 自动挂载 + 建会话，全程无需手输
      await waitFor(() =>
        expect(onCreateNewChat).toHaveBeenCalledWith({ workspaceId: "ws_new" })
      );
      expect(screen.queryByText("目录绝对路径")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("选择框快速取消（疑似未获焦点被系统取消）→ 回退手输对话框并附提示", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/workspaces") && method === "GET") {
        return json({ workspaces: [] });
      }
      if (url === "/api/workspace/pick-folder" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        // 带显式路径 = 手输挂载；不带 = 唤起选择器（模拟无焦点环境立刻取消）
        if (body.path) {
          return json({
            success: true,
            workspace: { id: "ws_manual", name: "manual", path: body.path },
          });
        }
        return json({ canceled: true });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onCreateNewChat = vi.fn();

    try {
      render(
        <ChatSidebar
          {...baseProps}
          currentApp={getApp("general")!}
          onCreateNewChat={onCreateNewChat}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: /新建工作区/ }));

      // 快取消（<2s，人类不可能完成选择）→ 回退对话框且显示原因提示，不静默
      expect(await screen.findByText("目录绝对路径")).toBeInTheDocument();
      expect(
        screen.getByText(/系统选择框未能唤起/)
      ).toBeInTheDocument();

      // 手输路径仍可完成挂载
      fireEvent.change(screen.getByLabelText("目录绝对路径"), {
        target: { value: "/tmp/demo" },
      });
      fireEvent.click(screen.getByRole("button", { name: "挂载工作区" }));

      await waitFor(() =>
        expect(onCreateNewChat).toHaveBeenCalledWith({ workspaceId: "ws_manual" })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("慢取消（真人取消）→ 静默关闭，不弹回退对话框", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    // 受控 fetch：由测试决定何时返回取消，配合 Date.now spy 构造 >2s 的真实耗时
    // （不声明未用参数：fetchMock 只消费 resolve 回调，入参签名由 stubGlobal 兜住）
    let resolveFetch!: (v: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    let fakeNow = 50_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const onCreateNewChat = vi.fn();

    try {
      render(
        <ChatSidebar
          {...baseProps}
          currentApp={getApp("general")!}
          onCreateNewChat={onCreateNewChat}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: /新建工作区/ }));
      await waitFor(() => expect(resolveFetch).toBeDefined());

      // 5 秒后返回取消 = 人类有充足时间完成选择的真实取消
      fakeNow += 5_000;
      resolveFetch(json({ canceled: true }));

      // 静默关闭：按钮恢复可用（选择中…消失），对话框不打开，无任何提示文案
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: /新建工作区/ })
        ).toBeEnabled()
      );
      expect(screen.queryByText("目录绝对路径")).not.toBeInTheDocument();
      expect(screen.queryByText(/系统选择框未能唤起/)).not.toBeInTheDocument();
      expect(onCreateNewChat).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("支持工作区置顶操作并重排工作区顺序", async () => {
    const mockWorkspaces = [
      { id: "ws_default", appId: "analytics", name: "默认工作区", createdAt: 100, updatedAt: 100 },
      { id: "ws_proj_a", appId: "analytics", name: "项目甲", path: "/tmp/a", createdAt: 200, updatedAt: 200 },
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/workspaces") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ workspaces: mockWorkspaces }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/workspaces" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        const target = mockWorkspaces.find((w) => w.id === body.id);
        if (target) {
          (target as { pinnedAt?: number }).pinnedAt = body.pinned ? Date.now() : undefined;
        }
        return new Response(JSON.stringify({ workspace: target }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      render(<ChatSidebar {...baseProps} sessions={[S1]} currentSessionId={S1.id} />);

      const projHeader = await screen.findByText("项目甲");
      expect(projHeader).toBeInTheDocument();

      const pinProjBtn = screen.getByRole("button", { name: "置顶工作区 项目甲" });
      fireEvent.click(pinProjBtn);

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/workspaces",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ id: "ws_proj_a", pinned: true }),
        })
      );

      // 置顶后「项目甲」应排在「默认工作区」前面
      const wsLabels = screen
        .getAllByText(/默认工作区|项目甲/)
        .map((el) => el.textContent);
      expect(wsLabels).toEqual(["项目甲", "默认工作区"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
