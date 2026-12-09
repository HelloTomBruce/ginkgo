"use client";

/**
 * 工作台动作编排 hook（自 VideoWorkspace.tsx 抽出）：
 * callAction 动作网关调用 + 工程清单/成片/关键帧状态 + 预览链接生命周期 +
 * 时间线/检查缓存 + 工程切换缓存清空。
 *
 * 关键语义（T0-2 修复）：切换工程**不在 switchProject 内手动拉数据**——
 * activeProject 变化 → callAction/loadData 身份变化 → 挂载 effect 自动按
 * 新工程重拉，避免旧闭包 project 的废请求波与覆盖竞态。
 * Tab 级编排（loadTab）留在主组件：它装配预览/变量/时间线三个子域。
 */
import { useCallback, useEffect, useState } from "react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";
import type {
  ActionRequest,
  ActionResponse,
  ProjectEntryData,
  RenderItem,
  SnapshotItem,
} from "./workspaceTypes";

/** 慢动作超时放宽：服务端 video_save_variables 最坏 4×120s 重拍、video_timeline 120s——
 *  60s 全局兜底会「UI 报超时而服务端实际成功」（数据已写、状态失同步）。 */
const ACTION_TIMEOUT_MS: Record<string, number> = {
  video_save_variables: 600_000,
  video_timeline: 180_000,
};

export function useWorkspaceActions(
  appId: string | undefined,
  sessionId: AppWorkspaceProps["sessionId"],
  request: ActionRequest
) {
  const sid = typeof sessionId === "string" ? sessionId : "default";
  const [projects, setProjects] = useState<ProjectEntryData[]>([]);
  // 工程选择器（TASK-055）：空串 = 自动（最近修改优先，现行为）；选中后随每次
  // action 经 payload.project 透传，服务端操作类动作与清单过滤全部跟随
  const [activeProject, setActiveProject] = useState<string>("");
  const [renders, setRenders] = useState<RenderItem[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [timeline, setTimeline] = useState<string>("");
  const [timelineLabels, setTimelineLabels] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** 故事板大图预览：当前查看的快照下标（null = 关闭） */
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  /** L4 活预览：HyperFrames 预览服务链接（独立窗口形态，见 PreviewPanel） */
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  /** 时间线/检查 Tab 的命令执行中状态（CLI 调用秒级～数秒，给即时反馈） */
  const [tabLoading, setTabLoading] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const callAction = useCallback(
    async (action: string, payload: Record<string, unknown> = {}): Promise<ActionResponse | null> => {
      const fetcher = request ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
      // 超时兜底：防任一动作挂起导致 loading 永转（清单类动作毫秒级，60s 极宽裕；
      // 慢动作按上表放宽）
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ACTION_TIMEOUT_MS[action] ?? 60_000);
      try {
        const res = await fetcher(`/api/apps/${encodeURIComponent(String(appId ?? "video"))}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            payload: { ...payload, project: activeProject || undefined },
            sessionId: sid,
          }),
          signal: ctrl.signal,
        });
        return (await res.json()) as ActionResponse;
      } catch (err) {
        setError(
          err instanceof Error && err.name === "AbortError"
            ? "请求超时（60s），请点刷新重试"
            : err instanceof Error
              ? err.message
              : String(err)
        );
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    [appId, request, sid, activeProject]
  );

  const loadData = useCallback(async () => {
    const [projectsRes, rendersRes, snapshotsRes] = await Promise.all([
      callAction("video_list_projects"),
      callAction("video_list_renders"),
      callAction("video_list_snapshots"),
    ]);
    if (projectsRes?.ok) setProjects(projectsRes.projects ?? []);
    if (rendersRes?.ok) setRenders(rendersRes.renders ?? []);
    if (snapshotsRes?.ok) setSnapshots(snapshotsRes.snapshots ?? []);
  }, [callAction]);

  // 首次挂载拉取（app-design useDesignWorkspace 同款 async IIFE + 取消守卫）；
  // 结束必须落 loading=false，否则刷新按钮永久禁用旋转。
  // activeProject 变化 → loadData 身份变化 → 本 effect 自动按新工程重拉（单波请求）。
  useEffect(() => {
    let isCancelled = false;
    void (async () => {
      try {
        if (!isCancelled) await loadData();
      } finally {
        if (!isCancelled) setLoading(false);
      }
    })();
    return () => {
      isCancelled = true;
    };
  }, [loadData]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    setTimeline(""); // 清缓存：下次切到对应 Tab 重新拉取最新数据
    setTimelineLabels({});
    setCheck("");
    await loadData();
    setLoading(false);
  }, [loadData]);

  /** 切换目标工程：旧预览链接作废（服务端切工程守卫会停旧拉新）、缓存全清。
   *  不在此处手动 loadData：activeProject 变化 → callAction/loadData 身份变化 →
   *  挂载 effect 自动按新工程重拉。此前手动调用会以旧闭包的 project 发出
   *  一波废请求（stale first burst），且与 effect 波并发时旧数据可能后到覆盖新数据。 */
  const switchProject = useCallback(
    (next: string) => {
      if (next === activeProject) return;
      setActiveProject(next);
      setPreviewUrl(null);
      setPreviewIdx(null);
      setTimeline("");
      setTimelineLabels({});
      setCheck("");
      setSnapshots([]);
      setRenders([]);
    },
    [activeProject]
  );

  const loadPreview = useCallback(async () => {
    setPreviewLoading(true);
    setError(null);
    const r = await callAction("video_preview_link");
    setPreviewUrl(r?.url ?? null);
    if (!r?.url) setError(r?.error ?? "预览服务启动超时，请稍后重试");
    setPreviewLoading(false);
  }, [callAction]);

  const stopPreview = useCallback(async () => {
    setPreviewLoading(true);
    await callAction("video_preview_stop");
    setPreviewUrl(null);
    setPreviewLoading(false);
  }, [callAction]);

  const copyPreviewLink = useCallback(() => {
    if (!previewUrl) return;
    void navigator.clipboard.writeText(previewUrl).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
  }, [previewUrl]);

  /** 变量保存后的故事板刷新（服务端已自动 re-snapshot，客户端仅重拉清单） */
  const reloadSnapshots = useCallback(async () => {
    setSnapshots([]);
    const snapRes = await callAction("video_list_snapshots");
    if (snapRes?.ok) setSnapshots(snapRes.snapshots ?? []);
  }, [callAction]);

  return {
    sid,
    projects,
    activeProject,
    switchProject,
    renders,
    snapshots,
    setSnapshots,
    timeline,
    setTimeline,
    timelineLabels,
    setTimelineLabels,
    check,
    setCheck,
    loading,
    error,
    setError,
    previewUrl,
    setPreviewUrl,
    previewLoading,
    previewIdx,
    setPreviewIdx,
    tabLoading,
    setTabLoading,
    copiedLink,
    callAction,
    refresh,
    loadPreview,
    stopPreview,
    copyPreviewLink,
    reloadSnapshots,
  };
}

export type WorkspaceActions = ReturnType<typeof useWorkspaceActions>;
