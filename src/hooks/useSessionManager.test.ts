import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { normalizeLegacyMessage, type PlatformChatMessage } from "@/lib/uiMessage";
import { useSessionManager, isDefaultSessionTitle } from "./useSessionManager";
import {
  installSessionServer,
  makeSessionRecord,
  type SessionServer,
} from "@/test/mockSessionApi";

const fakeEvent = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;

// 会话存档 wire JSON（存量 v4 形状）——装载经 normalizeLegacyMessage 归一
const userMessage = { id: "m1", role: "user", content: "分析一下上月营收" } as unknown as PlatformChatMessage;

let server: SessionServer;

/** analytics 声明的默认会话标题（宿主 ChatDashboard 装配时传入） */
const APP_DEFAULT_TITLE = "营销获客与商业分析会话";

async function renderLoaded() {
  // 模拟宿主 ChatDashboard 装配：传入应用声明的 defaultSessionTitle（analytics 声明值）。
  // 注意：空库**不再**自动建会话（欢迎态模型），需要既有会话的用例用 renderWithSession。
  const utils = renderHook(() =>
    useSessionManager({ defaultSessionTitle: APP_DEFAULT_TITLE })
  );
  await waitFor(() => expect(utils.result.current.loaded).toBe(true));
  return utils;
}

/** 预置一条既有会话后渲染（会话含一条用户消息，避免落在"空白会话"上） */
async function renderWithSession(
  overrides: Parameters<typeof makeSessionRecord>[0] = {}
) {
  const seeded = makeSessionRecord({
    title: APP_DEFAULT_TITLE,
    messages: [userMessage],
    ...overrides,
  });
  server.seed([seeded], seeded.id);
  const utils = await renderLoaded();
  return { result: utils.result, seeded };
}

beforeEach(() => {
  localStorage.clear();
  server = installSessionServer();
  vi.stubGlobal("confirm", vi.fn(() => true));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bootstrap 初始化", () => {
  it("空库：进入欢迎态（不建会话、不落任何欢迎语），loaded 置位", async () => {
    const { result } = await renderLoaded();

    expect(result.current.loaded).toBe(true);
    expect(result.current.sessions).toHaveLength(0);
    expect(result.current.currentSessionId).toBe("");
    expect(server.records.size).toBe(0);
    expect(server.activeId).toBeNull();
  });

  it("已有会话：载入列表；活跃指针失效时回落到首条并回写服务端", async () => {
    const old = makeSessionRecord({ title: "旧", updatedAt: 1000 });
    const recent = makeSessionRecord({ title: "新", updatedAt: 3000 });
    server.seed([old, recent], "sess_deadbeef"); // 失效指针

    const { result } = await renderLoaded();

    expect(result.current.sessions.map((s) => s.title)).toEqual(["新", "旧"]);
    expect(result.current.currentSessionId).toBe(recent.id);
    await waitFor(() => expect(server.activeId).toBe(recent.id));
  });

  it("旧 localStorage 会话一次性迁移：保留标题/消息/时间戳，旧键清除", async () => {
    localStorage.setItem(
      "ginkgo_chat_sessions_v1",
      JSON.stringify([
        {
          id: "session_1000_abc",
          title: "遗留会话",
          createdAt: 1000,
          updatedAt: 2000,
          messages: [userMessage],
          enabledSources: ["postgres"],
        },
      ])
    );
    localStorage.setItem("ginkgo_current_session_id_v1", "session_1000_abc");

    const { result } = await renderLoaded();

    expect(result.current.sessions).toHaveLength(1);
    const migrated = [...server.records.values()][0];
    expect(migrated.title).toBe("遗留会话");
    expect(migrated.messages).toHaveLength(1);
    expect(migrated.createdAt).toBe(1000);
    expect(migrated.updatedAt).toBe(2000);
    expect(migrated.enabledSources).toEqual(["postgres"]);
    expect(server.activeId).toBe(migrated.id);
    // 旧键已清除
    expect(localStorage.getItem("ginkgo_chat_sessions_v1")).toBeNull();
    expect(localStorage.getItem("ginkgo_current_session_id_v1")).toBeNull();
  });

  it("迁移幂等：服务端已有同指纹会话时跳过，不产生重复（双标签页场景）", async () => {
    // 模拟另一标签页已完成迁移：服务端已有同 title+createdAt+消息数 的会话
    server.seed([
      makeSessionRecord({
        title: "遗留会话",
        createdAt: 1000,
        updatedAt: 2000,
        messages: [userMessage],
      }),
    ]);
    localStorage.setItem(
      "ginkgo_chat_sessions_v1",
      JSON.stringify([
        {
          id: "session_1000_abc",
          title: "遗留会话",
          createdAt: 1000,
          updatedAt: 2000,
          messages: [userMessage],
        },
      ])
    );

    const { result } = await renderLoaded();

    expect(result.current.sessions).toHaveLength(1); // 无重复
    expect(server.records.size).toBe(1);
    // 旧键同样清除（迁移视为已完成）
    expect(localStorage.getItem("ginkgo_chat_sessions_v1")).toBeNull();
  });

  it("并发 bootstrap（StrictMode 双调用）：空库同样不产生任何会话", async () => {
    const a = renderHook(() =>
      useSessionManager({ defaultSessionTitle: APP_DEFAULT_TITLE })
    );
    const b = renderHook(() =>
      useSessionManager({ defaultSessionTitle: APP_DEFAULT_TITLE })
    );
    await waitFor(() => {
      expect(a.result.current.loaded).toBe(true);
      expect(b.result.current.loaded).toBe(true);
    });

    expect(a.result.current.sessions).toHaveLength(0);
    expect(b.result.current.sessions).toHaveLength(0);
    expect(server.records.size).toBe(0);
  });
});

