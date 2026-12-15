"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** 服务端 GET /api/analyze?sessionIds 批量探针的单次上限（两端契约对齐） */
const MAX_POLLED_IDS = 50;

interface BackgroundRun {
  sessionId: string;
  /** 会话所属应用 ID（脱钩时记录，供应用切换器徽标按应用聚合） */
  appId?: string;
}

export interface StreamingSessionTracking {
  /** 当前客户端直连流式会话 ID（状态版，供 UI 读取；随流终结被清除） */
  activeStreamSessionId: string | null;
  /** 标记直连流开始（归属 sessionId；null 仅清除直连标记），并把它移出后台集合 */
  markStreamStart: (sessionId: string | null) => void;
  /** 清除直连流标记（流终结 / 错误 / 切换 / 新建） */
  markStreamEnd: () => void;
  /** 脱钩：会话停止客户端订阅但服务端续跑 → 记入后台集合（幂等） */
  markDetached: (sessionId: string, appId?: string) => void;
  /** 从后台集合移除（完成重连接管 / 服务端确认结束 / 会话删除） */
  clearBackground: (sessionId: string) => void;
  /** 会话是否在后台续跑（删除路径需区分「终止服务端任务」与「仅本地清理」） */
  isBackgroundRunning: (sessionId: string) => boolean;
  /** 正在输出中的会话集合（当前活跃流 + 后台续跑中的脱钩会话），供徽标渲染 */
  streamingSessionIds: ReadonlySet<string>;
  /** 正在输出中的会话所属应用集合，供应用切换器「有会话正在输出」徽标 */
  streamingAppIds: ReadonlySet<string>;
}

/**
 * 会话流式输出状态跟踪（宿主组合层专用）。
 *
 * 跟踪两类「输出中」会话，供侧栏 / 标题栏徽标渲染：
 * - **客户端直连流**：useChat 正在当前订阅上输出的会话（activeStreamSessionId）；
 * - **后台续跑**：脱钩（切换 / 新建 / 暂停）后服务端 StreamHub 仍在生成、
 *   客户端已不订阅的会话（backgroundRunningIds），由轮询
 *   `GET /api/analyze?sessionIds` 及时撤下已完成者的标识。
 *
 * 轮询契约与服务端对齐：服务端单次最多回 50 个 id，客户端同样只轮询前 50 个，
 * 未轮询到的 id **保守保留**「输出中」标识（不因不在应答中而误判为已结束）。
 */
export function useStreamingSessionTracking(options: {
  /** 当前活跃会话 ID（直连流的兜底归属） */
  currentSessionId: string | null;
  /** 当前活跃应用 ID（直连流归属应用，供应用切换器徽标） */
  currentAppId?: string | null;
  /** useChat isLoading：直连流是否在输出 */
  isLoading: boolean;
  /** 请求头工厂（来自 useLlmSettings，随 provider 配置变化） */
  authHeaders: () => Record<string, string>;
}): StreamingSessionTracking {
  const { currentSessionId, currentAppId, isLoading, authHeaders } = options;
  const [activeStreamSessionId, setActiveStreamSessionId] = useState<
    string | null
  >(null);
  const [backgroundRuns, setBackgroundRuns] = useState<BackgroundRun[]>([]);
  const backgroundRunningIds = useMemo(
    () => backgroundRuns.map((run) => run.sessionId),
    [backgroundRuns]
  );

  const markStreamStart = useCallback((sessionId: string | null) => {
    setActiveStreamSessionId(sessionId);
    if (sessionId) {
      setBackgroundRuns((prev) =>
        prev.filter((run) => run.sessionId !== sessionId)
      );
    }
  }, []);

  const markStreamEnd = useCallback(() => setActiveStreamSessionId(null), []);

  const markDetached = useCallback((sessionId: string, appId?: string) => {
    setBackgroundRuns((prev) => {
      const existing = prev.find((run) => run.sessionId === sessionId);
      if (existing) {
        if (appId && existing.appId !== appId) {
          return prev.map((run) =>
            run.sessionId === sessionId ? { ...run, appId } : run
          );
        }
        return prev;
      }
      return [...prev, { sessionId, ...(appId ? { appId } : {}) }];
    });
  }, []);

  const clearBackground = useCallback((sessionId: string) => {
    setBackgroundRuns((prev) => prev.filter((run) => run.sessionId !== sessionId));
  }, []);

  const isBackgroundRunning = useCallback(
    (sessionId: string) => backgroundRunningIds.includes(sessionId),
    [backgroundRunningIds]
  );

  // 后台运行中的会话状态轮询：有脱钩后仍在服务端续跑的会话时，定期刷新其
  // 运行态以便及时撤下「输出中」标识；空集合时不启动任何定时器
  useEffect(() => {
    if (backgroundRunningIds.length === 0) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const polled = backgroundRunningIds.slice(0, MAX_POLLED_IDS);
        const res = await fetch(
          `/api/analyze?sessionIds=${encodeURIComponent(polled.join(","))}`,
          { headers: { ...authHeaders() } }
        );
        if (!res.ok || cancelled) return;
        const payload = (await res.json()) as { runningIds?: unknown };
        if (!Array.isArray(payload.runningIds) || cancelled) return;
        const alive = new Set(
          payload.runningIds.filter((id): id is string => typeof id === "string")
        );
        const polledSet = new Set(polled);
        setBackgroundRuns((prev) => {
          // 按 id 集合对齐：本轮未轮询到的 id（超出 MAX_POLLED_IDS 的尾部）
          // 保守保留「输出中」标识；与轮询在途期间的并发增删完全解耦
          const next = prev.filter(
            (run) => !polledSet.has(run.sessionId) || alive.has(run.sessionId)
          );
          return next.length === prev.length ? prev : next;
        });
      } catch {
        // ignore
      }
    };
    const timer = setInterval(poll, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [backgroundRunningIds, authHeaders]);

  const streamingSessionIds = useMemo(() => {
    const ids = new Set(backgroundRunningIds);
    if (isLoading) {
      const activeId = activeStreamSessionId ?? currentSessionId;
      if (activeId) ids.add(activeId);
    }
    return ids;
  }, [backgroundRunningIds, isLoading, activeStreamSessionId, currentSessionId]);

  const streamingAppIds = useMemo(() => {
    const ids = new Set<string>();
    for (const run of backgroundRuns) {
      if (run.appId) ids.add(run.appId);
    }
    if (isLoading) {
      const activeId = activeStreamSessionId ?? currentSessionId;
      if (activeId) {
        const known = backgroundRuns.find((run) => run.sessionId === activeId)?.appId;
        if (known) ids.add(known);
        else if (currentAppId) ids.add(currentAppId);
      }
    }
    return ids;
  }, [
    backgroundRuns,
    isLoading,
    activeStreamSessionId,
    currentSessionId,
    currentAppId,
  ]);

  return {
    activeStreamSessionId,
    markStreamStart,
    markStreamEnd,
    markDetached,
    clearBackground,
    isBackgroundRunning,
    streamingSessionIds,
    streamingAppIds,
  };
}
