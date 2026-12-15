import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useChat } from "@ai-sdk/react";
import ChatDashboard from "../ChatDashboard";
import { DEFAULT_WELCOME_MESSAGE } from "@/lib/sessionStorage";
import {
  installSessionServer,
  makeSessionRecord,
} from "@/test/mockSessionApi";
import { appRegistry } from "@/lib/apps/registry";
import { resetAppClientModuleCacheForTesting } from "@/hooks/useAppClientEntry";
import type {
  AppQuickActionModalProps,
  AppWorkspaceProps,
} from "@ginkgolab/app-sdk";
import type { AppInputAccessoryProps } from "@ginkgolab/app-sdk";
import { normalizeLegacyMessage } from "@/lib/uiMessage";
import { useState } from "react";

/**
 * 数据源选择器 stub（analytics 迁出后，InputAccessory 插槽的宿主侧最小镜像）：
 * DOM 契约对齐真实 SourcePicker（「数据源」按钮 → 源 checkbox 列表 → 锁定提示），
 * 供激活 analytics 的流程用例驱动「锁定/解锁」装配断言。真实组件在 ginkgo-apps
 * 仓由应用测试覆盖。
 */
function StubSourcePicker({
  sources = [],
  selected,
  onChange,
  disabled,
}: AppInputAccessoryProps & {
  sources?: Array<{ id: string; name: string; enabled?: boolean }>;
}) {
  const [open, setOpen] = useState(false);
  const sel = selected ?? [];
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)}>
        数据源
      </button>
      {open && (
        <div>
          {sources.map((src) => (
            <label key={src.id}>
              <input
                type="checkbox"
                aria-label={src.name}
                checked={sel.includes(src.id)}
                disabled={disabled}
                onChange={() => {
                  if (disabled) return;
                  onChange?.(
                    sel.includes(src.id)
                      ? sel.filter((x) => x !== src.id)
                      : [...sel, src.id]
                  );
                }}
              />
              {src.name}
            </label>
          ))}
          {disabled && <span>已锁定：会话开始后数据源不可更改</span>}
        </div>
      )}
    </div>
  );
}

// analytics 已迁出 ginkgo-apps（dev 通道注册表仅 general）——激活 analytics 的
// 领域流程用例（数据源/规划卡/重新分析）需要一个可解析的客户端定义。此处按
// 其 clientContract 声明形态挂 stub（模块级注册可幸存挂载期
// registerWorkspaceAppsForClient 重入——initFromConfig 只重置顺序/启用态，
// 不反注册既有定义）；默认流程用例走 general，不受影响。
appRegistry.register(
  {
    manifest: {
      id: "analytics",
      name: "智能数据分析师",
      description: "test stub",
      icon: "Bot",
      version: "0.3.0",
    },
    client: {
      welcomeMessage: "欢迎使用智能数据分析师",
      defaultSessionTitle: "营销获客与商业分析会话",
      presetQueries: [
        // 推荐项（预设场景用例点击项）：真实形态由 resolvePresetQueries 插槽
        // 运行时解析（方法卡合并集），stub 用静态回落
        { id: "explore-metrics", text: "分析核心指标近半年逐月走势如何", category: "探索分析" },
      ],
      hasWorkspace: true,
      workspaceView: "canvas",
      hasInputAccessory: true, // sources 透传门控（chatBodyWithSources）
      defaultInteractionMode: "plan",
      sidebarTabs: [
        { key: "dashboards", label: "看板", icon: "LayoutGrid" },
        { key: "presets", label: "推荐", icon: "Compass" },
      ],
      dashboardToolbar: { title: "动态看板", pin: true, favorite: true, exportPdf: true },
      InputAccessoryComponent: StubSourcePicker,
      messageExtensions: {
        planConfirm: {
          patterns: ["请确认以下分析方案", "澄清点说明", "分析思路确认"],
          label: "按此思路开始分析",
          actionPrompt: "请按上述已确认的分析思路开始执行。",
        },
      },
    },
    server: { requiresDataTools: true as const },
  },
  { enabled: true }
);

// useChat mock 构造器：vi.mock 工厂被提升到文件顶部，只能引用 vi.hoisted 产物与导入值（惰性求值）
const buildUseChatResult = vi.hoisted(
  () =>
    // v2 useChat 返回形状子集（messages 为宿主视图模型：role/content/id/annotations）
    (
      // mock 面放宽：视图子集与 UIMessage 字面量都接收（useChat mock 不做协议校验）
      messages: readonly unknown[],
      _data: unknown[] = []
    ) => {
      void _data; // 占位保留签名（v2 下 StreamData 走 onData，不再经工厂注入）
      return {
        messages,
        setMessages: vi.fn(),
        sendMessage: vi.fn(),
        regenerate: vi.fn(),
        stop: vi.fn(),
        resumeStream: vi.fn(),
        clearError: vi.fn(),
        addToolResult: vi.fn(),
        status: "ready" as const,
        error: undefined,
        id: "mock-chat",
      };
    }
);
const defaultUseChatResult = () => buildUseChatResult([DEFAULT_WELCOME_MESSAGE]);

// mock useChat：默认返回欢迎消息，避免真实网络流
vi.mock("@ai-sdk/react", () => ({
  useChat: vi.fn(() => buildUseChatResult([DEFAULT_WELCOME_MESSAGE])),
}));

// mock UiSpecRenderer：守护测试关注外壳结构。UiSpecRenderer 已是包根出口，
// 需 mock 根模块本身——importOriginal 展开保留 UiSpecToolProvider 等真实导出，
// 仅把渲染器替换为轻量 stub。
vi.mock("@ginkgolab/components", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  UiSpecRenderer: ({ content }: { content: string }) => (
    <div data-testid="ginkgo-renderer">{content}</div>
  ),
}));