describe("会话增删改", () => {
  it("新建会话：落服务端、设为活跃、同步消息列表，且不写入任何欢迎语", async () => {
    const setMessages = vi.fn();
    const { result } = await renderLoaded();
    act(() => result.current.registerSetMessages(setMessages));
    expect(result.current.sessions).toHaveLength(0);

    await act(async () => {
      await result.current.handleCreateNewChat();
    });

    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.currentSessionId).toBe(result.current.sessions[0].id);
    expect(server.activeId).toBe(result.current.currentSessionId);
    expect(setMessages).toHaveBeenCalledWith([]);
    // 欢迎语是界面空态，不是会话数据：新会话必须零消息
    expect(server.records.get(result.current.currentSessionId)?.messages).toHaveLength(0);
  });

  it("已在空白会话时再次新建：复用当前会话，不堆积空会话", async () => {
    const { result } = await renderLoaded();
    await act(async () => {
      await result.current.handleCreateNewChat();
    });
    const firstId = result.current.currentSessionId;

    await act(async () => {
      await result.current.handleCreateNewChat();
    });

    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.currentSessionId).toBe(firstId);
    expect(server.records.size).toBe(1);
  });

  it("删除仅剩的一条会话：回到欢迎态，不自动补建会话", async () => {
    const { result, seeded } = await renderWithSession();
    const onlyId = seeded.id;

    await act(async () => {
      await result.current.handleDeleteSession(fakeEvent, onlyId);
    });

    expect(result.current.sessions).toHaveLength(0);
    expect(result.current.currentSessionId).toBe("");
    expect(server.records.has(onlyId)).toBe(false);
    expect(server.records.size).toBe(0);
    expect(server.activeId).toBeNull();
  });

  it("删除中间会话：活跃会话切换到第一条", async () => {
    const { result } = await renderWithSession();
    await act(async () => {
      await result.current.handleCreateNewChat();
    });
    expect(result.current.sessions).toHaveLength(2);
    const newId = result.current.currentSessionId;

    await act(async () => {
      await result.current.handleDeleteSession(fakeEvent, newId);
    });

    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.currentSessionId).toBe(result.current.sessions[0].id);
    expect(server.records.has(newId)).toBe(false);
  });

  it("清空全部会话：旧会话不复活，回到欢迎态", async () => {
    const { result } = await renderWithSession();
    await act(async () => {
      await result.current.handleCreateNewChat();
    });
    expect(server.records.size).toBe(2);

    await act(async () => {
      await result.current.handleClearAllSessions();
    });

    expect(result.current.sessions).toHaveLength(0);
    expect(result.current.currentSessionId).toBe("");
    expect(server.records.size).toBe(0);
  });

  it("ensureSessionId：欢迎态首条消息前落库，空会话 + 激活，重复调用复用同一会话", async () => {
    const { result } = await renderLoaded();
    expect(result.current.currentSessionId).toBe("");

    let first: string | null = null;
    await act(async () => {
      first = await result.current.ensureSessionId();
    });

    expect(first).toBeTruthy();
    expect(result.current.currentSessionId).toBe(first);
    expect(result.current.sessions).toHaveLength(1);
    expect(server.records.get(first!)?.messages).toHaveLength(0);
    expect(server.activeId).toBe(first);

    let second: string | null = null;
    await act(async () => {
      second = await result.current.ensureSessionId();
    });
    expect(second).toBe(first);
    expect(server.records.size).toBe(1);
  });

  it("欢迎态切换档位：planMode 立即生效，并随会话创建落库", async () => {
    const { result } = await renderLoaded();
    expect(result.current.planMode).toBe(true);

    act(() => result.current.setInteractionMode("build"));
    expect(result.current.planMode).toBe(false);
    expect(result.current.interactionMode).toBe("build");

    let created: string | null = null;
    await act(async () => {
      created = await result.current.ensureSessionId();
    });
    expect(created).toBeTruthy();
    expect(server.records.get(created!)?.planMode).toBe(false);
  });

  it("ensureSessionId：并发提交只创建一个会话（共享在途 Promise）", async () => {
    const { result } = await renderLoaded();

    let ids: Array<string | null> = [];
    await act(async () => {
      ids = await Promise.all([
        result.current.ensureSessionId(),
        result.current.ensureSessionId(),
      ]);
    });

    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(server.records.size).toBe(1);
    expect(result.current.sessions).toHaveLength(1);
  });

  it("重命名会话后落盘服务端", async () => {
    const { result } = await renderWithSession();
    const id = result.current.sessions[0].id;

    act(() => result.current.handleStartRename(fakeEvent, result.current.sessions[0]));
    act(() => result.current.setEditingTitleText("营收专项分析"));
    act(() => result.current.handleSaveRename(id));

    expect(result.current.sessions[0].title).toBe("营收专项分析");
    await waitFor(() =>
      expect(server.records.get(id)?.title).toBe("营收专项分析")
    );
  });
});

