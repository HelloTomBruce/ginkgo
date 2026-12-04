"use client";

import { useEffect, useState } from "react";
import type { AppWorkspaceContextInfo } from "@ginkgolab/app-sdk";
import { authHeaders } from "@/lib/auth";

export interface UseWorkspaceContextOptions {
  appId: string;
  sessionId?: string;
  /** 会话绑定的工作区 ID（变化时重新解析绑定目录与名称） */
  workspaceId?: string;
  /** 仅当工作台打开时按需请求，避免纯对话模式产生多余请求 */
  enabled: boolean;
}

/**
 * 解析当前会话工作区元信息（AppWorkspaceContextInfo），供 WorkspaceSlot 注入插槽组件。
 */
export function useWorkspaceContext({
  appId,
  sessionId,
  workspaceId,
  enabled,
}: UseWorkspaceContextOptions): AppWorkspaceContextInfo | undefined {
  const [resolved, setResolved] = useState<{
    key: string;
    workspace: AppWorkspaceContextInfo;
  } | null>(null);

  const requestKey =
    enabled && sessionId ? `${appId}::${sessionId}::${workspaceId ?? ""}` : "";

  useEffect(() => {
    if (!enabled || !sessionId || !requestKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/workspace?appId=${encodeURIComponent(appId)}&sessionId=${encodeURIComponent(sessionId)}&action=context`,
          { headers: { ...authHeaders() } }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { workspace?: AppWorkspaceContextInfo };
        if (!cancelled && data?.workspace?.sandboxDir) {
          setResolved({ key: requestKey, workspace: data.workspace });
        }
      } catch {
        // 上下文获取失败时静默降级为 undefined，不阻断工作台渲染
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appId, sessionId, enabled, requestKey]);

  if (!requestKey || resolved?.key !== requestKey) return undefined;
  return resolved.workspace;
}
