"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GINKGO_DATA_PART_TYPE } from "@ginkgolab/app-sdk";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type FileUIPart } from "ai";
import {
  messageText,
  toViewModelMessage,
  type PlatformChatMessage,
  type PlatformStreamPayload,
  type ViewModelMessage,
} from "@/lib/uiMessage";

/** 上传聊天图片附件引用（上传换 URL 后经 FileUIPart 下发） */
interface ChatAttachmentRef {
  name?: string;
  contentType?: string;
  url: string;
}
import {
  buildStreamErrorMessage,
  createChatStreamFetch,
  diagnoseChatStreamError,
  isAbortError,
  resolveStreamMeta,
  type ChatRequestMetadata,
} from "@/lib/chatStreamDiagnostics";
import { upsertMessage } from "@/lib/messages";
import { deriveContextUsage, lastContextUsageFromData } from "@/lib/contextUsage";
import { toast } from "@ginkgolab/components/ui/toast";
import { t } from "@/i18n";
import type { ToolApprovalDecisionPayload } from "@/components/chat/ToolApprovalCard";
import { useStreamingSessionTracking } from "./useStreamingSessionTracking";
import type { SessionSummary } from "@/lib/sessionStore";

/** v5 message → 视图模型的对象缓存（引用稳定，见 viewMessages 处注释） */
const viewMessageCache = new WeakMap<PlatformChatMessage, ViewModelMessage>();

/**
 * 上传聊天图片附件：multipart → POST /api/workspace → 沙箱 attachments/ 落盘
 * 并返回引用 URL。失败返回 null（该图片被丢弃，文本照发）。
 */
async function uploadChatAttachment(
  base: { appId: string; sessionId: string },
  item: { file: File; name: string }
): Promise<ChatAttachmentRef | null> {
  const form = new FormData();
  form.set("appId", base.appId);
  form.set("sessionId", base.sessionId);
  form.set("file", item.file);
  try {
    const response = await fetch("/api/workspace", { method: "POST", body: form });
    if (!response.ok) {
      console.warn(
        "[chat] 图片上传失败:",
        item.name,
        await response.text().catch(() => response.status)
      );
      return null;
    }
    const data = (await response.json()) as {
      url?: string;
      contentType?: string;
    };
    if (!data.url) return null;
    return { name: item.name, contentType: data.contentType ?? item.file.type, url: data.url };
  } catch (error) {
    console.warn("[chat] 图片上传异常:", item.name, error);
    return null;
  }
}
import { isConfirmAction, normalizeRendererAction, type RendererAction } from "@ginkgolab/app-sdk";

type SessionId = string | null;

/**
 * 构造 /api/analyze 的 UI message stream transport（模块级工厂）：
 * headers/body 随每次 sendMessage/regenerate 显式下发（v2 无静态选项），
 * fetch 经 stableFetch 注入（ref 解引用在 fetch 调用时，render 期零访问）。
 * transport identity 必须恒定——重建会丢 useChat 的消息状态。
 */
function createAnalyzeTransport(fetchImpl: typeof fetch): DefaultChatTransport<PlatformChatMessage> {
  return new DefaultChatTransport<PlatformChatMessage>({ api: "/api/analyze", fetch: fetchImpl });
}

/**
 * 流诊断上下文（模块级单例）：v2 的 Chat 实例固化首 render 的 transport/fetch，
 * 归因值（appId/model/currentSessionId）必须绕过固化读取最新值——useRef 派生链
 * 会被 react-hooks/refs 拦（render 期传 ref 派生回调给工厂），改用模块变量：
 * 组件每次 render 直接覆写（自然同步），customFetch 恒定回调请求时读取。
 * 单用户本地应用 + 单 ChatDashboard 实例 + 多 tab 各自 JS 隔离 → 单例安全。
 */
let chatDiagContext: { appId: string; model: string; currentSessionId?: string } = {
  appId: "",
  model: "",
};

/**
 * 单轮请求体：会话档位 + 确认来源标记。
 * `confirm` 不是第三个模式——它表示"本轮由用户确认动作发起"，由应用自行解释。
 */
type TurnBody = {
  mode: "plan" | "build";
  confirm?: boolean;
  /** 渲染动作携带的结构化载荷（澄清答复 / 方法 id），仅当轮有效 */
  actionPayload?: Record<string, unknown>;
  /** A1 工具审批裁决（ToolApprovalCard 上行，仅当轮有效不持久化） */
  toolApprovalDecision?: ToolApprovalDecisionPayload;
  /** 交互卡结构化回复（InteractionCard 上行，docs/interaction-spec-plan.md；仅当轮有效） */
  interactionReply?: InteractionReplyPayload;
};

/** 交互卡回复载荷（服务端 InteractionReply 同构；宿主侧独立声明避免渲染层耦合 SDK 形态漂移） */
export interface InteractionReplyPayload {
  id: string;
  action: "submit" | "cancel";
  values: Record<string, string>;
  note?: string;
}

/**
 * 会话流控制器（宿主组合层）：useChat 实例 + 流式生命周期 + 会话动作的整体封装。
 *
 * 职责边界：
 * - **流生命周期**：错误诊断与容错落盘、onFinish 定向写回发起会话、脱钩/终止
 *   两态处置、后台续跑跟踪（委托 useStreamingSessionTracking）；
 * - **无缝重连**：页面刷新/切回会话时探测服务端在途任务并 reload 续接；
 * - **Plan-first 状态机**：方案待确认派生 + 请求体 mode 判定；
 * - **持久化防线**：流式节流落盘 + beforeunload/pagehide 最终落盘；
 * - **上下文用量派生**：多级兜底（StreamData → fallback → 会话锚点 → 注解回溯 → 粗估）
 *   与 finops_cost 累计计费汇总。
 *
 * 数据源选择 / chat body 组装归数据源域（组件层组装后以 body 传入）；
 * 应用解析归 useActiveApp；会话 CRUD 归 useSessionManager——本 hook 只编排流。
 */