describe("isDefaultSessionTitle 判定", () => {
  it("空值与默认标题识别为 default", () => {
    expect(isDefaultSessionTitle("")).toBe(true);
    expect(isDefaultSessionTitle(null)).toBe(true);
    expect(isDefaultSessionTitle("新建会话")).toBe(true);
    expect(isDefaultSessionTitle("新会话")).toBe(true);
    expect(isDefaultSessionTitle("新建分析会话")).toBe(true);
    expect(isDefaultSessionTitle("营销获客与商业分析会话")).toBe(true);
    expect(isDefaultSessionTitle("Untitled")).toBe(true);
    expect(isDefaultSessionTitle("Untitled 2")).toBe(true);
    expect(isDefaultSessionTitle("New Chat")).toBe(true);
  });

  it("用户自定义标题不判定为 default", () => {
    expect(isDefaultSessionTitle("我的电商数据分析")).toBe(false);
    expect(isDefaultSessionTitle("新建用户中心方案架构设计")).toBe(false);
  });
});

describe("消息保存", () => {
  it("保存消息：写回服务端、标题由首条用户消息生成、列表按 updatedAt 排序", async () => {
    const { result } = await renderWithSession({ messages: [] });
    const id = result.current.currentSessionId;

    act(() => {
      result.current.saveCurrentSessionMessages([
        { id: "w", role: "assistant", content: "欢迎" } as unknown as PlatformChatMessage,
        userMessage,
      ]);
    });

    expect(result.current.sessions[0].title).toBe("分析一下上月营收");
    await waitFor(() => {
      const record = server.records.get(id);
      expect(record?.messages).toHaveLength(2);
      expect(record?.title).toBe("分析一下上月营收");
    });
  });

  it("点击「新建会话」后的新会话，首条用户提问到达时自动重命名", async () => {
    const { result } = await renderLoaded();
    await act(async () => {
      await result.current.handleCreateNewChat();
    });
    const newId = result.current.currentSessionId;
    expect(result.current.sessions.find((s) => s.id === newId)?.title).toBe("新建会话");

    act(() => {
      result.current.saveCurrentSessionMessages(
        [
          { id: "w", role: "assistant", content: "你好" } as unknown as PlatformChatMessage,
          { id: "u1", role: "user", content: "设计一个高保真仪表盘" } as unknown as PlatformChatMessage,
        ],
        newId
      );
    });

    expect(result.current.sessions.find((s) => s.id === newId)?.title).toBe("设计一个高保真仪表盘");
    await waitFor(() => {
      expect(server.records.get(newId)?.title).toBe("设计一个高保真仪表盘");
    });
  });

  it("已手动自定义标题的会话，新消息保存时不覆盖自定义标题", async () => {
    const { result } = await renderWithSession({ title: "自定义核心报表" });
    const id = result.current.currentSessionId;

    act(() => result.current.handleStartRename(fakeEvent, result.current.sessions[0]));
    act(() => result.current.setEditingTitleText("自定义核心报表"));
    act(() => result.current.handleSaveRename(id));

    expect(result.current.sessions.find((s) => s.id === id)?.title).toBe("自定义核心报表");

    act(() => {
      result.current.saveCurrentSessionMessages(
        [
          { id: "w", role: "assistant", content: "欢迎" } as unknown as PlatformChatMessage,
          { id: "u2", role: "user", content: "查询最新转化率" } as unknown as PlatformChatMessage,
        ],
        id
      );
    });

    expect(result.current.sessions.find((s) => s.id === id)?.title).toBe("自定义核心报表");
    await waitFor(() => {
      expect(server.records.get(id)?.title).toBe("自定义核心报表");
    });
  });

  it("流式期间切换会话：指定 sessionId 保存时写回发起会话而非当前会话", async () => {
    const { result } = await renderWithSession();
    const originId = result.current.currentSessionId;

    await act(async () => {
      await result.current.handleCreateNewChat();
    });
    const otherId = result.current.currentSessionId;
    expect(otherId).not.toBe(originId);

    act(() => {
      result.current.saveCurrentSessionMessages([userMessage], originId);
    });

    await waitFor(() => {
      expect(server.records.get(originId)?.messages).toHaveLength(1);
    });
    expect(server.records.get(originId)?.messages[0]).toMatchObject({
      content: "分析一下上月营收",
    });
    expect(server.records.get(otherId)?.messages ?? []).not.toContainEqual(
      userMessage
    );
  });
});