describe("ChatDashboard 守护测试（重构行为锁定）", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let server: ReturnType<typeof installSessionServer>;

  beforeEach(() => {
    localStorage.clear();
    server = installSessionServer();
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    consoleErrorSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.mocked(useChat).mockImplementation(defaultUseChatResult as never);
  });

  /**
   * v2 提交面辅助：controller 自持输入态（空输入直接 return，不发消息），
   * 程序化提交前必须先真实填入文本。等待 bootstrap 完成（textarea 解除禁用）再填。
   * 用 textarea 标签定位：侧栏历史搜索框是页面上另一个 role=textbox。
   */
  async function fillChatInput(value: string) {
    const textarea = document.querySelector(
      "textarea"
    ) as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    await waitFor(() => expect(textarea).not.toBeDisabled());
    fireEvent.change(textarea as HTMLTextAreaElement, { target: { value } });
    return textarea as HTMLTextAreaElement;
  }

  it("渲染欢迎消息文本", async () => {
    render(<ChatDashboard />);
    // 会话 bootstrap 完成后 MessageList 才挂载（异步）
    expect(
      await screen.findByText(/我是本平台的智能助手/, { exact: false })
    ).toBeInTheDocument();
  });

  it("首屏空库：不自动创建会话（不 POST /api/sessions），欢迎屏就绪且不露出 registry 诊断文案", async () => {
    // 欢迎态模型：useChat 初始无消息（真实实现 initialMessages=[]），空库渲染欢迎屏
    vi.mocked(useChat).mockImplementation(() => buildUseChatResult([]) as never);
    render(<ChatDashboard />);

    const welcome = await screen.findByTestId("welcome-state");
    await waitFor(() =>
      expect(welcome).toHaveAttribute("data-welcome-state", "ready")
    );
    // 应用身份来自应用声明（默认应用 general），不是 registry 兜底定义
    expect(
      screen.getByRole("heading", { name: "通用智能助手" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/应用注册表暂不可用/)).toBeNull();

    const sessionPosts = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/sessions" &&
          (init?.method ?? "GET").toUpperCase() === "POST"
      );
    expect(sessionPosts).toHaveLength(0);
    expect(server.records.size).toBe(0);
  });

  it("欢迎态提交首条消息：先落库建空会话（不写欢迎语），再把 sessionId 随本轮请求下发", async () => {
    // v2 交互面：controller 自持输入态，提交收敛到 sendMessage（不再经 mock handleSubmit）
    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...buildUseChatResult([]), sendMessage }) as never
    );
    render(<ChatDashboard />);
    await screen.findByTestId("welcome-state");

    await fillChatInput("你好");
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);

    await waitFor(() => expect(sendMessage).toHaveBeenCalled());
    // 第一参数为 {text} 消息对象；options 另含 headers，body 用 objectContaining 锁关键域
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: expect.objectContaining({
          mode: "plan",
          sessionId: expect.any(String),
        }),
      })
    );

    const sessionPosts = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/sessions" &&
          (init?.method ?? "GET").toUpperCase() === "POST"
      );
    expect(sessionPosts).toHaveLength(1);
    const body = JSON.parse(String((sessionPosts[0][1] as RequestInit).body));
    // 欢迎语是界面空态，不得落库
    expect(body.messages).toEqual([]);
    expect(body.appId).toBe("general");
  });

  it("用户消息的图片附件渲染为缩略图（引用 URL 直连）", async () => {
    // bootstrap 恢复历史经 setMessages 注入 mock useChat —— 需要真正接收消息的有状态 mock
    const state: { messages: unknown[] } = { messages: [DEFAULT_WELCOME_MESSAGE] };
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          setMessages: vi.fn((m: unknown[]) => {
            state.messages = m;
          }),
          get messages() {
            return state.messages;
          },
        }) as never
    );
    const seeded = makeSessionRecord({
      appId: "general", // 默认应用（DEFAULT_APP_ID 已切 general）的会话
      title: "带图片消息的会话",
      messages: [
        DEFAULT_WELCOME_MESSAGE,
        {
          id: "u-img",
          role: "user",
          content: "这张图里有什么？",
          experimental_attachments: [
            {
              name: "shot.png",
              contentType: "image/png",
              url:
                "/api/workspace?appId=general&sessionId=seed-1" +
                "&filePath=attachments%2Fshot.png",
            },
          ],
        },
      ],
    });
    server.seed([seeded], seeded.id);
    // 附件会话属 general（默认应用）：显式激活保证 bootstrap 恢复该会话
    localStorage.setItem("ginkgo_active_app_id", "general");
    render(<ChatDashboard />);

    const thumb = await screen.findByAltText("shot.png");
    expect(thumb).toHaveAttribute("src", expect.stringContaining("attachments"));
    expect(thumb).toHaveAttribute("src", expect.stringContaining("/api/workspace"));
    expect(screen.getByText("这张图里有什么？")).toBeInTheDocument();
  });

  it("渲染侧边栏新建会话按钮与设置入口", () => {
    render(<ChatDashboard />);
    expect(screen.getByText("新建会话")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "设置" })
    ).toBeInTheDocument();
  });

  it("sendMessage options.body 透传当前会话 enabledSources（v2 无静态 body：随每次提交显式下发）", async () => {
    const session = makeSessionRecord({
      appId: "analytics", // 数据源选择是 analytics 领域流程
      title: "带数据源会话",
      enabledSources: ["postgres"],
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server.seed([session], session.id);

    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), sendMessage }) as never
    );
    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // bootstrap 完成后 activeSession 就绪；触发一次提交，断言本轮请求体携带会话数据源
    // （标题在侧栏列表与顶栏标题栏两处出现，用 findAllByText）
    await screen.findAllByText("带数据源会话");
    await fillChatInput("分析一下");
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    await waitFor(() => expect(sendMessage).toHaveBeenCalled());

    const options = sendMessage.mock.calls.at(-1)?.[1] as {
      body?: Record<string, unknown>;
    };
    expect(options?.body?.sources).toEqual(["postgres"]);
    expect(options?.body).not.toHaveProperty("gitlabUrl");
    expect(options?.body).not.toHaveProperty("gitlabToken");
  });

  it("会话开始后（已有用户消息）数据源选择器锁定为只读", async () => {
    // 会话已有对话内容（服务端种子的历史消息）：锁定数据源选择。
    // 有状态 mock：setMessages 真正更新 messages，新建会话后可验证解锁
    const state: { messages: unknown[] } = {
      messages: [DEFAULT_WELCOME_MESSAGE],
    };
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          setMessages: vi.fn((m: unknown[]) => {
            state.messages = m;
          }),
          get messages() {
            return state.messages;
          },
        }) as never
    );
    // 数据源列表可用，验证勾选框被禁用而非列表为空
    // （会话 API 走内存服务端，数据源列表走 fallback）
    server = installSessionServer(
      () =>
        new Response(
          JSON.stringify({
            sources: [
              { id: "postgres", name: "PostgreSQL 分析库", enabled: true },
              { id: "jira", name: "Jira MCP", enabled: true },
            ],
            health: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    );
    const seeded = makeSessionRecord({
      appId: "analytics",
      title: "已有对话的会话",
      messages: [
        DEFAULT_WELCOME_MESSAGE,
        { id: "u1", role: "user", content: "分析销售额" },
      ],
    });
    server.seed([seeded], seeded.id);
    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    fireEvent.click(screen.getByRole("button", { name: /数据源/ }));

    // bootstrap 把服务端历史消息同步进消息流后，选择器锁定
    const cb = await screen.findByLabelText("Jira MCP");
    await waitFor(() => expect(cb).toBeDisabled());
    expect(screen.getByText(/已锁定/)).toBeInTheDocument();
    // 新建会话（仅欢迎消息）应解锁
    fireEvent.click(screen.getByText("新建会话"));
    await waitFor(async () => {
      const cbFresh = await screen.findByLabelText("Jira MCP");
      expect(cbFresh).not.toBeDisabled();
    });
  });

  it("上下文用量条：初始状态常驻展示 0.0k 用量与当前模型窗口容量", async () => {
    render(<ChatDashboard />);
    await screen.findByText(/0\.0k \/ 128k（0%）/);
    expect(screen.getByText("上下文")).toBeInTheDocument();
  });

  it("上下文用量条：onData 实测 promptTokens（context_usage 流载荷）渲染百分比", async () => {
    render(<ChatDashboard />);
    await screen.findByText(/我是本平台的智能助手/, { exact: false });

    // v2：实测单步用量不再随 onFinish options.usage 下发，改经 data-ginkgo part（onData）
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onData?: (dataPart: unknown) => void;
    };
    config.onData?.({
      type: "data-ginkgo",
      data: { type: "context_usage", promptTokens: 64_000 },
    });

    // 默认模型 gpt-4o-mini → 窗口 128k；64000/128000 = 50%
    await screen.findByText(/64\.0k \/ 128k（50%）/);
    expect(screen.getByText("上下文")).toBeInTheDocument();
  });

  // TODO(user)：用量条展示 UI 已在重构中移除（deriveContextUsage 派生仍在），
  // 恢复展示后取消本 skip 并断言新 UI 文案
  it("上下文用量条：优先消费 data-ginkgo 流载荷中的 context_usage（真实单步峰值）", async () => {
    render(<ChatDashboard />);
    // v2：StreamData 数组改为 onData 回调逐条下发（dataPart 形状 {type:"data-ginkgo", data}）
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onData?: (dataPart: unknown) => void;
    };
    config.onData?.({
      type: "data-ginkgo",
      data: { type: "context_usage", promptTokens: 32_000 },
    });
    await screen.findByText(/32\.0k \/ 128k（25%）/);
    expect(screen.getByText("上下文")).toBeInTheDocument();
  });

  it("上下文用量条：当用户配置了自定义 contextWindow（如 1024000）时，依自定义容量渲染分母", async () => {
    localStorage.setItem("ginkgo_llm_context_window", "1024000");
    render(<ChatDashboard />);
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onData?: (dataPart: unknown) => void;
    };
    config.onData?.({
      type: "data-ginkgo",
      data: { type: "context_usage", promptTokens: 64_000 },
    });
    // 64000 / 1024000 = 6%
    await screen.findByText(/64\.0k \/ 1024k（6%）/);
    expect(screen.getByText("上下文")).toBeInTheDocument();
  });

  it("上下文用量条：当无 StreamData 且无 sessionPromptTokens 时，优先从历史消息 finops_cost 注解回溯真实单步实测值（防刷新闪降 3%）", async () => {
    vi.mocked(useChat).mockImplementation(
      () =>
        buildUseChatResult([
          DEFAULT_WELCOME_MESSAGE,
          { id: "m1", role: "user", content: "分析近30天趋势" },
          {
            id: "m2",
            role: "assistant",
            content: "好的，根据数据分析结果...",
            annotations: [
              {
                type: "finops_cost",
                model: "gpt-4o-mini",
                promptTokens: 32_000,
                completionTokens: 500,
                totalTokens: 32_500,
              },
            ],
          },
        ]) as never
    );
    render(<ChatDashboard />);
    // 32000 / 128000 = 25%，从历史消息注解回溯实测值，不回退到可见字符粗估
    await screen.findByText(/32\.0k \/ 128k（25%）/);
    expect(screen.getByText("上下文")).toBeInTheDocument();
  });

  it("会话生成中：输入区域展示停止按钮，点击触发 stop 并提示", async () => {
    const stopMock = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          // v2：isLoading 由 status 派生（submitted|streaming 在途），mock 直接给 streaming
          status: "streaming",
          stop: stopMock,
        }) as never
    );

    render(<ChatDashboard />);
    const stopBtn = screen.getByRole("button", { name: /停止生成/ });
    expect(stopBtn).toBeInTheDocument();
    fireEvent.click(stopBtn);
    expect(stopMock).toHaveBeenCalledTimes(1);
  });

  it("流式中切换会话：客户端脱钩落盘但不杀服务端任务（回切可续接）；迟到的 onFinish 不写入任何会话", async () => {
    const sessionA = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    const sessionB = makeSessionRecord({
      appId: "analytics",
      title: "会话乙",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server.seed([sessionA, sessionB], sessionA.id);

    const stopMock = vi.fn();
    const streamingMsgs = [
      DEFAULT_WELCOME_MESSAGE,
      { role: "user", content: "甲的问题" },
      { role: "assistant", content: "甲的部分回答" },
    ];
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          messages: streamingMsgs,
          status: "streaming",
          stop: stopMock,
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    // 先模拟一次发起（建立流式会话标记——否则 stopActiveStream 拿不到
    // activeId，旧代码的 server-stop 分支走不到，断言会空转），再切到会话乙。
    // 须等 bootstrap 完成（侧栏就绪）再提交，否则 currentSessionId 仍为 null
    await screen.findByText("会话乙");
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.click(screen.getByText("会话乙"));

    // 切换前客户端脱钩（停止订阅），且把流式进度落盘到原会话甲
    expect(stopMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      const saved = server.records.get(sessionA.id)?.messages as Array<{
        content?: string;
      }>;
      expect(saved?.some((m) => m.content === "甲的部分回答")).toBe(true);
    });

    // 关键回归：脱钩不得向服务端发送 action:stop——StreamHub 任务后台续跑，
    // 回切时 probe 重连续接（修复前此处杀任务导致「切走再切回输出中断」）
    const serverStops = vi.mocked(fetch).mock.calls.filter(([url, init]) => {
      if (String(url) !== "/api/analyze") return false;
      try {
        return (
          JSON.parse(String(init?.body ?? "{}")).action === "stop"
        );
      } catch {
        return false;
      }
    });
    expect(serverStops).toHaveLength(0);

    // 迟到的 onFinish（属于已被停掉的旧流）不得写入任何会话
    // （v2：onFinish 收单对象参数 {message}，消息为 UIMessage parts 形状）
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onFinish?: (o: { message?: unknown }) => void;
    };
    config?.onFinish?.({
      message: {
        id: "late",
        role: "assistant",
        parts: [{ type: "text", text: "迟到的旧流回答" }],
      },
    });
    const allSaved = [
      ...server.records.values(),
    ].flatMap((r) => r.messages as Array<{ content?: string }>);
    expect(allSaved.some((m) => m.content === "迟到的旧流回答")).toBe(false);
  });

  it("用户显式停止：客户端脱钩并通知服务端终止后台任务", async () => {
    const session = makeSessionRecord({
      appId: "analytics",
      title: "当前会话",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server.seed([session], session.id);

    const stopMock = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          // v2：isLoading 由 status 派生（submitted|streaming 在途），mock 直接给 streaming
          status: "streaming",
          stop: stopMock,
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    // 模拟一次发起（建立流式会话标记），随后点击停止
    // （isLoading 时发送按钮被停止按钮替换，表单本身仍在，直接从 DOM 取）
    await screen.findByRole("button", { name: /停止生成/ });
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.click(screen.getByRole("button", { name: /停止生成/ }));

    expect(stopMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      const serverStops = vi.mocked(fetch).mock.calls.filter(([url, init]) => {
        if (String(url) !== "/api/analyze") return false;
        try {
          return (
            JSON.parse(String(init?.body ?? "{}")).action === "stop" &&
            JSON.parse(String(init?.body ?? "{}")).sessionId === session.id
          );
        } catch {
          return false;
        }
      });
      expect(serverStops).toHaveLength(1);
    });
  });

  it("重连探测：hasTask（脱钩期间后台跑完）也触发重放收尾", async () => {
    const session = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server = installSessionServer((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/analyze") && method === "GET") {
        return new Response(
          JSON.stringify({ running: false, hasTask: true }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ error: "not mocked" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    });
    server.seed([session], session.id);

    const regenerate = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), regenerate }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // running=false 但 hasTask=true：终态保留窗内重连重放，尾巴内容落盘不丢
    // （v2：reload 包装内部走 regenerate，options 另含 headers，body 用 objectContaining 锁关键域）
    await waitFor(() => {
      expect(regenerate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({ mode: "plan", reconnect: true }),
        })
      );
    });
  });

  it("重连探测请求体合并 props.body（apiKey/baseURL/model 不丢失）", async () => {
    localStorage.setItem("ginkgo_llm_api_key", "sk-review-key");
    localStorage.setItem("ginkgo_llm_base_url", "https://api.example.com/v1");
    localStorage.setItem("ginkgo_llm_model", "review-model");
    const session = makeSessionRecord({
      appId: "analytics",
      title: "重连凭证会话",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server = installSessionServer((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/analyze") && method === "GET") {
        return new Response(
          JSON.stringify({ running: true, hasTask: false }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ error: "not mocked" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    });
    server.seed([session], session.id);
    const regenerate = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), regenerate }) as never
    );
    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    await waitFor(() => {
      expect(regenerate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            apiKey: "sk-review-key",
            baseURL: "https://api.example.com/v1",
            model: "review-model",
            reconnect: true,
            mode: "plan",
          }),
        })
      );
    });
  });

  it("表单提交被 preventDefault（v2 无 SDK handleSubmit，防整页刷新打断流）", async () => {
    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...buildUseChatResult([]), sendMessage }) as never
    );
    render(<ChatDashboard />);
    await screen.findByTestId("welcome-state");
    await fillChatInput("你好");
    const form = document.querySelector("form") as HTMLFormElement;
    const notPrevented = fireEvent.submit(form);
    expect(notPrevented).toBe(false);
  });

  it("空提交不建会话（输入与附件都为空直接返回）", async () => {
    vi.mocked(useChat).mockImplementation(() => buildUseChatResult([]) as never);
    render(<ChatDashboard />);
    await screen.findByTestId("welcome-state");
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    await new Promise((r) => setTimeout(r, 20));
    const posts = vi.mocked(fetch).mock.calls.filter(
      ([url, init]) =>
        String(url) === "/api/sessions" &&
        (init?.method ?? "GET").toUpperCase() === "POST"
    );
    expect(posts).toHaveLength(0);
  });

  it("上下文锚点准确性：onFinish 持久化消息时不得写入 token 锚点到 context（锚点仅服务端实测写入）", async () => {
    const session = makeSessionRecord({
      appId: "analytics",
      title: "锚点会话",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server.seed([session], session.id);

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    const form = (
      await screen.findByRole("button", { name: /发送/ })
    ).closest("form") as HTMLFormElement;
    // 提交建立流式会话标记（streamingSessionIdRef），模拟真实发起（空输入直接被
    // handleChatSubmit 守卫拦截，必须先填文本）
    await fillChatInput("查一下上下文用量");
    fireEvent.submit(form);

    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onFinish?: (o: { message?: unknown }) => void;
    };
    // v2：onFinish 收单对象参数，消息为 UIMessage（parts 形状），不再携带 usage——
    // 「累计 usage 混入锚点」的风险面在 API 层已被移除，这里锁定持久化仍不写 context
    config.onFinish?.({
      message: {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "分析完成" }],
      },
    });

    await waitFor(() => {
      const puts = vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, init]) =>
            String(url) === `/api/sessions/${session.id}` &&
            (init?.method ?? "GET").toUpperCase() === "PUT"
        );
      expect(puts.length).toBeGreaterThan(0);
      for (const [, init] of puts) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          context?: unknown;
        };
        // 回归：修复前会把累计 usage 写进 context.lastPromptTokens，
        // 覆盖服务端 handler 按最后一步单步实测写入的准确锚点
        expect(body).not.toHaveProperty("context");
      }
    });
  });

  it("切换会话时清空流式平台载荷（context_usage 不跨会话串显）", async () => {
    const sessionA = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    const sessionB = makeSessionRecord({
      appId: "analytics",
      title: "会话乙",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    server.seed([sessionA, sessionB], sessionA.id);

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // v2：StreamData 数组（setData）改为 controller 平台数据 state（onData 收集）。
    // 行为锁定改走可观测面：注入流载荷后用量条读数，随切会话归零
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onData?: (dataPart: unknown) => void;
    };
    config.onData?.({
      type: "data-ginkgo",
      data: { type: "context_usage", promptTokens: 32_000 },
    });
    await screen.findByText(/32\.0k \/ 128k（25%）/);

    fireEvent.click(await screen.findByText("会话乙"));

    // 回归：修复前流式载荷跨会话存续（SDK 从不清空），
    // 用量条继续显示会话甲的 token 峰值
    await screen.findByText(/0\.0k \/ 128k（0%）/);
    expect(screen.queryByText(/32\.0k/)).toBeNull();
  });

  it("重新分析切会话后：重连探测不得对已在途提交发起重连（防重复消费同一流）", async () => {
    const origin = makeSessionRecord({
      appId: "analytics",
      title: "原会话",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    const current = makeSessionRecord({
      appId: "analytics",
      title: "当前会话",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    installDashboardMock(origin.id);
    server.seed([origin, current], current.id);

    // v2：controller 的 append/reload 返回面包装均内部走 sendMessage/regenerate
    const sendMessage = vi.fn();
    const regenerate = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), sendMessage, regenerate }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    const reanalyzeBtn = await openDashboardPreview();
    fireEvent.click(reanalyzeBtn);

    // 重新分析的 append 已在途后，重连探测（running=true 由 installDashboardMock 的
    // /api/analyze fallback 提供）必须被「提交在途」守卫拦下
    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      const probes = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).startsWith("/api/analyze?sessionId=")
        );
      expect(probes.length).toBeGreaterThan(0);
    });
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("删除当前会话：需二次确认，确认后清空流式平台载荷且不影响其他会话（同族串显防御）", async () => {
    const sessionA = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
      createdAt: 2000,
      updatedAt: 2000,
    });
    const sessionB = makeSessionRecord({
      appId: "analytics",
      title: "会话乙",
      messages: [DEFAULT_WELCOME_MESSAGE],
      createdAt: 1000,
      updatedAt: 1000,
    });
    server.seed([sessionA, sessionB], sessionA.id);

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // v2：setData 面已移除，载荷清空走 controller 平台数据 state——
    // 行为锁定改走可观测面：确认弹窗单独不清载荷，确认删除后才清
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      onData?: (dataPart: unknown) => void;
    };
    config.onData?.({
      type: "data-ginkgo",
      data: { type: "context_usage", promptTokens: 32_000 },
    });
    await screen.findByText(/32\.0k \/ 128k（25%）/);

    // 列表按 pinnedAt/updatedAt 降序，首位即当前会话甲；首次点击只弹出二次确认框，不直接删除
    const deleteBtns = await screen.findAllByRole("button", {
      name: "删除会话",
    });
    fireEvent.click(deleteBtns[0]);
    expect(screen.getByText("确认删除会话")).toBeInTheDocument();
    // 仅弹出确认框不清空：用量读数保持不变
    expect(screen.getByText(/32\.0k \/ 128k（25%）/)).toBeInTheDocument();

    // 点击确认删除后触发真实删除与载荷清空（自动切换到会话乙，读数归零）
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await screen.findByText(/0\.0k \/ 128k（0%）/);
    expect(screen.queryByText(/32\.0k/)).toBeNull();
  });

  it("正在输出的会话：顶部标题栏和侧栏均展示明显输出中状态，切走后后台会话仍保留输出中标识", async () => {
    const sessionA = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
      createdAt: 2000,
      updatedAt: 2000,
    });
    const sessionB = makeSessionRecord({
      appId: "analytics",
      title: "会话乙",
      messages: [DEFAULT_WELCOME_MESSAGE],
      createdAt: 1000,
      updatedAt: 1000,
    });
    server.seed([sessionA, sessionB], sessionA.id);

    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          // v2：isLoading 由 status 派生（submitted|streaming 在途），mock 直接给 streaming
          status: "streaming",
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    await screen.findByText("会话乙");

    expect(screen.getByTestId("header-streaming-badge")).toHaveTextContent("输出中");
    expect(screen.getByTestId(`session-streaming-badge-${sessionA.id}`)).toHaveTextContent("输出中");

    // 提交一次以记录流式会话，再切到会话乙：会话甲脱钩进入后台续跑，侧栏仍保留"输出中"
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.click(screen.getByText("会话乙"));

    await waitFor(() => {
      expect(screen.getByTestId(`session-streaming-badge-${sessionA.id}`)).toHaveTextContent("输出中");
    });
  });

  it("useChat 配置：流式渲染合批 experimental_throttle=100（防增量风暴卡死主线程）", () => {
    render(<ChatDashboard />);
    const config = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      experimental_throttle?: number;
    };
    expect(config.experimental_throttle).toBe(100);
  });

  it("首次渲染无 React 错误 / hydration 告警", () => {
    render(<ChatDashboard />);
    const reactErrors = consoleErrorSpy.mock.calls.filter((args: unknown[]) =>
      args.some(
        (a: unknown) =>
          typeof a === "string" &&
          (a.includes("Hydrat") ||
            a.includes("hydrat") ||
            a.includes("did not match") ||
            a.includes("Error:"))
      )
    );
    expect(reactErrors).toEqual([]);
  });

  it("Plan-first 开关：默认开提交带 mode=plan；切到 Build 后提交带 mode=build", async () => {
    // v2 交互面：controller 自持输入态，提交收敛到 sendMessage（不再经 mock handleSubmit）
    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          ...defaultUseChatResult(),
          sendMessage,
        }) as never
    );

    render(<ChatDashboard />);
    // 默认开：输入框 placeholder 为「先出思路模式」提示
    const form = (
      await screen.findByPlaceholderText(/先出思路模式/)
    ).closest("form") as HTMLFormElement;

    // 默认开：plan（欢迎态首条提交会先落库建会话，sessionId 随本轮请求下发）
    await fillChatInput("你好");
    fireEvent.submit(form);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({
            mode: "plan",
            sessionId: expect.any(String),
          }),
        })
      )
    );

    // 关闭「先出思路」（输入框内无边框开关按钮，aria-pressed 标识态）
    const planToggle = screen.getByRole("button", { name: /先出思路/ });
    expect(planToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(planToggle);
    expect(planToggle).toHaveAttribute("aria-pressed", "false");
    // 首次提交后 controller 已清空输入态，重新填入再提交
    await fillChatInput("你好");
    fireEvent.submit(form);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({
            mode: "build",
            sessionId: expect.any(String),
          }),
        })
      )
    );
  });

  it("规划待确认（最后 assistant 含 PlanReviewCard）：键入答复保持 Plan（修订意见不是确认，全应用统一）；预设场景始终直出", async () => {
    // v2 交互面：controller 自持输入态（mock 的 input/setInput 不再被消费），
    // 提交收敛到 sendMessage；预设场景改断言真实输入框值
    const sendMessage = vi.fn();
    const messages = [
      DEFAULT_WELCOME_MESSAGE,
      { id: "u1", role: "user" as const, content: "分析各渠道 CAC" },
      {
        id: "a1",
        role: "assistant" as const,
        content:
          '思路如下：\n```ginkgo\nroot = Root([plan])\nplan = PlanReviewCard("CAC 分析思路确认", "各渠道对比", [], [{"title":"取数"}], [])\n```',
      },
    ];
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          // v2：controller 对消息做 UIMessage(parts) → 视图模型转换，content 形状
          // 字面量须经 normalizeLegacyMessage 归一（等价真实 SDK 的消息协议面）
          ...buildUseChatResult(messages.map(normalizeLegacyMessage) as never),
          sendMessage,
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // 打字答复规划（提交）→ 保持 Plan（修订意见不是确认；升级仅经确认按钮）
    const form = (
      await screen.findByRole("button", { name: /发送/ })
    ).closest("form") as HTMLFormElement;
    await fillChatInput("先补充一个对比维度");
    fireEvent.submit(form);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({
            mode: "plan",
            sessionId: expect.any(String),
          }),
        })
      )
    );

    // 预设场景：只填入输入框不直接发送（提交时与手输一致走常规判定）
    // （侧栏三 tab 改版后文案为「历史 / 看板 / 推荐」；推荐项由方法卡 presetQuery 生成）
    fireEvent.click(screen.getByText("推荐"));
    fireEvent.click(
      screen.getByText(/核心指标近半年逐月走势如何/, { exact: false })
    );
    // 点击推荐：真实输入态被填入文本，不触发发送
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await waitFor(() =>
      expect(textarea.value).toContain("核心指标近半年逐月走势如何")
    );
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("纯文本规划回复（模型漏出 PlanReviewCard 代码块）：键入答复同样保持 Plan（确认按钮是唯一升级路径，防止误升级提前写入）", async () => {
    // v2 交互面：controller 自持输入态，提交收敛到 sendMessage（不再经 mock handleSubmit）
    const sendMessage = vi.fn();
    const messages = [
      DEFAULT_WELCOME_MESSAGE,
      { id: "u1", role: "user" as const, content: "gitlab 活跃项目" },
      {
        id: "a1",
        role: "assistant" as const,
        content:
          "## 🔍 分析思路\n1. 排名分层\n\n## ❓ 澄清点说明\n| 问题 | 假设 |\n\n请确认以下分析方案（点击卡片中的选项后一键确认）：",
      },
    ];
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          // v2：content 形状字面量经 normalizeLegacyMessage 归一（见上方用例注释）
          ...buildUseChatResult(messages.map(normalizeLegacyMessage) as never),
          sendMessage,
        }) as never
    );

    render(<ChatDashboard />);

    const form = (
      await screen.findByRole("button", { name: /发送/ })
    ).closest("form") as HTMLFormElement;
    await fillChatInput("先只看活跃项目");
    fireEvent.submit(form);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({
            mode: "plan",
            sessionId: expect.any(String),
          }),
        })
      )
    );
  });

  it("兜底确认按钮：切 Build + 以 confirm 语义发起本轮 + 会话落盘 planMode=false", async () => {
    // 回归锁：控制器消费"确认类动作"的整条链路（动作 → 切档 → 请求体 → 持久化）。
    // 卡内确认的组件出口由 PlanReviewCard.test 锁定，这里锁定宿主消费端。
    // v2：append 返回面包装内部走 sendMessage（确认动作经 handleRendererAction → confirmAndSend）
    const sendMessage = vi.fn();
    const session = makeSessionRecord({
      appId: "analytics",
      title: "确认链路会话",
      messages: [
        DEFAULT_WELCOME_MESSAGE,
        { id: "u1", role: "user", content: "分析各渠道 CAC" },
        {
          id: "a1",
          role: "assistant",
          content:
            "## 分析思路\n1. 取数\n\n## 澄清点说明\n\n请确认以下分析方案，点击下方按钮开始执行。",
        },
      ],
    });
    server.seed([session], session.id);
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          // v2：会话存档消息（content 形状）经 normalizeLegacyMessage 归一后再进 mock，
          // 等价真实链路「bootstrap 读档归一 → setMessages 注入 UIMessage」
          ...buildUseChatResult(
            (session.messages as unknown[]).map(normalizeLegacyMessage) as never
          ),
          sendMessage,
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    const confirmBtn = await screen.findByRole("button", { name: "按此思路开始分析" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({ mode: "build", confirm: true }),
        })
      );
    });

    // 档位持久化：会话记录被写成 build
    await waitFor(() => {
      expect(server.records.get(session.id)?.planMode).toBe(false);
    });

    // UI 开关同步到 Build
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /直接构建/ })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    });
  });

  it("在途切档后重连：复用发起时的 mode，不用实时档位重算（G2）", async () => {
    const sessionA = makeSessionRecord({
      appId: "analytics",
      title: "会话甲",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    const sessionB = makeSessionRecord({
      appId: "analytics",
      title: "会话乙",
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    let probe: { running: boolean; hasTask: boolean } = { running: false, hasTask: false };
    server = installSessionServer((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/analyze") && method === "GET") {
        return new Response(JSON.stringify(probe), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "not mocked" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    });
    server.seed([sessionA, sessionB], sessionA.id);

    // v2：reload 返回面包装内部走 regenerate（重连请求体经 options.body 显式下发）
    const regenerate = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), regenerate }) as never
    );
    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    await screen.findByText("会话乙");

    // 1) 会话甲上以 Plan 发起（冻结本轮语义 mode=plan；空输入会被吞，先填文本）
    const form = (
      await screen.findByRole("button", { name: /发送/ })
    ).closest("form") as HTMLFormElement;
    await fillChatInput("分析甲的问题");
    fireEvent.submit(form);

    // 2) 流在途时切到 Build（实时档位已变 build）
    fireEvent.click(screen.getByRole("button", { name: /直接构建/ }));
    await waitFor(() => {
      expect(server.records.get(sessionA.id)?.planMode).toBe(false);
    });

    // 3) 切走再切回甲，此时探测命中在途任务 → 必须以冻结的 plan 续接
    fireEvent.click(screen.getByText("会话乙"));
    await waitFor(() => expect(server.activeId).toBe(sessionB.id));
    probe = { running: true, hasTask: false };
    fireEvent.click(screen.getByText("会话甲"));

    await waitFor(() => {
      expect(regenerate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({ mode: "plan", reconnect: true }),
        })
      );
    });
    expect(regenerate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ mode: "build", reconnect: true }),
      })
    );
  });

  it("提权审批整链：批准 → 切 Build + confirm 语义发起 + planMode 落盘（G3）", async () => {
    // v2：append 返回面包装内部走 sendMessage（审批动作经 handleRendererAction → confirmAndSend）
    const sendMessage = vi.fn();
    const messages = [
      DEFAULT_WELCOME_MESSAGE,
      { id: "u1", role: "user", content: "帮我改这个项目" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolInvocations: [
          {
            state: "call",
            toolCallId: "call_perm",
            toolName: "request_build_permission",
            args: {
              summary: "创建项目脚手架",
              changes: [
                { type: "file_create", target: "src/index.ts", description: "入口" },
              ],
              riskLevel: "medium",
            },
          },
        ],
      },
    ];
    const session = makeSessionRecord({
      appId: "analytics",
      title: "提权会话",
      messages: messages as never,
    });
    server.seed([session], session.id);
    vi.mocked(useChat).mockImplementation(
      () =>
        ({
          // v2：content+toolInvocations 形状经 normalizeLegacyMessage 归一为 UIMessage
          ...buildUseChatResult(messages.map(normalizeLegacyMessage) as never),
          sendMessage,
        }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    fireEvent.click(await screen.findByText("批准并开始构建"));

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          body: expect.objectContaining({ mode: "build", confirm: true }),
        })
      );
    });
    await waitFor(() => {
      expect(server.records.get(session.id)?.planMode).toBe(false);
    });
  });

  it("预览弹窗重命名：保存后弹窗标题立即更新（回写预览快照，不停留旧标题）", async () => {
    // 内存看板库：rename 只刷新列表摘要，预览记录须由 handleRenameDashboard 同步回写
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const record = {
      id: "dash_ab12cd34",
      title: "旧标题看板",
      dsl: "root = Root([])",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const summary = {
      id: record.id,
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    server = installSessionServer((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/apps/analytics/dashboards") && !/\/dashboards\/[^/]+/.test(url) && method === "GET") {
        return json({ dashboards: [summary] });
      }
      if (url === `/api/apps/analytics/dashboards/${record.id}`) {
        if (method === "GET") return json({ dashboard: record });
        if (method === "PUT") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            title?: string;
          };
          if (body.title) {
            record.title = body.title;
            summary.title = body.title;
          }
          return json({ dashboard: summary });
        }
      }
      return json({ error: "not mocked" }, 404);
    });

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);

    // 侧栏切到看板库 → 打开预览弹窗
    fireEvent.click(
      await screen.findByRole("tab", { name: /看板 \(1\)/ })
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "查看看板 旧标题看板" })
    );
    expect(
      await screen.findByRole("heading", { name: "旧标题看板" })
    ).toBeInTheDocument();

    // 行内重命名 → 保存
    fireEvent.click(screen.getByRole("button", { name: "重命名看板" }));
    fireEvent.change(screen.getByRole("textbox", { name: "看板标题" }), {
      target: { value: "新标题看板" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存标题" }));

    // 弹窗标题立即更新为新值（回归：修复前停留在旧标题直到关闭重开）
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "新标题看板" })
      ).toBeInTheDocument();
    });
  });

  /** 看板库 mock：一条摘要 + 完整记录（origin 指向指定会话） */
  function installDashboardMock(originSessionId: string | undefined) {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const record = {
      id: "dash_re1",
      title: "可重分析看板",
      dsl: "root = Root([])",
      prompt: "原始提问：各渠道 CAC 如何",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...(originSessionId
        ? { origin: { sessionId: originSessionId, messageId: "m1" } }
        : {}),
    };
    const summary = { ...record, dsl: undefined };
    server = installSessionServer((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/apps/analytics/dashboards") && !/\/dashboards\/[^/]+/.test(url) && method === "GET") {
        return json({ dashboards: [summary] });
      }
      if (url === `/api/apps/analytics/dashboards/${record.id}` && method === "GET") {
        return json({ dashboard: record });
      }
      // 重连探测端点：仅原会话模拟「服务端有在途任务」（probe 守卫的触发前提）；
      // 其他会话 running=false，避免 bootstrap 首次探测触发合法重连干扰断言
      if (url.startsWith("/api/analyze") && method === "GET") {
        return json({
          running: originSessionId ? url.includes(originSessionId) : false,
        });
      }
      return json({ error: "not mocked" }, 404);
    });
  }

  /** 打开看板库 tab 并进入预览弹窗 */
  async function openDashboardPreview() {
    fireEvent.click(
      await screen.findByRole("tab", { name: /看板 \(1\)/ })
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "查看看板 可重分析看板" })
    );
    return screen.findByRole("button", { name: /重新分析/ });
  }

  it("重新分析：原会话存在但不活跃时切回原会话并以其数据源发送", async () => {
    const origin = makeSessionRecord({
      appId: "analytics",
      title: "原会话",
      enabledSources: ["psql"],
      messages: [
        DEFAULT_WELCOME_MESSAGE,
        { id: "u1", role: "user", content: "各渠道 CAC" },
      ],
    });
    const current = makeSessionRecord({
      appId: "analytics",
      title: "当前会话",
      enabledSources: ["zentao"],
      messages: [DEFAULT_WELCOME_MESSAGE],
    });
    installDashboardMock(origin.id);
    server.seed([origin, current], current.id);

    // v2：append 返回面包装内部走 sendMessage；第一参数为 {text} 消息对象，
    // options 另含 headers，body 用 objectContaining 只锁定 sources/sessionId 域
    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), sendMessage }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    const reanalyzeBtn = await openDashboardPreview();
    fireEvent.click(reanalyzeBtn);

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        { text: "原始提问：各渠道 CAC 如何" },
        expect.objectContaining({
          body: expect.objectContaining({
            sources: ["psql"],
            sessionId: origin.id,
          }),
        })
      );
    });
  });

  it("重新分析：原会话已删除时提示无法重新分析，不发送也不新建会话", async () => {
    const current = makeSessionRecord({
      appId: "analytics",
      title: "当前会话",
      enabledSources: ["zentao"],
      messages: [
        DEFAULT_WELCOME_MESSAGE,
        { id: "u1", role: "user", content: "别的分析" },
      ],
    });
    installDashboardMock("sess_gone0000");
    server.seed([current], current.id);

    const sendMessage = vi.fn();
    vi.mocked(useChat).mockImplementation(
      () => ({ ...defaultUseChatResult(), sendMessage }) as never
    );

    localStorage.setItem("ginkgo_active_app_id", "analytics");
    render(<ChatDashboard />);
    const reanalyzeBtn = await openDashboardPreview();
    fireEvent.click(reanalyzeBtn);

    // 明确报错终止：toast 提示、不发送（v2 发送面是 sendMessage）、不新建会话
    expect(
      await screen.findByText("原会话已删除，无法重新分析")
    ).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
    const posts = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/sessions" &&
          (init?.method ?? "GET").toUpperCase() === "POST"
      );
    expect(posts).toHaveLength(0);
  });

  it("页面挂载时优先从 localStorage 恢复 activeAppId 并拉取对应应用会话", async () => {
    localStorage.setItem("ginkgo_active_app_id", "general");
    render(<ChatDashboard />);

    // 侧栏 AppSwitcher / 标题栏 / 欢迎屏都会显示应用名（3 处同文案，允许重复）
    expect((await screen.findAllByText("通用智能助手")).length).toBeGreaterThan(0);
  });

  it("乐观恢复的未注册应用（刷新前的非内置选择）在服务端启用态就绪后回落默认应用并修正持久化", async () => {
    // 模拟「此前切到非内置应用（video 已迁出 ginkgo-apps，客户端 registry
    // 不再内置）后刷新」：首屏乐观保留（不丢弃），服务端启用态（mock：
    // analytics/general/design 启用）就绪后判定 video 已不在集合内 →
    // 切回 DEFAULT_APP_ID（general）并修正陈旧持久化
    localStorage.setItem("ginkgo_active_app_id", "video");
    render(<ChatDashboard />);

    await waitFor(() => {
      expect(localStorage.getItem("ginkgo_active_app_id")).toBe("general");
    });
  });

  it("useChat 配置增强型 transport fetch 与 onError 会话流故障诊断", async () => {
    render(<ChatDashboard />);
    const lastConfig = vi.mocked(useChat).mock.calls.at(-1)?.[0] as {
      transport?: unknown;
      onError?: (err: Error) => void;
    };
    // v2：fetch 不再是 useChat 顶层选项，封装进 transport（DefaultChatTransport，api/fetch 为公开成员）
    const transport = lastConfig.transport as
      | { api?: string; fetch?: unknown }
      | undefined;
    expect(transport?.api).toBe("/api/analyze");
    expect(typeof transport?.fetch).toBe("function");
    expect(typeof lastConfig.onError).toBe("function");

    // 触发普通 network error 不抛异常并调用 toast 提示
    const err = new TypeError("network error");
    expect(() => lastConfig.onError?.(err)).not.toThrow();
  });

  it("点击顶部标题栏左侧按钮可展开/收起侧边栏并持久化至 localStorage", async () => {
    render(<ChatDashboard />);

    // 初始状态下侧栏展开，按钮包含“收起侧边栏”
    const toggleBtns = screen.getAllByRole("button", { name: "收起侧边栏" });
    expect(toggleBtns.length).toBeGreaterThanOrEqual(1);

    // 点击收起
    fireEvent.click(toggleBtns[0]);
    expect(localStorage.getItem("ginkgo_sidebar_collapsed")).toBe("true");

    // 顶部按钮变为“展开侧边栏”
    const expandBtn = await screen.findByRole("button", { name: "展开侧边栏" });
    expect(expandBtn).toBeInTheDocument();

    // 点击重新展开
    fireEvent.click(expandBtn);
    expect(localStorage.getItem("ginkgo_sidebar_collapsed")).toBe("false");
    expect(screen.getAllByRole("button", { name: "收起侧边栏" }).length).toBeGreaterThanOrEqual(1);
  });

  it("支持从侧栏 AppSwitcher 打开应用中心模态框并支持关闭", async () => {
    render(<ChatDashboard />);

    // 点击底部应用切换器
    const switcherBtn = screen.getByTestId("app-switcher-button");
    fireEvent.click(switcherBtn);

    // 点击打开应用中心
    const openStoreBtn = screen.getByTestId("open-app-store-button");
    fireEvent.click(openStoreBtn);

    // 应该渲染 AppStoreModal
    expect(await screen.findByText(/Ginkgo 应用中心/)).toBeInTheDocument();

    // 点击关闭按钮
    const closeBtn = screen.getByRole("button", { name: "关闭" });
    fireEvent.click(closeBtn);

    // 模态框应被关闭
    await waitFor(() => {
      expect(screen.queryByText(/Ginkgo 应用中心/)).not.toBeInTheDocument();
    });
  });

  it("第三方插件通过 clientEntry 注入全量插槽（工作台+上下文/输入挂件/快捷弹层/设置分区）并完整渲染", async () => {
    resetAppClientModuleCacheForTesting();
    const pluginId = "plugin_demo";
    localStorage.setItem("ginkgo_active_app_id", pluginId);

    // v2：controller 自持输入态（mock 的 input/setInput 不再被消费），
    // 快捷弹层的追加合并改走真实输入框值断言
    vi.mocked(useChat).mockReturnValue(buildUseChatResult([], []) as never);

    const PluginWorkspace = ({ workspace }: AppWorkspaceProps) => (
      <div data-testid="plugin-workspace">
        插件工作台:{workspace?.name ?? "pending"}:{workspace?.sandboxDir ?? ""}
      </div>
    );
    const PluginAccessory = () => (
      <div data-testid="plugin-input-accessory">插件输入挂件</div>
    );
    const PluginModal = ({
      open,
      onClose,
      onSelectPrompt,
      request,
    }: AppQuickActionModalProps) =>
      open ? (
        <div data-testid="plugin-quick-modal">
          插件快捷弹层:{typeof request === "function" ? "hasRequest" : "noRequest"}
          <button
            onClick={() => {
              onSelectPrompt?.("追加片段", { append: true });
              onClose();
            }}
          >
            带入片段
          </button>
          <button onClick={onClose}>关闭弹层</button>
        </div>
      ) : null;
    const PluginSettings = ({ appId }: { appId: string }) => (
      <div data-testid="plugin-settings-section">插件设置:{appId}</div>
    );

    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawUrl = typeof input === "string" ? input : input.toString();
        const parsed = new URL(rawUrl, "http://localhost");
        if (parsed.pathname === "/api/apps") {
          return new Response(
            JSON.stringify({
              apps: [
                {
                  id: "analytics",
                  name: "智能数据分析师",
                  enabled: true,
                  isRegistered: true,
                  builtin: true,
                  health: { healthy: true, status: "ready" },
                },
                {
                  id: pluginId,
                  name: "外部插件应用",
                  enabled: true,
                  isRegistered: true,
                  builtin: false,
                  health: { healthy: true, status: "ready" },
                  manifest: {
                    id: pluginId,
                    name: "外部插件应用",
                    description: "demo",
                    icon: "Bot",
                    clientEntry: "dist/client-runtime.global.js",
                  },
                  clientProjection: {
                    welcomeMessage: "欢迎使用外部插件",
                    presetQueries: [],
                    hasWorkspace: true,
                    workspaceView: "files",
                    hasInputAccessory: true,
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (
          parsed.pathname === "/api/workspace" &&
          parsed.searchParams.get("action") === "context"
        ) {
          return new Response(
            JSON.stringify({
              workspace: {
                id: "ws_plugin",
                name: "插件沙箱",
                sandboxDir: "/tmp/plugin-sandbox",
                isGitRepo: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return origFetch(input, init);
      })
    );

    const origAppend = document.head.appendChild.bind(document.head);
    const appendSpy = vi
      .spyOn(document.head, "appendChild")
      .mockImplementation(((node: Node) => {
        if (
          node instanceof HTMLScriptElement &&
          node.src.includes(`/api/apps/${pluginId}/client-entry`)
        ) {
          queueMicrotask(() => {
            (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
              WorkspaceComponent: PluginWorkspace,
              InputAccessoryComponent: PluginAccessory,
              sidebarQuickActions: [
                {
                  key: "plugin-help",
                  label: "插件手册",
                  icon: "Palette",
                  Component: PluginModal,
                },
              ],
              settingsSections: [
                { key: "plugin-cfg", label: "插件偏好", Component: PluginSettings },
              ],
            };
            node.onload?.(new Event("load"));
          });
          return node;
        }
        return origAppend(node);
      }) as typeof document.head.appendChild);

    try {
      render(<ChatDashboard />);

      // 1. 输入栏辅助挂件注入渲染
      expect(await screen.findByTestId("plugin-input-accessory")).toBeInTheDocument();

      // 预置真实输入态：模拟用户已键入主题文本（追加合并的语义前提）
      const chatTextarea = await fillChatInput("已有主题内容");

      // 2. 侧栏快捷动作弹层注入渲染（验证 request 与 onSelectPrompt 追加注入）
      const quickBtn = await screen.findByRole("button", { name: "插件手册" });
      fireEvent.click(quickBtn);
      expect(await screen.findByTestId("plugin-quick-modal")).toHaveTextContent(
        "hasRequest"
      );
      fireEvent.click(screen.getByRole("button", { name: "带入片段" }));
      expect(chatTextarea).toHaveValue("已有主题内容\n\n追加片段");

      // 3. 设置中心应用分区注入渲染
      fireEvent.click(screen.getByRole("button", { name: "设置" }));
      const pluginTab = await screen.findByRole("tab", { name: "插件偏好" });
      fireEvent.mouseDown(pluginTab, { button: 0 });
      fireEvent.click(pluginTab);
      expect(await screen.findByTestId("plugin-settings-section")).toHaveTextContent(
        `插件设置:${pluginId}`
      );
      fireEvent.click(screen.getByRole("button", { name: "取消" }));

      // 4. 工作台打开并收到 /api/workspace?action=context 注入的 workspace 上下文
      fireEvent.click(screen.getByRole("button", { name: "工作台" }));
      // 欢迎态（无会话）打开工作台会先落库建会话，再解析工作区上下文 → 断言需等待
      await waitFor(() =>
        expect(screen.getByTestId("plugin-workspace")).toHaveTextContent(
          "插件工作台:插件沙箱:/tmp/plugin-sandbox"
        )
      );
    } finally {
      localStorage.removeItem("ginkgo_active_app_id");
      appendSpy.mockRestore();
      appRegistry.unregister(pluginId);
      resetAppClientModuleCacheForTesting();
    }
  });
});