export function useChatSessionController(options: {
  /** 应用 ID（流错误诊断归因） */
  appId: string;
  model: string;
  contextWindow: string | number;
  authHeaders: () => Record<string, string>;
  /** 请求体（数据源域组装：chatBody + appId/sources/sessionId） */
  body: Record<string, unknown>;
  // ---- 会话管理依赖（useSessionManager）----
  currentSessionId: SessionId;
  activeSession: SessionSummary | null | undefined;
  sessionsLoaded: boolean;
  getMessages: () => PlatformChatMessage[];
  saveCurrentSessionMessages: (
    messages: PlatformChatMessage[],
    sessionId?: string,
    opts?: { silent?: boolean; keepalive?: boolean }
  ) => void;
  registerSetMessages: (fn: (messages: PlatformChatMessage[]) => void) => void;
  syncMessages: (messages: PlatformChatMessage[]) => void;
  /** 欢迎态下确保会话存在（无则创建空会话）；返回 null 表示建会话失败 */
  ensureSessionId: () => Promise<string | null>;
  handleSelectSession: (sessionId: string) => Promise<void> | void;
  handleCreateNewChat: (opts?: { workspaceId?: string }) => Promise<void> | void;
  handleDeleteSession: (
    e: React.MouseEvent,
    sessionId: string
  ) => void | Promise<void>;
  forkSession: (messageId: string) => Promise<unknown>;
  rewindSession: (messageId: string) => string | null;
  planMode: boolean;
  setPlanMode: (value: boolean) => void;
}) {
  const {
    appId,
    model,
    contextWindow,
    authHeaders,
    body,
    currentSessionId,
    activeSession,
    sessionsLoaded,
    getMessages,
    saveCurrentSessionMessages,
    registerSetMessages,
    syncMessages,
    ensureSessionId,
    handleSelectSession,
    handleCreateNewChat,
    handleDeleteSession,
    forkSession,
    rewindSession,
    planMode,
    setPlanMode,
  } = options;

  // useChat 以欢迎语初始化，会话全文由 useSessionManager bootstrap 后
  // 经 registerSetMessages 注入（构造顺序环解法，见 hook 注释）。
  // 发起请求时的会话 id：流式期间用户可能切换会话，onFinish 须写回发起会话
  const streamingSessionIdRef = useRef<string | null>(null);
  // 流式跟踪动作桥：handleChatError 构造于 useChat 的 onError 位（早于跟踪
  // hook 拿到 isLoading），经 latest-ref 注入解构造顺序环
  // （同 registerSetMessages 模式，见 useSessionManager 注释）
  const streamTrackingRef = useRef<{ markStreamEnd: () => void }>({
    markStreamEnd: () => {},
  });
  // 当前正在进行的会话流请求元数据（用于在流中断/异常时进行高精度故障排查与耗时诊断）
  const chatRequestMetaRef = useRef<ChatRequestMetadata | null>(null);
  // 上下文用量兜底（仅在未收到 StreamData 时生效，按 sessionId 绑定）
  const [fallbackPromptTokens, setFallbackPromptTokens] = useState<{
    sessionId?: string;
    tokens: number;
  } | null>(null);

  const handleChatError = useCallback(
    (err: Error) => {
      // 1. 控制台结构化诊断（归因/排查指引/存活探测，test 环境静默）
      const { meta, elapsedMs } = resolveStreamMeta(err, chatRequestMetaRef.current);
      diagnoseChatStreamError(
        err,
        {
          fallbackSessionId: streamingSessionIdRef.current || currentSessionId || undefined,
          fallbackAppId: appId,
          fallbackModel: model,
        },
        meta,
        elapsedMs
      );

      // 2. 容错落盘：确保当前提问及已有生成内容不会丢失，会话不中断
      const targetId = streamingSessionIdRef.current;
      if (targetId) {
        try {
          const msgs = getMessages();
          if (msgs && msgs.length > 0) {
            saveCurrentSessionMessages(msgs, targetId, { silent: true });
          }
        } catch (saveErr) {
          console.error("[ChatDashboard] 错误态紧急保存会话失败:", saveErr);
        }
      }

      // 3. 用户主动暂停/终止请求不弹报错提示
      streamTrackingRef.current.markStreamEnd();
      if (isAbortError(err)) {
        return;
      }

      toast(buildStreamErrorMessage(err, elapsedMs), "error");
    },
    [appId, currentSessionId, getMessages, model, saveCurrentSessionMessages]
  );
  // useChat v2 只在首帧构造 Chat 实例（options 回调固化），onError 经 latest-ref
  // 转发——否则切换会话/应用/模型后错误归因仍用首帧的旧值
  const handleChatErrorRef = useRef(handleChatError);
  useEffect(() => {
    handleChatErrorRef.current = handleChatError;
  }, [handleChatError]);
  // 诊断上下文同步（effect 写模块变量：先于任何用户事件请求，归因值恒最新）
  useEffect(() => {
    chatDiagContext = { appId, model, currentSessionId: currentSessionId ?? undefined };
  }, [appId, model, currentSessionId]);
  // 增强型流请求 Fetch：耗时记录 / HTTP 错误拦截 / 全链路排查元数据（实现见 chatStreamDiagnostics）。
  // identity 恒定（读模块变量，零 ref）：v2 Chat 固化首 render transport，回调必须跨 render 稳定
  const customFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) =>
      createChatStreamFetch({
        getContext: () => ({
          sessionId:
            streamingSessionIdRef.current || chatDiagContext.currentSessionId || undefined,
          appId: chatDiagContext.appId,
          model: chatDiagContext.model,
        }),
        onMeta: (meta) => {
          chatRequestMetaRef.current = meta;
        },
      })(input, init),
    []
  );

  // 自持输入态（v2 useChat 不再内建 input/handleInputChange/handleSubmit）
  const [input, setInput] = useState("");
  const handleInputChange = useCallback(
    (
      e: React.ChangeEvent<HTMLInputElement> | React.ChangeEvent<HTMLTextAreaElement>
    ) => {
      setInput(e.target.value);
    },
    []
  );
  // 平台数据载荷收集（v2：服务端 data-ginkgo part 经 onData 下发；
  // v1 的 StreamData 数组语义由该 state 承接，contextUsage 派生链不改）
  const [platformData, setPlatformData] = useState<PlatformStreamPayload[]>([]);
  // useChat v2 的 Chat 实例只在首帧构造、回调闭包固化——onFinish 不能直接读
  // state（永远是首帧的空数组）。用 ref 承接最新载荷，供 onFinish 提取 context_usage；
  // state 仅用于渲染层的用量派生
  const platformDataRef = useRef<PlatformStreamPayload[]>([]);
  const clearPlatformData = useCallback(() => {
    platformDataRef.current = [];
    setPlatformData([]);
  }, []);
  // 当前会话 id 的最新值（useChat 首帧闭包用 ref 取最新，避免切会话后写错归属）
  const currentSessionIdRef = useRef(currentSessionId);
  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  // transport 恒定（customFetch identity 恒定）：v2 的 Chat 实例固化首 render
  // transport——重建实例会丢消息状态，identity 必须稳定。
  // headers/body 走每次 sendMessage/regenerate 的 ChatRequestOptions 显式下发
  // customFetch（useCallback，体内读 streamingSessionIdRef 等）只被存进 transport
  // 不在 render 期调用——fetch 网络调用时才执行；规则对「render 期把 ref 派生
  // 回调传给工厂函数」的静态判定在此为误报
  // eslint-disable-next-line react-hooks/refs
  const transport = useMemo(() => createAnalyzeTransport(customFetch), [customFetch]);

  const {
    messages,
    setMessages,
    status,
    sendMessage,
    regenerate,
    stop,
    error,
  } = useChat<PlatformChatMessage>({
    transport,
    onError: (err) => handleChatErrorRef.current(err),
    // 欢迎语不是会话数据：空态由宿主欢迎屏渲染（见 WelcomeScreen）。
    // 这里必须从空消息开始，否则「首屏无消息」的判定永远为假。
    messages: [],
    // 流式渲染合批：SSE 增量频率远超人眼可辨（推理模型思考流尤甚），
    // 每个 delta 全量重渲染 + 长文重排是页面卡死的根因。throttleit 为
    // leading+trailing 语义，末尾增量保证冲刷，最终内容不丢
    experimental_throttle: 100,
    onData: (dataPart) => {
      // 平台载荷（data-ginkgo part）：keep_alive 是瞬态保活、无消费价值，过滤
      const payload = (dataPart as { data?: PlatformStreamPayload }).data;
      if (payload && typeof payload === "object" && payload.type !== "keep_alive") {
        platformDataRef.current = [...platformDataRef.current, payload];
        setPlatformData(platformDataRef.current);
      }
    },
    onFinish: ({ message }) => {
      // 流式结束时保存：用 getMessages() 读取最新列表（含多步工具调用的中间消息），
      // upsert 防止与 AI SDK 已合入的最终消息重复；写回发起请求时的会话。
      // 仅在仍持有流式会话标记时落盘——标记被清空（切换/新建已停流）说明
      // 这条 finish 属于旧会话，静默丢弃，防止把 A 会话内容写进 B。
      const targetId = streamingSessionIdRef.current;
      // 上下文用量：记录兜底值（优先消费平台 data part 中的真实单步实测值；
      // v2 onFinish 回调不再携带 options.usage，多步累加值兜底随之移除）
      const streamedUsage = lastContextUsageFromData(platformDataRef.current);
      const validTokens =
        typeof streamedUsage === "number" && Number.isFinite(streamedUsage) && streamedUsage > 0
          ? streamedUsage
          : undefined;
      if (validTokens) {
        setFallbackPromptTokens({
          sessionId: targetId || currentSessionIdRef.current || undefined,
          tokens: validTokens,
        });
      }
      if (targetId) {
        saveCurrentSessionMessages(
          upsertMessage(getMessages(), message as PlatformChatMessage),
          targetId
        );
      }
      markStreamEnd();
    },
  });
  // v1 isLoading → v2 status 派生（submitted|streaming = 在途）
  const isLoading = status === "submitted" || status === "streaming";

  // append/reload 的 v2 语义包装（调用方签名不变：append 发纯文本、reload 重发）。
  // 二者同时供 probe 重连（必须合并 props.body 携带 apiKey/baseURL/model）与
  // 对外返回面使用——声明顺序置于 useChat 之后、probe effect 之前。
  const appendCompat = useCallback(
    (message: { content: string }, options?: { body?: Record<string, unknown> }) =>
      sendMessage(
        { text: message.content },
        {
          headers: authHeaders(),
          body: { ...body, ...options?.body },
        }
      ) as Promise<unknown>,
    [sendMessage, authHeaders, body]
  );
  const reloadCompat = useCallback(
    (options?: { body?: Record<string, unknown> }) =>
      regenerate({ headers: authHeaders(), body: { ...body, ...options?.body } }) as Promise<unknown>,
    [regenerate, authHeaders, body]
  );
  // 流式会话跟踪（直连流 + 脱钩后台续跑集合 + 轮询撤下），封装见 hook 注释；
  // activeStreamSessionId 仅在 hook 内部参与 streamingSessionIds 派生，调用方不直接消费
  const {
    markStreamStart,
    markStreamEnd,
    markDetached,
    clearBackground,
    isBackgroundRunning,
    streamingSessionIds,
    streamingAppIds,
  } = useStreamingSessionTracking({
    currentSessionId,
    currentAppId: appId,
    isLoading,
    authHeaders,
  });
  // latest-ref 注入：让构造于 useChat 之前的 handleChatError 拿到终结动作
  // （markStreamEnd 恒稳定，本 effect 实际只运行一次）
  useEffect(() => {
    streamTrackingRef.current = { markStreamEnd };
  }, [markStreamEnd]);
  // 上下文用量派生计算：常驻保底展示（未发消息时为 0），无任何闪烁
  const effectiveFallbackTokens =
    fallbackPromptTokens && (!fallbackPromptTokens.sessionId || fallbackPromptTokens.sessionId === currentSessionId)
      ? fallbackPromptTokens.tokens
      : null;
  const contextUsage = deriveContextUsage(
    platformData,
    effectiveFallbackTokens,
    model,
    contextWindow,
    activeSession?.context?.lastPromptTokens,
    messages
  );
  // 会话多轮累计实际计费 Token 消耗与美元成本汇总（从 assistant 消息的
  // finops_cost 平台载荷派生——v5 下经 data-ginkgo part 下发，存量会话
  // 经 normalize 也归一为同形态）
  const cumulativeStats = useMemo(() => {
    let totalTokens = 0;
    let totalCostUsd = 0;
    let hasCost = false;
    for (const m of messages) {
      const parts = Array.isArray(m.parts) ? m.parts : [];
      for (const part of parts) {
        const payload =
          (part as { type?: string; data?: unknown }).type === GINKGO_DATA_PART_TYPE
            ? (part as { data: unknown }).data
            : undefined;
        if (
          payload !== undefined &&
          typeof payload === "object" &&
          payload !== null &&
          (payload as { type?: unknown }).type === "finops_cost"
        ) {
          const costAnn = payload as { totalTokens?: number; costUsd?: number };
          if (typeof costAnn.totalTokens === "number" && Number.isFinite(costAnn.totalTokens)) {
            totalTokens += costAnn.totalTokens;
          }
          if (typeof costAnn.costUsd === "number" && Number.isFinite(costAnn.costUsd)) {
            totalCostUsd += costAnn.costUsd;
            hasCost = true;
          }
        }
      }
    }
    return {
      totalTokens: totalTokens > 0 ? totalTokens : undefined,
      costUsd: hasCost ? totalCostUsd : undefined,
    };
  }, [messages]);
  // useChat 就绪后注入 setMessages 与最新消息快照（均由 useSessionManager 内部持有）
  useEffect(() => {
    registerSetMessages(setMessages);
  }, [setMessages, registerSetMessages]);
  useEffect(() => {
    syncMessages(messages);
  }, [messages, syncMessages]);
  // 流式中进度快照与页面离开保护：
  // 1. 每当 messages 更新且处于生成中（isLoading），节流存盘（避免刷新或意外关闭导致已生成内容全丢）
  // 2. 页面刷新/关闭（beforeunload/pagehide）时立即进行最终落盘
  const lastSaveTimeRef = useRef(0);
  const saveTimerRef = useRef<NodeJS.Timeout | null>(null);
  useEffect(() => {
    if (!isLoading || !streamingSessionIdRef.current) return;
    const now = Date.now();
    const sessionId = streamingSessionIdRef.current;
    // 节流 2.5 秒保存一次增量进度（流式中间进度静默保存，不打扰用户）
    if (now - lastSaveTimeRef.current > 2500) {
      lastSaveTimeRef.current = now;
      saveCurrentSessionMessages(messages, sessionId, { silent: true });
    } else if (!saveTimerRef.current) {
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        lastSaveTimeRef.current = Date.now();
        saveCurrentSessionMessages(getMessages(), sessionId, { silent: true });
      }, 2500);
    }
  }, [messages, isLoading, saveCurrentSessionMessages, getMessages]);
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    const handleUnload = () => {
      if (isLoading && streamingSessionIdRef.current) {
        const msgs = getMessages();
        if (msgs.length > 0) {
          saveCurrentSessionMessages(msgs, streamingSessionIdRef.current, {
            silent: true,
            keepalive: true,
          });
        }
      }
    };
    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pagehide", handleUnload);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("pagehide", handleUnload);
    };
  }, [isLoading, getMessages, saveCurrentSessionMessages]);
  // 会话开始（存在用户消息）即锁定数据源选择：仅初始会话（只有欢迎语）可勾选
  const sourcesLocked = messages.some((m) => m.role === "user");
  // 方案确认状态机（全应用统一语义）：**键入回复一律保持 Plan**（agent 修订方案并重新
  // 请求确认——修订意见不是确认）；唯一的升级路径是「确认类动作」
  // （type 命中 ginkgo.confirm-plan / ginkgo.approve-build），由 handleRendererAction
  // 统一处理。卡片/兜底的识别都在 MessageList，控制器不做第二套文案匹配。
  const turnBody = useCallback((): TurnBody => {
    return planMode ? { mode: "plan" } : { mode: "build" };
  }, [planMode]);
  // 页面刷新 / 会话挂载后无缝重连：
  // 若服务端当前会话仍有在途后台流式任务，自动发起 reload 重连，无缝续接输出
  // isLoadingRef：探测回调里复查最新流式状态。闭包捕获的 isLoading 可能已过期
  // （fetch 返回与 React 重渲染之间有窗口），只用闭包值会与用户刚提交的新请求并发。
  const isLoadingRef = useRef(false);
  // 提交将发/在途标记：重新分析等「切会话→立即 append」路径中，React 的 isLoading
  // 尚未翻转时重连探测即可能命中在途任务——probe 以此标记为据放弃重连，
  // 待 isLoading 真正翻转为 true（或 append 失败）后放下
  const pendingSubmitRef = useRef(false);
  useEffect(() => {
    isLoadingRef.current = isLoading;
    if (isLoading) pendingSubmitRef.current = false;
  }, [isLoading]);
  // 本轮语义冻结：重连必须复用「发起该任务时的 mode」，不能用实时 turnBody() 重算
  // （流在途时用户切档会让重连请求体与在跑任务错配，进而把 mode 错配进 onTaskFinish）
  // R3 防重入：已裁决的审批 id（进程生命周期 = 组件生命周期；双击/两卡同 id 拦截）
  const toolApprovalDecidedIdsRef = useRef<Set<string>>(new Set());
  /** 交互卡已回复 id（防重入：双击/重渲染不产生第二个 run） */
  const interactionRepliedIdsRef = useRef<Set<string>>(new Set());
  const streamTurnRef = useRef<{
    sessionId: string | null;
    body: TurnBody;
  } | null>(null);
  // 会话 id 显式传入：欢迎态首条提交时，会话是在提交过程中才创建出来的，
  // 闭包里的 currentSessionId 尚为空串（不能用它冻结本轮语义）。
  const rememberTurn = useCallback((sessionId: string | null, body: TurnBody) => {
    streamTurnRef.current = { sessionId, body };
  }, []);
  // 探测所需的最新回调快照：reload/turnBody/authHeaders 的 identity 在流式期间
  // 随 messages 高频变化，若直接放进下方 effect 的 deps，每次重渲染都会重跑探测
  // → GET /api/analyze 刷屏。探测只需在「会话装载完成」时执行一次，回调经 ref 取最新。
  // probe 重连必须经 reloadCompat（合并 props.body 携带 apiKey/baseURL/model——
  // v2 的 regenerate 是裸 SDK 方法，绕过包装会发出无凭证请求，服务端按
  // NO_API_KEY 降级，伪装成「未配置 Key」的主错误）。
  const probeDepsRef = useRef({
    // 占位实现（effect 首帧即被 reloadCompat 覆盖）：仅用于锁定 ref 的类型宽度
    reload: ((options?: { body?: Record<string, unknown> }) => {
      void options;
      return Promise.resolve();
    }) as (options?: { body?: Record<string, unknown> }) => Promise<unknown>,
    turnBody,
    authHeaders,
    getMessages,
  });
  useEffect(() => {
    probeDepsRef.current = { reload: reloadCompat, turnBody, authHeaders, getMessages };
  });
  useEffect(() => {
    if (!sessionsLoaded || !currentSessionId) return;
    let cancelled = false;
    (async () => {
      try {
        const { reload: probeReload, turnBody, authHeaders, getMessages } = probeDepsRef.current;
        const res = await fetch(
          `/api/analyze?sessionId=${encodeURIComponent(currentSessionId)}`,
          { headers: { ...authHeaders() } }
        );
        if (!res.ok) return;
        const data = (await res.json()) as { running?: boolean; hasTask?: boolean };
        // 三重复查：cancelled（effect 已被更新取代）、isLoadingRef（用户刚提交）
        // 或已有提交将发/在途（pendingSubmitRef——重新分析切会话后立即 append，
        // React 尚未刷新 isLoading 的窗口期）——任一命中都放弃重连，
        // 防止第二个消费端接入同一在途流造成消息重复
        if (cancelled || isLoadingRef.current || pendingSubmitRef.current) return;
        // running：在途任务无缝续接；hasTask（终态 30s 保留窗）：脱钩期间后台
        // 跑完的任务重放收尾并落盘，否则尾巴内容随清理丢失
        if (!data.running && !data.hasTask) return;
        // 若任务非 running 且本地最新一条已是助手完整回复，无需二次拉取重连
        const currentMsgs = getMessages();
        const lastMsg = currentMsgs[currentMsgs.length - 1];
        const hasUser = currentMsgs.some((m) => m.role === "user");
        if (!data.running && hasUser && lastMsg?.role === "assistant" && messageText(lastMsg)) {
          clearBackground(currentSessionId);
          return;
        }
        streamingSessionIdRef.current = currentSessionId;
        markStreamStart(currentSessionId);
        const frozen =
          streamTurnRef.current && streamTurnRef.current.sessionId === currentSessionId
            ? streamTurnRef.current.body
            : turnBody();
        const reloadPromise = probeReload({ body: { ...frozen, reconnect: true } });
        if (reloadPromise && typeof (reloadPromise as Promise<unknown>).catch === "function") {
          (reloadPromise as Promise<unknown>).catch((err: unknown) => {
            if (process.env.NODE_ENV !== "test") {
              console.warn("[ChatDashboard] 重连流完成或结束:", err);
            }
          });
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionsLoaded, currentSessionId, clearBackground, markStreamStart]);
  // 提交/追加消息时记录发起会话，供 onFinish 定向保存
  const [attachmentsUploading, setAttachmentsUploading] = useState(false);
  const handleChatSubmit = useCallback(
    async (
      e?: React.FormEvent<HTMLFormElement>,
      attachments: Array<{ file: File; name: string }> = []
    ) => {
      // v1 由 SDK handleSubmit 内部 preventDefault；v2 移除 SDK handleSubmit 后
      // 必须自行阻止表单默认提交（否则发送按钮触发整页刷新，打断在途流）
      e?.preventDefault();
      // 空提交（无文本且无附件）直接返回，避免建出空会话并标成流式起点
      if (!input.trim() && attachments.length === 0) return;
      // 欢迎态（无会话）：首条消息提交时才落库建会话——用户的输入即建会话意图。
      // 建会话失败直接中止本轮（不静默发到无归属的流上）。
      const sessionId = currentSessionId || (await ensureSessionId());
      if (!sessionId) return;
      streamingSessionIdRef.current = sessionId;
      markStreamStart(sessionId);
      // 图片附件先上传换引用 URL：会话历史只存引用（session JSON 单文件 8MB 上限，
      // base64 内联必爆），服务端内联器在请求时按引用读沙箱换 dataUri
      let experimentalAttachments: ChatAttachmentRef[] | undefined;
      if (attachments.length > 0) {
        setAttachmentsUploading(true);
        try {
          const uploaded = await Promise.all(
            attachments.map((item) =>
              uploadChatAttachment(
                { appId, sessionId },
                item
              )
            )
          );
          const ok = uploaded.filter((item): item is ChatAttachmentRef => item !== null);
          if (ok.length > 0) experimentalAttachments = ok;
        } finally {
          setAttachmentsUploading(false);
        }
      }
      // 无附件时不携带 files 键：保持与历史调用形态一致（守护测试锁定）
      // 纯图片发送（无文字）：v2 sendMessage 天然支持 text 空 + files 消息，
      // 仅当至少一张图片上传成功时放行，避免附件全部失败时发出空消息
      const hasAttachments = !!experimentalAttachments?.length;
      if (!input.trim() && !hasAttachments) return;
      // 发送与冻结同源：重连时复用同一 body，避免在途切档导致语义漂移。
      // 会话 id 必须随本次请求显式下发：await 建会话后 React 尚未重渲染，
      // useChat 的 options.body 里 sessionId 仍是旧值（undefined）。
      const modeBody = turnBody();
      rememberTurn(sessionId, modeBody);
      // v2：引用 URL 附件转 FileUIPart（type:'file'，<img> 经 raw=true 读位图）
      const files: FileUIPart[] | undefined = experimentalAttachments?.map((att) => ({
        type: "file" as const,
        url: att.url,
        mediaType: att.contentType ?? "application/octet-stream",
        ...(att.name ? { filename: att.name } : {}),
      }));
      void sendMessage(
        { text: input, ...(files ? { files } : {}) },
        {
          headers: authHeaders(),
          // v1 的 useChat({ body }) 静态下发语义在此显式合并：props.body 携带
          // 数据源域组装（appId/sources/sessionId），档位与会话 id 以后发者为准
          body: { ...body, ...modeBody, sessionId },
        }
      );
      setInput("");
    },
    [
      sendMessage,
      setInput,
      authHeaders,
      body,
      currentSessionId,
      ensureSessionId,
      turnBody,
      markStreamStart,
      rememberTurn,
      appId,
      input,
    ]
  );
  // ===== 交互模式：唯一写点 =====
  // 任何通道（用户开关 / 渲染动作 / 提权审批）都只经此函数改档，避免多处 setPlanMode
  // 造成状态分叉——此前"卡内确认不切模式"正是通道各自为政的产物。
  // 幂等比较用 ref 而非 props：快速双击确认时两次调用发生在同一渲染帧内，
  // 闭包里的 planMode 尚未更新，会重复 PUT。
  const appliedModeRef = useRef<"plan" | "build">(planMode ? "plan" : "build");
  useEffect(() => {
    appliedModeRef.current = planMode ? "plan" : "build";
  }, [planMode]);
  const applyMode = useCallback(
    (next: "plan" | "build") => {
      if (appliedModeRef.current === next) return; // 幂等：同档位不重复落盘
      appliedModeRef.current = next;
      setPlanMode(next === "plan");
    },
    [setPlanMode]
  );
  // 确认类动作的唯一执行路径：档位切 Build + 本轮带 confirm（承接已确认方案）
  const confirmAndSend = useCallback(
    (action: RendererAction) => {
      applyMode("build");
      const turnBody: TurnBody = {
        mode: "build",
        confirm: true,
        ...(action.params ? { actionPayload: action.params } : {}),
      };
      rememberTurn(currentSessionId, turnBody);
      void sendMessage({ text: action.prompt }, {
        headers: authHeaders(),
        // props.body（数据源域）合并语义同 handleChatSubmit
        body: { ...body, ...turnBody, sessionId: currentSessionId ?? undefined },
      });
    },
    [applyMode, sendMessage, authHeaders, currentSessionId, rememberTurn, body]
  );
  const handleRendererAction = useCallback(
    (input: RendererAction | string) => {
      const action = normalizeRendererAction(input);
      const confirm = isConfirmAction(action);
      // 无可读文案的动作（如 open_url）不进入对话流，也不拉起流状态；
      // 但确认类动作即便无文案，其"确认"语义仍应落到档位上。
      if (!action.prompt.trim()) {
        if (confirm) applyMode("build");
        return;
      }
      streamingSessionIdRef.current = currentSessionId;
      markStreamStart(currentSessionId || null);
      // 确认类动作：切换会话档位并承接已确认方案（不再依赖调用方传 flag）
      if (confirm) {
        confirmAndSend(action);
        return;
      }
      // 普通交互动作：仅发送消息，不改变档位。结构化载荷只随"确认类动作"上行
      // （非确认动作的 DSL params 无服务端消费方，不上行可减小不可信载荷面）。
      const modeBody = turnBody();
      rememberTurn(currentSessionId, modeBody);
      void sendMessage({ text: action.prompt }, {
        headers: authHeaders(),
        body: { ...body, ...modeBody, sessionId: currentSessionId ?? undefined },
      });
    },
    [sendMessage, authHeaders, currentSessionId, turnBody, confirmAndSend, markStreamStart, rememberTurn, applyMode, body]
  );
  // A1 工具审批裁决上行（详设 security-track-a-plan.md §1.5）：结构化
  // toolApprovalDecision 随下一轮请求体走——服务端按 id 与 pendingToolApproval
  // 配对消费；合成罐头用户消息进时间线（裁决动作透明可追溯），不走旧自由文本提示词回路。
  const sendToolApprovalDecision = useCallback(
    (payload: ToolApprovalDecisionPayload) => {
      // R3 防重入：同一裁决只发一次（双击/两卡同 id 不会产生第二个 run——
      // 双 run 时序交错可对同一白名单双执行高危操作）
      if (toolApprovalDecidedIdsRef.current.has(payload.id)) return;
      toolApprovalDecidedIdsRef.current.add(payload.id);
      streamingSessionIdRef.current = currentSessionId;
      markStreamStart(currentSessionId || null);
      // C-c：裁决轮强制 Build（对齐 confirmAndSend 先例）——批准的调用要真实
      // 执行，Plan 档只读守卫会拦掉重发；拒绝轮切 Build 同样成立（调整方案）。
      applyMode("build");
      const text =
        payload.decision === "approved"
          ? t("chat.toolApproval.msgApproved", { tool: payload.toolName ?? payload.id })
          : t("chat.toolApproval.msgRejected", {
              tool: payload.toolName ?? payload.id,
              reason: payload.feedback || t("chat.toolApproval.rejectDefaultReason"),
            });
      const turnBody: TurnBody = { mode: "build", toolApprovalDecision: payload };
      // C-b：rememberTurn 冻结的是**重连复用体**——裁决不进冻结体（断线重连
      // 重放陈旧裁决只会产生 STALE 噪音；服务端 pending 配对本身幂等）
      rememberTurn(currentSessionId, { mode: "build" });
      void sendMessage({ text }, {
        headers: authHeaders(),
        body: {
          ...body,
          ...turnBody,
          sessionId: currentSessionId ?? undefined,
        },
      });
    },
    [sendMessage, authHeaders, currentSessionId, applyMode, markStreamStart, rememberTurn, body]
  );
  // 交互卡结构化回复上行（docs/interaction-spec-plan.md §3）：payload 随下一轮
  // 请求体走——服务端按 id 与 pendingInteraction 配对消费（TASK-170 定向消费）；
  // 合成罐头用户消息进时间线（回复动作透明可追溯）。与审批裁决的差异：**不改
  // 档位**——交互卡是信息收集不是提权确认，保持当前 plan/build 语义。
  const sendInteractionReply = useCallback(
    (payload: InteractionReplyPayload, opts?: { title?: string }) => {
      if (interactionRepliedIdsRef.current.has(payload.id)) return;
      interactionRepliedIdsRef.current.add(payload.id);
      streamingSessionIdRef.current = currentSessionId;
      markStreamStart(currentSessionId || null);
      const title = opts?.title ?? payload.id;
      const masked =
        payload.values && Object.keys(payload.values).length > 0
          ? t("chat.interaction.msgMasked")
          : "";
      const text =
        payload.action === "cancel"
          ? t("chat.interaction.msgCancelled", { title })
          : t("chat.interaction.msgSubmitted", { title, masked });
      const modeBody = turnBody();
      const replyBody: TurnBody = { ...modeBody, interactionReply: payload };
      // 回复不进 rememberTurn 冻结体（断线重连重放陈旧回复只会产生噪音；
      // 服务端 pending 配对本身幂等，同审批裁决 C-b 纪律）
      rememberTurn(currentSessionId, modeBody);
      void sendMessage({ text }, {
        headers: authHeaders(),
        body: {
          ...body,
          ...replyBody,
          sessionId: currentSessionId ?? undefined,
        },
      });
    },
    [sendMessage, authHeaders, currentSessionId, markStreamStart, rememberTurn, turnBody, body]
  );
  // 在途流的两种处置：
  // - 脱钩（切换/新建会话，默认）：仅中止客户端订阅并落盘进度——服务端 StreamHub
  //   任务继续后台生成，回切时由重连探测无缝续接（页面刷新恢复同构）；
  // - 终止（仅用户显式点击「停止」）：同时通知服务端 abortTask 杀掉后台任务
  const stopActiveStream = useCallback(
    (opts?: { silent?: boolean; killServer?: boolean }) => {
      if (!isLoading) return;
      const activeId = streamingSessionIdRef.current ?? currentSessionId;
      if (!opts?.killServer && activeId) {
        markDetached(activeId, appId);
      }
      markStreamEnd();
      stop();
      if (opts?.killServer && activeId) {
        void fetch("/api/analyze", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders() },
          body: JSON.stringify({ action: "stop", sessionId: activeId }),
        }).catch(() => {});
      }
      saveCurrentSessionMessages(getMessages(), activeId ?? undefined, {
        silent: true,
      });
      if (!opts?.silent) toast("已暂停生成", "info");
    },
    [isLoading, currentSessionId, appId, stop, getMessages, saveCurrentSessionMessages, authHeaders, markDetached, markStreamEnd]
  );
  // 暂停/中止当前会话生成（用户显式停止：保留已有内容并即刻持久化，服务端任务一并终止）
  const handleStop = useCallback(
    () => stopActiveStream({ killServer: true }),
    [stopActiveStream]
  );
  // 切换/新建会话前必先脱钩在途流并清空流式会话标记：
  // 否则节流落盘与 onFinish 仍指向旧会话 A，会把新会话 B 的消息写进 A。
  // 脱钩不杀服务端任务（StreamHub 后台续跑），回切时 probe 重连续接输出。
  // StreamData（含 context_usage 真实单步值）随 useChat 实例跨会话存续且 SDK 从不清空，
  // 切换时必须清除，否则用量条继续显示旧会话的 token 峰值直到新会话发起下一次流
  const handleSelectSessionSafe = useCallback(
    (sessionId: string) => {
      stopActiveStream({ silent: true });
      streamingSessionIdRef.current = null;
      markStreamEnd();
      clearPlatformData();
      void handleSelectSession(sessionId);
    },
    [stopActiveStream, handleSelectSession, clearPlatformData, markStreamEnd]
  );
  const handleCreateNewChatSafe = useCallback((opts?: { workspaceId?: string }) => {
    stopActiveStream({ silent: true });
    streamingSessionIdRef.current = null;
    markStreamEnd();
    clearPlatformData();
    void handleCreateNewChat(opts);
  }, [stopActiveStream, handleCreateNewChat, clearPlatformData, markStreamEnd]);
  // 删除会话：删除【当前】会话时 hook 内部会切换到下一条会话（绕开 *Safe 包装），
  // 须同步清除 StreamData，与切换/新建保持同一「不跨会话串显」不变量；
  // 删除非当前会话时若该会话正在后台输出则一并中止
  const handleDeleteSessionSafe = useCallback(
    (e: React.MouseEvent, sessionId: string) => {
      if (sessionId === currentSessionId) {
        if (isLoading) {
          stopActiveStream({ silent: true, killServer: true });
        }
        streamingSessionIdRef.current = null;
        markStreamEnd();
        clearPlatformData();
      } else if (isBackgroundRunning(sessionId)) {
        clearBackground(sessionId);
        void fetch("/api/analyze", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders() },
          body: JSON.stringify({ action: "stop", sessionId }),
        }).catch(() => {});
      }
      void handleDeleteSession(e, sessionId);
    },
    [
      handleDeleteSession,
      clearPlatformData,
      currentSessionId,
      isLoading,
      stopActiveStream,
      authHeaders,
      markStreamEnd,
      isBackgroundRunning,
      clearBackground,
    ]
  );
  // 分叉：从该消息复制前缀历史生成新会话（hook 内完成切换与落盘）
  const handleForkMessage = useCallback(
    (messageId: string) => {
      clearPlatformData();
      void forkSession(messageId);
    },
    [forkSession, clearPlatformData]
  );
  // 回滚重问：截断到该用户消息之前，消息内容回填输入框供修订后重发
  // （服务端同步清除 token 锚点，客户端 StreamData 中的旧峰值一并失效清除）
  const handleRewindMessage = useCallback(
    (messageId: string) => {
      const content = rewindSession(messageId);
      if (content) {
        clearPlatformData();
        setInput(content);
      }
    },
    [rewindSession, setInput, clearPlatformData]
  );

  // 视图模型派生（v5 UIMessage → 宿主自绘 UI 消费形状，转换契约见 uiMessage.ts）；
  // append/reload 以 v2 语义包装（调用方签名不变：append 发纯文本、reload 重发）
  const viewMessages = useMemo(
    () =>
      messages.map((m) => {
        // 未变换的历史消息对象引用稳定（AI SDK 只替换变化的消息），按对象缓存
        // 视图模型，避免每次 100ms 节流刷新都重建全部 ViewModel 打穿 MessageList 的 memo
        const cached = viewMessageCache.get(m);
        if (cached) return cached;
        const converted = toViewModelMessage(m);
        viewMessageCache.set(m, converted);
        return converted;
      }),
    [messages]
  );
  return {
    // useChat 状态（供消息区/输入区渲染；messages 为宿主视图模型）
    messages: viewMessages,
    input,
    setInput,
    handleInputChange,
    status,
    error,
    isLoading,
    reload: reloadCompat,
    append: appendCompat,
    // 会话/流动作
    handleChatSubmit,
    attachmentsUploading,
    handleRendererAction,
    sendToolApprovalDecision,
    sendInteractionReply,
    stopActiveStream,
    handleStop,
    handleSelectSessionSafe,
    handleCreateNewChatSafe,
    handleDeleteSessionSafe,
    handleForkMessage,
    handleRewindMessage,
    // 供看板重新分析等跨域路径
    streamingSessionIdRef,
    pendingSubmitRef,
    markStreamStart,
    // 流式跟踪
    streamingSessionIds,
    streamingAppIds,
    // 平台载荷清理（切换应用等跨会话场景复用）
    clearPlatformData,
    // 派生
    sourcesLocked,
    contextUsage,
    cumulativeStats,
  };
}