describe("数据源选择", () => {
  it("updateSessionSources：设置与恢复全选（null 清除）", async () => {
    const { result } = await renderWithSession();
    const id = result.current.currentSessionId;

    act(() => result.current.updateSessionSources(id, ["postgres"]));
    expect(result.current.activeSession?.enabledSources).toEqual(["postgres"]);
    await waitFor(() =>
      expect(server.records.get(id)?.enabledSources).toEqual(["postgres"])
    );

    act(() => result.current.updateSessionSources(id, undefined));
    expect(result.current.activeSession?.enabledSources).toBeUndefined();
    await waitFor(() =>
      expect(server.records.get(id)?.enabledSources).toBeUndefined()
    );
  });
});

describe("先出思路（planMode）", () => {
  it("默认开（无 planMode 字段的会话视为 true）", async () => {
    const { result } = await renderWithSession();
    expect(result.current.planMode).toBe(true);
  });

  it("setPlanMode：乐观更新 + 持久化到服务端，随会话恢复", async () => {
    const { result } = await renderWithSession();
    const id = result.current.currentSessionId;

    act(() => result.current.setPlanMode(false));
    expect(result.current.planMode).toBe(false);
    await waitFor(() =>
      expect(server.records.get(id)?.planMode).toBe(false)
    );

    act(() => result.current.setPlanMode(true));
    await waitFor(() =>
      expect(server.records.get(id)?.planMode).toBe(true)
    );
  });

  it("切换会话后 planMode 跟随目标会话", async () => {
    const a = makeSessionRecord({ title: "A", updatedAt: 1000, planMode: false });
    const b = makeSessionRecord({ title: "B", updatedAt: 3000 }); // 默认开
    server.seed([a, b], b.id);
    const { result } = await renderLoaded();
    expect(result.current.planMode).toBe(true); // B 默认开

    await act(async () => {
      await result.current.handleSelectSession(a.id);
    });
    expect(result.current.planMode).toBe(false); // A 显式关闭
  });

  it("interactionMode 与 setInteractionMode 支持通用 plan/build 模式切换与持久化", async () => {
    const { result } = await renderWithSession();
    expect(result.current.interactionMode).toBe("plan");

    act(() => result.current.setInteractionMode("build"));
    expect(result.current.interactionMode).toBe("build");
    expect(result.current.planMode).toBe(false);

    act(() => result.current.setInteractionMode("plan"));
    expect(result.current.interactionMode).toBe("plan");
    expect(result.current.planMode).toBe(true);
  });
});

