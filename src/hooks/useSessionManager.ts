"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { messageText, normalizeLegacyMessage, type PlatformChatMessage } from "@/lib/uiMessage";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import type {
  SessionRecord,
  SessionSummary,
} from "@/lib/sessionStore";
import {
  fetchSession,
  fetchSessionList,
  createSessionApi,
  updateSessionApi,
  deleteSessionApi,
  setActiveSessionApi,
  forkSessionApi,
  ensureSessionsReady,
} from "@/lib/sessionApi";
import { comparePinnedRecords } from "@/lib/pinnedOrder";
import {
  generateSessionTitle,
} from "@/lib/sessionStorage";
import { toast } from "@/lib/toast";

export type SetMessagesFn = (messages: PlatformChatMessage[]) => void;

export interface UseSessionManagerOptions {
  /**
   * 所属应用 ID（缺省取平台默认应用）
   */
  appId?: string;
  /**
   * 应用自治的新会话默认标题（AppClientContract.defaultSessionTitle，
   * 未声明时宿主兜底为「新建会话」）
   */
  defaultSessionTitle?: string;
}

/** 这些标题视为「未命名」，首条用户消息到达时自动按内容生成标题 */
export const DEFAULT_TITLES = new Set([
  "新建会话",
  "新会话",
  "新建分析会话",
  "营销获客与商业分析会话",
  "新分析会话",
  "新对话",
  "未命名会话",
  "Untitled",
  "New Chat",
  "New Session",
]);

const DEFAULT_TITLE_PATTERNS = [
  /^(新建|新)(会话|对话|分析会话)?$/i,
  /^(未命名|Untitled|New Chat|New Session)(\s*\d+)?$/i,
];

/**
 * 判断会话标题是否为默认未命名标题。
 * 命中白名单，或匹配常见默认模板格式（如“新建会话”、“Untitled 1”等），
 * 视为默认标题，首问到达时可自动重命名。
 */
export function isDefaultSessionTitle(title?: string | null): boolean {
  if (!title || !title.trim()) return true;
  const t = title.trim();
  if (DEFAULT_TITLES.has(t)) return true;
  return DEFAULT_TITLE_PATTERNS.some((pattern) => pattern.test(t));
}

/** 完整记录 → 列表摘要（与服务端 toSummary 同规则；服务端模块含 node:fs 不可客户端引入） */
function toSummaryLocal(record: SessionRecord): SessionSummary {
  return {
    id: record.id,
    appId: record.appId ?? DEFAULT_APP_ID,
    ...(record.workspaceId !== undefined ? { workspaceId: record.workspaceId } : {}),
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.enabledSources !== undefined
      ? { enabledSources: record.enabledSources }
      : {}),
    ...(record.planMode !== undefined ? { planMode: record.planMode } : {}),
    ...(record.context !== undefined ? { context: record.context } : {}),
    ...(record.pinnedAt !== undefined ? { pinnedAt: record.pinnedAt } : {}),
    messageCount: record.messages.length,
  };
}

function sortSummaries(list: SessionSummary[]): SessionSummary[] {
  return [...list].sort(comparePinnedRecords);
}

/**
 * 会话管理（v2：服务端为唯一数据源，无 localStorage 缓存）。
 *
 * - 首次挂载 bootstrap：迁移旧 localStorage 会话 → 拉列表 → 拉活跃会话全文
 * - **欢迎空态（v3）**：空库/删除到空时不再自动建会话——`currentSessionId` 为空串，
 *   `sessions` 为空数组，消息区渲染应用欢迎空态。会话只在用户的显式动作落地：
 *   点击「新建会话」（handleCreateNewChat）或提交首条消息（ensureSessionId）。
 *   欢迎语因此永不进入会话数据（历史缺陷：客户端注册表未就绪时，兜底文案被
 *   固化成首条 assistant 消息，刷新后永久可见）。
 * - 完整 messages 只保存在运行期内存缓存（messagesCacheRef），页面刷新即弃
 * - 写操作乐观更新本地状态，后台同步服务端；失败 toast 提示（不回滚，
 *   下次刷新以服务端为准自愈）
 * - useChat 构造顺序环解法不变：setMessages 延迟注册（registerSetMessages），
 *   bootstrap/切换会话拿到完整消息后经它同步进消息流
 */
