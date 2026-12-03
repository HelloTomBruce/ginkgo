"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** 服务端 GET /api/analyze?sessionIds 批量探针的单次上限（两端契约对齐） */
const MAX_POLLED_IDS = 50;

export interface StreamingSessionTracking {
  /** 当前客户端直连流式会话 ID（状态版，供 UI 读取；随流终结被清除） */
  activeStreamSessionId: string | null;
  /** 标记直连流开始（归属 sessionId；null 仅清除直连标记），并把它移出后台集合 */
  markStreamStart: (sessionId: string | null) => void;
  /** 清除直连流标记（流终结 / 错误 / 切换 / 新建） */
  markStreamEnd: () => void;
  /** 脱钩：会话停止客户端订阅但服务端续跑 → 记入后台集合（幂等） */
  markDetached: (sessionId: string) => void;
  /** 从后台集合移除（完成重连接管 / 服务端确认结束 / 会话删除） */
  clearBackground: (sessionId: string) => void;
  /** 会话是否在后台续跑（删除路径需区分「终止服务端任务」与「仅本地清理」） */
  isBackgroundRunning: (sessionId: string) => boolean;
  /** 正在输出中的会话集合（当前活跃流 + 后台续跑中的脱钩会话），供徽标渲染 */
  streamingSessionIds: ReadonlySet<string>;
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
  /** useChat isLoading：直连流是否在输出 */
  isLoading: boolean;
  /** 请求头工厂（来自 useLlmSettings，随 provider 配置变化） */
  authHeaders: () => Record<string, string>;
}): StreamingSessionTracking {
  const { currentSessionId, isLoading, authHeaders } = options;
  const [activeStreamSessionId, setActiveStreamSessionId] = useState<
    string | null
  >(null);
  const [backgroundRunningIds, setBackgroundRunningIds] = useState<string[]>(
    []
  );

  const markStreamStart = useCallback((sessionId: string | null) => {
    setActiveStreamSessionId(sessionId);
    if (sessionId) {
      setBackgroundRunningIds((prev) =>
        prev.filter((id) => id !== sessionId)
      );
    }
  }, []);

  const markStreamEnd = useCallback(() => setActiveStreamSessionId(null), []);

  const markDetached = useCallback((sessionId: string) => {
    setBackgroundRunningIds((prev) =>
      prev.includes(sessionId) ? prev : [...prev, sessionId]
    );
  }, []);

  const clearBackground = useCallback((sessionId: string) => {
    setBackgroundRunningIds((prev) => prev.filter((id) => id !== sessionId));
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
        setBackgroundRunningIds((prev) => {
          // 按 id 集合对齐：本轮未轮询到的 id（超出 MAX_POLLED_IDS 的尾部）
          // 保守保留「输出中」标识；与轮询在途期间的并发增删完全解耦
          const next = prev.filter(
            (id) => !polledSet.has(id) || alive.has(id)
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

  return {
    activeStreamSessionId,
    markStreamStart,
    markStreamEnd,
    markDetached,
    clearBackground,
    isBackgroundRunning,
    streamingSessionIds,
  };
}