describe("fork / rewind", () => {
  it("forkSession：分叉点前缀历史生成新会话并切换，继承数据源", async () => {
    const seeded = makeSessionRecord({
      title: "CAC 分析",
      enabledSources: ["postgres"],
      messages: [
        { id: "m1", role: "user", content: "分析 CAC" } as unknown as PlatformChatMessage,
        { id: "m2", role: "assistant", content: "思路" } as unknown as PlatformChatMessage,
        { id: "m3", role: "user", content: "确认" } as unknown as PlatformChatMessage,
      ],
    });
    server.seed([seeded], seeded.id);
    const setMessages = vi.fn();
    const { result } = await renderLoaded();
    act(() => result.current.registerSetMessages(setMessages));

    await act(async () => {
      await result.current.forkSession("m2");
    });

    // 新会话在列表首位且成为活跃会话
    expect(result.current.sessions[0].title).toBe("CAC 分析（分叉）");
    expect(result.current.currentSessionId).toBe(result.current.sessions[0].id);
    const forked = server.records.get(result.current.currentSessionId);
    expect(forked?.messages).toHaveLength(2); // 含分叉点 m2
    expect(forked?.enabledSources).toEqual(["postgres"]);
    expect(server.activeId).toBe(result.current.currentSessionId);
    expect(setMessages).toHaveBeenCalled();
    // 分叉消息与其他加载路径同口径归一化为 v5（存量 v4 content 形状也不能直接塞给 useChat）
    const forkArg = setMessages.mock.calls.at(-1)?.[0] as Array<{ parts?: Array<{ type?: string }> }>;
    expect(Array.isArray(forkArg)).toBe(true);
    expect(forkArg[0]?.parts?.[0]?.type).toBe("text");
    // 原会话不受影响
    expect(server.records.get(seeded.id)?.messages).toHaveLength(3);
  });

  it("rewindSession：截断到该用户消息前、返回内容、上下文元数据清除", async () => {
    const seeded = makeSessionRecord({
      title: "分析会话",
      messages: [
        { id: "m1", role: "user", content: "第一个问题" } as unknown as PlatformChatMessage,
        { id: "m2", role: "assistant", content: "回答一" } as unknown as PlatformChatMessage,
        { id: "m3", role: "user", content: "第二个问题" } as unknown as PlatformChatMessage,
        { id: "m4", role: "assistant", content: "回答二" } as unknown as PlatformChatMessage,
      ],
      context: { lastPromptTokens: 5000, summary: "旧摘要" },
    });
    server.seed([seeded], seeded.id);
    const setMessages = vi.fn();
    const { result } = await renderLoaded();
    act(() => result.current.registerSetMessages(setMessages));
    // 模拟 useChat 同步：当前消息 = 服务端历史
    act(() =>
      result.current.syncMessages(
        seeded.messages as unknown as PlatformChatMessage[]
      )
    );

    let rewound: string | null = null;
    act(() => {
      rewound = result.current.rewindSession("m3");
    });

    expect(rewound).toBe("第二个问题");
    expect(setMessages).toHaveBeenLastCalledWith(
      seeded.messages.slice(0, 2)
    );
    await waitFor(() => {
      const record = server.records.get(seeded.id);
      expect(record?.messages).toHaveLength(2);
    });
    // 上下文元数据已请求清除（mock 服务端未实现 context 清除语义，验证请求发出即可：
    // 真实服务端 sessionStore.update(context:null) 行为由存储层单测覆盖）
    const putCalls = vi
      .mocked(fetch)
      .mock.calls.filter(
        (args) =>
          String(args[0]) === `/api/sessions/${seeded.id}` &&
          (args[1] as RequestInit)?.method === "PUT"
      );
    expect(putCalls.length).toBeGreaterThan(0);
    expect(String((putCalls.at(-1)?.[1] as RequestInit).body)).toContain(
      '"context":null'
    );
  });

  it("rewindSession：非用户消息返回 null 且不改动", async () => {
    const seeded = makeSessionRecord({
      messages: [
        { id: "m1", role: "user", content: "问题" } as unknown as PlatformChatMessage,
        { id: "m2", role: "assistant", content: "回答" } as unknown as PlatformChatMessage,
      ],
    });
    server.seed([seeded], seeded.id);
    const { result } = await renderLoaded();
    act(() =>
      result.current.syncMessages(seeded.messages as unknown as PlatformChatMessage[])
    );

    let rewound: string | null = "x";
    act(() => {
      rewound = result.current.rewindSession("m2");
    });
    expect(rewound).toBeNull();
    expect(server.records.get(seeded.id)?.messages).toHaveLength(2);
  });
});