export function useSessionManager(options?: UseSessionManagerOptions) {
  const currentAppId = options?.appId ?? DEFAULT_APP_ID;
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [currentSessionId, setCurrentSessionIdState] = useState<string>("");
  // bootstrap 完成前 ChatDashboard 显示加载态（会话数据未到，禁止输入）
  const [loaded, setLoaded] = useState(false);
  /**
   * 欢迎态数据源预选（会话未落地时的暂存）：会话落地时随 POST 一并写入，
   * 之后清空。住在会话域而不是 UI 层——它本质上是"待写入下一条会话"的字段。
   */
  const [draftSources, setDraftSourcesState] = useState<string[] | undefined>(
    undefined
  );
  const draftSourcesRef = useRef<string[] | undefined>(undefined);
  const setDraftSources = useCallback((ids: string[] | undefined) => {
    draftSourcesRef.current = ids;
    setDraftSourcesState(ids);
  }, []);
  /**
   * 欢迎态的会话档位预选（Plan/Build）：无会话时切换档位不能是空操作，
   * 否则开关在手感上是坏的。会话落地时随 POST 一并写入。
   */
  const [draftPlanMode, setDraftPlanModeState] = useState<boolean | undefined>(
    undefined
  );
  const draftPlanModeRef = useRef<boolean | undefined>(undefined);
  const setDraftPlanMode = useCallback((value: boolean | undefined) => {
    draftPlanModeRef.current = value;
    setDraftPlanModeState(value);
  }, []);

  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitleText, setEditingTitleText] = useState("");

  // 运行期完整消息缓存（非持久化）：切换会话免重复拉取
  const messagesCacheRef = useRef(new Map<string, SessionRecord["messages"]>());

  // useChat 的 setMessages 延迟注册（构造顺序环）：切换/新建会话时同步消息列表
  const setMessagesRef = useRef<SetMessagesFn | null>(null);
  const registerSetMessages = useCallback((fn: SetMessagesFn) => {
    setMessagesRef.current = fn;
  }, []);
  const setMessages = useCallback(
    (messages: PlatformChatMessage[]) => setMessagesRef.current?.(messages),
    []
  );

  // 最新消息快照：onFinish 保存与数据源锁定判定需要流式期间的最新 messages
  const messagesRef = useRef<PlatformChatMessage[]>([]);
  const syncMessages = useCallback((messages: PlatformChatMessage[]) => {
    messagesRef.current = messages;
  }, []);
  const getMessages = useCallback(() => messagesRef.current, []);

  const currentSessionIdRef = useRef(currentSessionId);
  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  // 会话切换竞态守卫：快速连点时只应用最后一次切换拉到的消息
  const switchSeqRef = useRef(0);

  // 默认会话标题读取器收进 ref：避免 options 依赖扩散
  const defaultSessionTitleRef = useRef(options?.defaultSessionTitle);
  useEffect(() => {
    defaultSessionTitleRef.current = options?.defaultSessionTitle;
  });

  // sessions 的最新快照（异步回调内读取，避免闭包过期）
  const sessionsRef = useRef(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  /** 拉完整会话（缓存命中直接返回）；竞态守卫由调用方配合 switchSeq 使用 */
  const loadSessionRecord = useCallback(
    async (id: string): Promise<SessionRecord | null> => {
      const cached = messagesCacheRef.current.get(id);
      if (cached) {
        return {
          id,
          title: "",
          createdAt: 0,
          updatedAt: 0,
          messages: cached,
        };
      }
      const record = await fetchSession(id);
      if (record) messagesCacheRef.current.set(record.id, record.messages);
      return record;
    },
    []
  );

  // ========== bootstrap：幂等就绪（迁移+空库创建）→ 活跃会话全文（仅首挂载执行） ==========
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // ensureSessionsReady：并发/StrictMode 双调用共享在途 Promise，副作用只执行一次。
        // **不再自动建会话**：空库 = 欢迎空态（纯 UI），会话由用户的显式动作落地。
        const list = await ensureSessionsReady({ appId: currentAppId });
        if (!list) {
          toast("会话服务不可用，请检查服务后刷新", "error");
          return;
        }

        if (cancelled) return;
        setSessions(list.sessions);
        if (list.sessions.length === 0) {
          // 欢迎态：无会话、无消息，等「新建会话」或首条消息提交（ensureSessionId）
          setCurrentSessionIdState("");
          currentSessionIdRef.current = "";
          setMessages([]);
          return;
        }

        const targetId =
          list.activeId && list.sessions.some((s) => s.id === list.activeId)
            ? list.activeId
            : list.sessions[0].id;

        setCurrentSessionIdState(targetId);
        currentSessionIdRef.current = targetId;
        if (targetId !== list.activeId) void setActiveSessionApi(targetId);

        const record = await loadSessionRecord(targetId);
        if (cancelled) return;
        if (record) {
          // 存量 v4 会话 JSON → v5 UIMessage 归一化（读旧写新，幂等）
          setMessages((record.messages as unknown[]).map(normalizeLegacyMessage));
          if (record.context) {
            setSessions((prev) =>
              prev.map((s) => (s.id === targetId ? { ...s, context: record.context } : s))
            );
          }
        }
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ========== 应用切换：当 appId 改变时，重新加载该应用下的专属会话列表 ==========
  const prevAppIdRef = useRef(currentAppId);
  useEffect(() => {
    // 首次挂载已由上面的 bootstrap 覆盖，这里仅处理应用变化
    if (prevAppIdRef.current === currentAppId) return;
    prevAppIdRef.current = currentAppId;

    let cancelled = false;
    (async () => {
      setLoaded(false);
      try {
        const result = await fetchSessionList({ appId: currentAppId });
        if (cancelled) return;
        if (!result) {
          toast("获取应用会话列表失败", "error");
          return;
        }

        setSessions(result.sessions);
        if (result.sessions.length > 0) {
          const targetId =
            result.activeId && result.sessions.some((s) => s.id === result.activeId)
              ? result.activeId
              : result.sessions[0].id;
          setCurrentSessionIdState(targetId);
          currentSessionIdRef.current = targetId;
          switchSeqRef.current++;

          const record = await loadSessionRecord(targetId);
          if (cancelled) return;
          if (record) {
            // 存量 v4 会话 JSON → v5 UIMessage 归一化（读旧写新，幂等）
          setMessages((record.messages as unknown[]).map(normalizeLegacyMessage));
          }
        } else {
          // 目标应用尚无会话：同样进入欢迎空态（不落库）
          setCurrentSessionIdState("");
          currentSessionIdRef.current = "";
          switchSeqRef.current++;
          setMessages([]);
        }
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentAppId, loadSessionRecord, setMessages]);

  // ========== 写操作（乐观更新 + 后台同步服务端） ==========

  /**
   * 保存消息列表到指定会话（缺省为当前活跃会话）。
   * 流式期间用户可能已切换会话，调用方应传入发起请求时的 sessionId，
   * 避免把 A 会话的内容写进 B 会话。
   */
  const saveCurrentSessionMessages = useCallback(
    (
      newMessages: PlatformChatMessage[],
      targetSessionId?: string,
      options?: { silent?: boolean; keepalive?: boolean }
    ) => {
      const activeId = targetSessionId ?? currentSessionIdRef.current;
      if (!activeId || newMessages.length === 0) return;

      // 标题推导（本地乐观更新与提交服务端的口径一致）
      const summary = sessionsRef.current.find((s) => s.id === activeId);
      const firstUser = newMessages.find((m) => m.role === "user");
      const nextTitle =
        summary && isDefaultSessionTitle(summary.title) && firstUser
          ? generateSessionTitle(messageText(firstUser))
          : undefined;

      // 本地缓存与列表摘要乐观更新
      messagesCacheRef.current.set(
        activeId,
        newMessages as unknown as SessionRecord["messages"]
      );
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.id === activeId);
        if (idx === -1) return prev;
        const next = [...prev];
        next[idx] = {
          ...prev[idx],
          ...(nextTitle ? { title: nextTitle } : {}),
          updatedAt: Date.now(),
          messageCount: newMessages.length,
        };
        return sortSummaries(next);
      });

      // 后台同步服务端
      // 注意：context.lastPromptTokens（token 锚点）只由服务端 analyze handler
      // 按最后一步单步实测写入，客户端保存消息时绝不同步 context——
      // useChat 的累计 usage 会覆盖实测锚点导致剪枝判定虚高。
      // 成功保存后，服务端会返回携带最新实测 context 的 SessionSummary，客户端原子同步回 setSessions
      void updateSessionApi(
        activeId,
        {
          messages: newMessages as unknown as SessionRecord["messages"],
          ...(nextTitle ? { title: nextTitle } : {}),
        },
        options?.keepalive ? { keepalive: true } : undefined
      ).then((res) => {
        if (!res && !options?.silent) {
          toast("会话保存失败，刷新后以服务端内容为准", "error");
        } else if (res?.context) {
          setSessions((prev) =>
            prev.map((s) => (s.id === activeId ? { ...s, context: res.context } : s))
          );
        }
      });
    },
    []
  );

  /** 创建空会话时带上欢迎态预选（数据源/档位，无预选则不下发字段） */
  const draftSessionFields = useCallback(() => {
    return {
      ...(draftSourcesRef.current
        ? { enabledSources: draftSourcesRef.current }
        : {}),
      ...(draftPlanModeRef.current !== undefined
        ? { planMode: draftPlanModeRef.current }
        : {}),
    };
  }, []);

  // 新建会话（可选绑定特定 workspaceId）。
  // 欢迎语不再随会话落库：新会话就是一条**空会话**，消息区渲染应用欢迎空态。
  // 已在空白会话（无消息）时不再重复建库——否则连点会在历史里堆积空会话。
  const handleCreateNewChat = useCallback(async (opts?: { workspaceId?: string }) => {
    if (!opts?.workspaceId && currentSessionIdRef.current) {
      // 空白会话判定取服务端摘要的 messageCount（不依赖 useChat 的快照同步时序）
      const current = sessionsRef.current.find(
        (s) => s.id === currentSessionIdRef.current
      );
      if ((current?.messageCount ?? 0) === 0) return;
    }
    const created = await createSessionApi({
      appId: currentAppId,
      ...(opts?.workspaceId ? { workspaceId: opts.workspaceId } : {}),
      title: "新建会话",
      messages: [],
      ...draftSessionFields(),
    });
    if (!created) {
      toast("新建会话失败", "error");
      return;
    }
    setDraftSources(undefined);
    setDraftPlanMode(undefined);
    messagesCacheRef.current.set(created.id, created.messages);
    setSessions((prev) => sortSummaries([toSummaryLocal(created), ...prev]));
    setCurrentSessionIdState(created.id);
    currentSessionIdRef.current = created.id;
    switchSeqRef.current++;
    setMessages(created.messages as unknown as PlatformChatMessage[]);
    void setActiveSessionApi(created.id);
  }, [
    setMessages,
    currentAppId,
    draftSessionFields,
    setDraftSources,
    setDraftPlanMode,
  ]);

  // 欢迎态下的「会话落地」：首条消息提交前确保存在会话（无则创建空会话）。
  // 这是空库/草稿态唯一的建会话入口——用户主动输入即建会话意图。
  const ensureSessionInFlightRef = useRef<Promise<string | null> | null>(null);
  const ensureSessionId = useCallback(async (): Promise<string | null> => {
    const existing = currentSessionIdRef.current;
    if (existing) return existing;
    const inFlight = ensureSessionInFlightRef.current;
    if (inFlight) return inFlight;

    const task = (async () => {
      const created = await createSessionApi({
        appId: currentAppId,
        title: defaultSessionTitleRef.current ?? "新建会话",
        messages: [],
        ...draftSessionFields(),
      });
      if (!created) {
        toast("新建会话失败", "error");
        return null;
      }
      setDraftSources(undefined);
      setDraftPlanMode(undefined);
      messagesCacheRef.current.set(created.id, created.messages);
      setSessions((prev) => sortSummaries([toSummaryLocal(created), ...prev]));
      setCurrentSessionIdState(created.id);
      currentSessionIdRef.current = created.id;
      switchSeqRef.current++;
      void setActiveSessionApi(created.id);
      return created.id;
    })();
    ensureSessionInFlightRef.current = task;
    try {
      return await task;
    } finally {
      ensureSessionInFlightRef.current = null;
    }
  }, [currentAppId, draftSessionFields, setDraftSources, setDraftPlanMode]);

  // 切换会话（竞态守卫：快速连点只应用最后一次）
  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (sessionId === currentSessionIdRef.current) return;
      const seq = ++switchSeqRef.current;
      setCurrentSessionIdState(sessionId);
      currentSessionIdRef.current = sessionId;
      void setActiveSessionApi(sessionId);

      const record = await loadSessionRecord(sessionId);
      if (seq !== switchSeqRef.current) return; // 已被更新的切换取代
      if (record) {
        setMessages((record.messages as unknown[]).map(normalizeLegacyMessage));
        if (record.context) {
          setSessions((prev) =>
            prev.map((s) => (s.id === sessionId ? { ...s, context: record.context } : s))
          );
        }
      } else {
        toast("会话加载失败", "error");
      }
    },
    [loadSessionRecord, setMessages]
  );

  // 删除会话
  const handleDeleteSession = useCallback(
    async (e: React.MouseEvent, sessionId: string) => {
      e.stopPropagation();
      const remaining = sessionsRef.current.filter((s) => s.id !== sessionId);
      const wasCurrent = currentSessionIdRef.current === sessionId;

      // 仅剩一条时：删除后回到欢迎空态（不再自动补一条空会话）
      if (remaining.length === 0) {
        const ok = await deleteSessionApi(sessionId);
        if (!ok) {
          toast("删除会话失败", "error");
          return;
        }
        messagesCacheRef.current.delete(sessionId);
        setSessions([]);
        setCurrentSessionIdState("");
        currentSessionIdRef.current = "";
        switchSeqRef.current++;
        setMessages([]);
        void setActiveSessionApi(null);
        return;
      }

      const ok = await deleteSessionApi(sessionId);
      if (!ok) {
        toast("删除会话失败", "error");
        return;
      }
      messagesCacheRef.current.delete(sessionId);
      setSessions(sortSummaries(remaining));

      if (wasCurrent) {
        const next = sortSummaries(remaining)[0];
        setCurrentSessionIdState(next.id);
        switchSeqRef.current++;
        void setActiveSessionApi(next.id);
        const record = await loadSessionRecord(next.id);
        if (record) setMessages((record.messages as unknown[]).map(normalizeLegacyMessage));
      }
    },
    [loadSessionRecord, setMessages]
  );

  // 开始重命名会话
  const handleStartRename = useCallback(
    (e: React.MouseEvent, session: SessionSummary) => {
      e.stopPropagation();
      setEditingSessionId(session.id);
      setEditingTitleText(session.title);
    },
    []
  );

  // 确认保存重命名
  const handleSaveRename = useCallback((sessionId: string) => {
    setEditingTitleText((text) => {
      const trimmed = text.trim();
      if (trimmed) {
        setSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, title: trimmed } : s))
        );
        void updateSessionApi(sessionId, { title: trimmed }).then((ok) => {
          if (!ok) toast("重命名保存失败", "error");
        });
      }
      return text;
    });
    setEditingSessionId(null);
  }, []);

  // 清空所有历史会话（清空后回到欢迎空态，不再自动补建会话）
  const handleClearAllSessions = useCallback(async () => {
    if (!confirm("确定要清空全部历史会话记录吗？此操作不可逆。")) return;
    const all = sessionsRef.current;
    const results = await Promise.all(all.map((s) => deleteSessionApi(s.id)));
    if (results.some((ok) => !ok)) {
      toast("部分会话删除失败，请刷新后重试", "error");
    }
    messagesCacheRef.current.clear();
    setSessions([]);
    setCurrentSessionIdState("");
    currentSessionIdRef.current = "";
    switchSeqRef.current++;
    setMessages([]);
    void setActiveSessionApi(null);
  }, [setMessages]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === currentSessionId),
    [sessions, currentSessionId]
  );

  // 通用交互模式（Plan 规划方案 / Build 直接构建）：随会话持久化在服务端，undefined = 默认 plan。
  // 欢迎态（无会话）用预选值兜底，避免切换档位成为空操作。
  const planMode = activeSession?.planMode ?? draftPlanMode ?? true;
  const interactionMode: "plan" | "build" = planMode ? "plan" : "build";

  const setPlanMode = useCallback(
    (value: boolean) => {
      const id = currentSessionIdRef.current;
      if (!id) {
        // 欢迎态：档位预选（随会话创建写入，见 draftSessionFields）
        setDraftPlanMode(value);
        return;
      }
      setSessions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, planMode: value } : s))
      );
      void updateSessionApi(id, { planMode: value }).then((ok) => {
        if (!ok) toast("模式设置保存失败", "error");
      });
    },
    [setDraftPlanMode]
  );

  const setInteractionMode = useCallback(
    (mode: "plan" | "build") => {
      setPlanMode(mode === "plan");
    },
    [setPlanMode]
  );

  // 分叉：从某条消息复制前缀历史生成新会话并切换过去
  const forkSession = useCallback(
    async (messageId: string) => {
      const sourceId = currentSessionIdRef.current;
      if (!sourceId) return;
      const created = await forkSessionApi(sourceId, messageId);
      if (!created) {
        toast("分叉失败", "error");
        return;
      }
      // 服务端 fork 原样复制存储消息（源会话可能是存量 v4 形状）——与其他
      // 加载路径同口径归一化，否则分叉后首屏视图模型读 parts 为空而显示空白
      const forkMessages = (created.messages as unknown[]).map(normalizeLegacyMessage);
      messagesCacheRef.current.set(
        created.id,
        forkMessages as unknown as SessionRecord["messages"]
      );
      setSessions((prev) => sortSummaries([toSummaryLocal(created), ...prev]));
      setCurrentSessionIdState(created.id);
      switchSeqRef.current++;
      setMessages(forkMessages);
      void setActiveSessionApi(created.id);
      toast("已分叉为新会话", "success");
    },
    [setMessages]
  );

  // 回滚重问：截断到某条用户消息之前（该消息内容返回给调用方填入输入框），
  // 上下文元数据一并清除（历史已变，旧锚点/摘要失效）。
  // 返回被回滚消息的内容；消息不存在或不是用户消息返回 null。
  const rewindSession = useCallback(
    (messageId: string): string | null => {
      const activeId = currentSessionIdRef.current;
      if (!activeId) return null;
      const messages = messagesRef.current;
      const idx = messages.findIndex((m) => m.id === messageId);
      if (idx === -1 || messages[idx].role !== "user") return null;

      const truncated = messages.slice(0, idx);
      const rewound = messages[idx];
      messagesCacheRef.current.set(
        activeId,
        truncated as unknown as SessionRecord["messages"]
      );
      setSessions((prev) => {
        const i = prev.findIndex((s) => s.id === activeId);
        if (i === -1) return prev;
        const next = [...prev];
        next[i] = {
          ...prev[i],
          updatedAt: Date.now(),
          messageCount: truncated.length,
        };
        return sortSummaries(next);
      });
      setMessages(truncated);
      void updateSessionApi(activeId, {
        messages: truncated as unknown as SessionRecord["messages"],
        context: null, // 历史已变：重置 token 锚点与摘要缓存
      }).then((ok) => {
        if (!ok) toast("回滚保存失败，刷新后以服务端内容为准", "error");
      });
      return messageText(rewound);
    },
    [setMessages]
  );

  // 更新会话的数据源选择（undefined = 全选，线上以 null 清除）
  const updateSessionSources = useCallback(
    (sessionId: string, ids: string[] | undefined) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const copy = { ...s };
          if (ids === undefined) delete copy.enabledSources;
          else copy.enabledSources = ids;
          return copy;
        })
      );
      void updateSessionApi(sessionId, {
        enabledSources: ids ?? null,
      }).then((ok) => {
        if (!ok) toast("数据源设置保存失败", "error");
      });
    },
    []
  );

  // 置顶 / 取消置顶会话（乐观更新并同步服务端）
  const handleTogglePinSession = useCallback(
    (e: React.MouseEvent, sessionId: string) => {
      e.stopPropagation();
      const target = sessionsRef.current.find((s) => s.id === sessionId);
      if (!target) return;
      const prevPinnedAt = target.pinnedAt;
      const nextPinnedAt = prevPinnedAt ? undefined : Date.now();
      setSessions((prev) => {
        const next = prev.map((s) => {
          if (s.id !== sessionId) return s;
          const copy = { ...s };
          if (nextPinnedAt === undefined) delete copy.pinnedAt;
          else copy.pinnedAt = nextPinnedAt;
          return copy;
        });
        return sortSummaries(next);
      });
      void updateSessionApi(sessionId, {
        pinnedAt: nextPinnedAt ?? null,
      }).then((res) => {
        if (!res) {
          // 服务端失败时回滚本地置顶态并提示
          setSessions((prev) => {
            const reverted = prev.map((s) => {
              if (s.id !== sessionId) return s;
              const copy = { ...s };
              if (prevPinnedAt === undefined) delete copy.pinnedAt;
              else copy.pinnedAt = prevPinnedAt;
              return copy;
            });
            return sortSummaries(reverted);
          });
          toast("置顶状态保存失败", "error");
        }
      });
    },
    []
  );

  return {
    sessions,
    currentSessionId,
    activeSession,
    loaded,
    editingSessionId,
    editingTitleText,
    setEditingSessionId,
    setEditingTitleText,
    saveCurrentSessionMessages,
    updateSessionSources,
    registerSetMessages,
    syncMessages,
    getMessages,
    ensureSessionId,
    draftSources,
    setDraftSources,
    draftPlanMode,
    setDraftPlanMode,
    handleCreateNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleStartRename,
    handleSaveRename,
    handleTogglePinSession,
    handleClearAllSessions,
    forkSession,
    rewindSession,
    planMode,
    setPlanMode,
    interactionMode,
    setInteractionMode,
  };
}