describe("会话切换与消息快照", () => {
  it("切换会话拉取全文并同步消息流；再次切换命中内存缓存", async () => {
    const a = makeSessionRecord({
      title: "A",
      updatedAt: 1000,
      messages: [userMessage],
    });
    const b = makeSessionRecord({
      title: "B",
      updatedAt: 3000,
      messages: [{ id: "mb", role: "assistant", content: "B 的历史" } as unknown as PlatformChatMessage],
    });
    server.seed([a, b], b.id);
    const { result } = await renderLoaded();
    expect(result.current.currentSessionId).toBe(b.id);

    const setMessages = vi.fn();
    act(() => result.current.registerSetMessages(setMessages));
    const fetchMock = vi.mocked(fetch);
    const detailFetchCount = () =>
      fetchMock.mock.calls.filter((args) =>
        String(args[0]).match(/\/api\/sessions\/sess_[0-9a-f]+$/)
      ).length;

    // 切到 A：拉全文并同步消息流（装载经 normalizeLegacyMessage 归一 → v5 parts 形状）
    const normalizedUserMessage = normalizeLegacyMessage(userMessage);
    await act(async () => {
      await result.current.handleSelectSession(a.id);
    });
    expect(setMessages).toHaveBeenLastCalledWith([normalizedUserMessage]);
    expect(server.activeId).toBe(a.id);
    const detailAfterFirstSwitch = detailFetchCount();
    expect(detailAfterFirstSwitch).toBeGreaterThan(0);

    // 切回 B 再切回 A：均命中缓存，不再产生新的详情拉取
    await act(async () => {
      await result.current.handleSelectSession(b.id);
    });
    await act(async () => {
      await result.current.handleSelectSession(a.id);
    });
    expect(detailFetchCount()).toBe(detailAfterFirstSwitch);
    expect(setMessages).toHaveBeenLastCalledWith([normalizedUserMessage]);
  });

  it("syncMessages/getMessages 读写最新消息快照（供锁定判定与 onFinish）", async () => {
    const { result } = await renderLoaded();
    const msgs: PlatformChatMessage[] = [
      { id: "w", role: "assistant", content: "欢迎" } as unknown as PlatformChatMessage,
      userMessage,
    ];
    act(() => result.current.syncMessages(msgs));
    expect(result.current.getMessages()).toEqual(msgs);
  });

  it("切换 appId：重新拉取目标应用会话；目标应用空库则进入欢迎态（不建会话）", async () => {
    const analyticsSession = makeSessionRecord({
      appId: "analytics",
      title: "analytics 会话",
      messages: [userMessage],
    });
    server.seed([analyticsSession], analyticsSession.id);

    const { result, rerender } = renderHook(
      ({ appId }: { appId: string }) => useSessionManager({ appId }),
      { initialProps: { appId: "analytics" } }
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.sessions.length).toBe(1);

    // 切换到 general 应用（服务端没有它的会话）
    rerender({ appId: "general" });
    await waitFor(() => expect(result.current.loaded).toBe(true));

    // 欢迎态：不自动创建，也不残留 analytics 的会话
    expect(result.current.sessions).toHaveLength(0);
    expect(result.current.currentSessionId).toBe("");
    expect(server.records.size).toBe(1);
  });

  it("切换 appId：目标应用已有会话也不自动打开，进入新建会话欢迎态（不自动建会话）", async () => {
    const analyticsSession = makeSessionRecord({
      appId: "analytics",
      title: "analytics 会话",
      messages: [userMessage],
    });
    const generalSession = makeSessionRecord({
      appId: "general",
      title: "general 历史会话",
      messages: [userMessage],
    });
    server.seed([analyticsSession, generalSession], analyticsSession.id);

    const { result, rerender } = renderHook(
      ({ appId }: { appId: string }) => useSessionManager({ appId }),
      { initialProps: { appId: "analytics" } }
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));

    rerender({ appId: "general" });
    await waitFor(() => expect(result.current.sessions.length).toBe(1));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    // 切应用进入新建会话欢迎页（空草稿），不自动打开目标应用旧会话
    expect(result.current.currentSessionId).toBe("");
    expect(result.current.activeSession).toBeUndefined();
    expect(result.current.getMessages()).toEqual([]);
    expect(result.current.sessions[0].title).toBe("general 历史会话");
    // 未自动创建新会话
    expect(server.records.size).toBe(2);
  });

  it("首挂载 bootstrap 时按 options.appId 隔离会话，全局 activeId 属于其他应用时不产生串显", async () => {
    // 预置两个不同应用的会话，且全局活跃指针指向 design 会话
    const analyticsSession = makeSessionRecord({
      appId: "analytics",
      title: "商业数据分析",
      updatedAt: 1000,
    });
    const generalSession = makeSessionRecord({
      appId: "general",
      title: "通用会话",
      updatedAt: 2000,
    });
    server.seed([analyticsSession, generalSession], generalSession.id);

    // 挂载 analytics 应用
    const { result } = renderHook(() =>
      useSessionManager({ appId: "analytics" })
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));

    // 会话列表必须只包含 analytics 会话
    expect(result.current.sessions.map((s) => s.id)).toEqual([analyticsSession.id]);
    // 活跃会话必须安全对齐到 analytics 会话，而非 designSession.id
    expect(result.current.currentSessionId).toBe(analyticsSession.id);
  });

  it("置顶与取消置顶会话：置顶后排在最前并持久化，取消后恢复时间顺序", async () => {
    const older = makeSessionRecord({ title: "较早会话", updatedAt: 1000, createdAt: 1000 });
    const newer = makeSessionRecord({ title: "最新会话", updatedAt: 3000, createdAt: 3000 });
    server.seed([older, newer], newer.id);

    const { result } = await renderLoaded();
    expect(result.current.sessions.map((s) => s.title)).toEqual(["最新会话", "较早会话"]);

    // 置顶较早会话 → 立刻排到第一位
    act(() => result.current.handleTogglePinSession(fakeEvent, older.id));
    expect(result.current.sessions.map((s) => s.title)).toEqual(["较早会话", "最新会话"]);
    expect(result.current.sessions[0].pinnedAt).toBeTypeOf("number");
    await waitFor(() => {
      expect(server.records.get(older.id)?.pinnedAt).toBeTypeOf("number");
    });

    // 取消置顶 → 恢复原时间排序（不篡改 updatedAt）
    act(() => result.current.handleTogglePinSession(fakeEvent, older.id));
    expect(result.current.sessions.map((s) => s.title)).toEqual(["最新会话", "较早会话"]);
    expect(result.current.sessions.find((s) => s.id === older.id)?.pinnedAt).toBeUndefined();
    await waitFor(() => {
      expect(server.records.get(older.id)?.pinnedAt).toBeUndefined();
    });
  });
});
