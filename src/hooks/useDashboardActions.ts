"use client";

import { useCallback, useMemo, useState } from "react";
import { useDashboards, type FavoriteDashboardInput } from "./useDashboards";
import { toast } from "@/lib/toast";
import type { SessionSummary } from "@/lib/sessionStore";
import type { DashboardRecord } from "@ginkgolab/components/dashboard";
import {
  downloadDashboardSnapshot,
  parseDashboardSnapshot,
} from "@ginkgolab/components/dashboard";
import type { AppCanvasData, RendererAction } from "@ginkgolab/app-sdk";

type ViewMode = "chat-only" | "split" | "canvas-only";

/**
 * 看板收藏库交互域（宿主组合层）：列表 / 收藏 / 预览 / 画布钉选刷新 /
 * 模板 / 重新分析 / 重命名 / 删除 / 导入导出，整体封装。
 *
 * 原先散落在 ChatDashboard 的 12 个动作回调共享 useDashboards 状态与
 * 预览快照 state，是天然的内聚单元；画布（canvasData/viewMode）仍归
 * 宿主工作台状态，本 hook 经显式参数写入。
 */
export function useDashboardActions(options: {
  appId: string;
  /** 看板能力门控：当前应用声明了看板能力才挂载收藏库状态与请求 */
  enabled?: boolean;
  /** 当前活跃会话（收藏归档 origin / 重新分析的目标判定） */
  currentSessionId: string | null;
  activeSession: { enabledSources?: string[] } | null | undefined;
  sessions: SessionSummary[];
  /** 数据源列表（模板新建换源选择） */
  allDatasources: Array<{ id: string; name: string; enabled?: boolean }>;
  handleSelectSession: (sessionId: string) => Promise<void> | void;
  stopActiveStream: (opts?: { silent?: boolean; killServer?: boolean }) => void;
  append: (
    message: { role: "user"; content: string },
    opts?: { body?: Record<string, unknown> }
  ) => unknown;
  streamingSessionIdRef: React.MutableRefObject<string | null>;
  pendingSubmitRef: React.MutableRefObject<boolean>;
  markStreamStart: (sessionId: string | null) => void;
  setInput: (value: string) => void;
  /** 画布钉选状态（归宿主工作台，本 hook 经参数写入） */
  canvasData: AppCanvasData | null;
  setCanvasData: (data: AppCanvasData | null) => void;
  setViewMode: (mode: ViewMode) => void;
}) {
  const {
    appId,
    enabled,
    currentSessionId,
    activeSession,
    sessions,
    allDatasources,
    handleSelectSession,
    stopActiveStream,
    append,
    streamingSessionIdRef,
    pendingSubmitRef,
    markStreamStart,
    setInput,
    canvasData,
    setCanvasData,
    setViewMode,
  } = options;
  // 看板收藏库：列表/收藏/重命名/删除（列表同时驱动侧栏看板库）
  const {
    summaries: dashboardSummaries,
    get: getDashboard,
    favorite: favoriteDashboard,
    rename: renameDashboard,
    remove: removeDashboard,
    refreshOne: refreshDashboardData,
    toggleTemplate: toggleDashboardTemplate,
    createFromTemplate: createDashboardFromTemplate,
  } = useDashboards(appId);
  // 只读预览：点击查看时拉取完整记录（含 dsl）
  const [previewDashboard, setPreviewDashboard] = useState<DashboardRecord | null>(
    null
  );
  // 星标判定集合：收藏记录的 origin.messageId
  const favoritedMessageIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of dashboardSummaries) {
      if (s.origin?.messageId) ids.add(s.origin.messageId);
    }
    return ids;
  }, [dashboardSummaries]);
  // MessageList 只组装消息侧字段，sessionId（收藏归档）由本层补齐
  const handleFavoriteDashboard = useCallback(
    (input: FavoriteDashboardInput) =>
      favoriteDashboard({
        ...input,
        appId,
        origin: { ...input.origin, sessionId: currentSessionId ?? undefined },
      }),
    [favoriteDashboard, currentSessionId, appId]
  );
  const handlePinDashboard = useCallback(
    (messageId: string, dsl: string, title?: string) => {
      const isCurrentlyPinned = canvasData?.id === messageId;
      if (isCurrentlyPinned) {
        setCanvasData(null);
        setViewMode("chat-only");
        toast("已取消画布钉选", "info");
      } else {
        setCanvasData({ id: messageId, title: title || "钉选看板", dsl });
        setViewMode("split");
        toast("已钉选至右侧协同画布", "success");
      }
    },
    [canvasData?.id, setCanvasData, setViewMode]
  );
  const handlePreviewDashboard = useCallback(
    async (id: string) => {
      const record = await getDashboard(id);
      if (record) {
        setPreviewDashboard(record);
      } else {
        toast("看板不存在或已删除", "error");
      }
    },
    [getDashboard]
  );
  const handleCanvasRefresh = useCallback(
    async (id?: string) => {
      // 未显式指定时回退当前画布看板 ID（错误边界重置等场景只知"刷新当前"）
      const targetId = id || canvasData?.id;
      if (!targetId) {
        toast("当前画布暂无看板数据，无需刷新", "info");
        return;
      }
      const res = await refreshDashboardData(targetId);
      if (res.ok) {
        const rec = await getDashboard(targetId);
        if (rec) {
          setCanvasData({
            id: rec.id,
            title: rec.title,
            dsl: rec.dsl,
            isLive: (rec.queries?.length ?? 0) > 0,
          });
        }
        toast("画布数据已刷新", "success");
      } else {
        toast(res.error || "当前看板暂不支持自动重放刷新", "info");
      }
    },
    [refreshDashboardData, getDashboard, canvasData?.id, setCanvasData]
  );
  const handleCanvasPrint = useCallback(() => {
    window.print();
  }, []);
  // 看板模板（M3-4）：存为模板/取消模板；用模板新建（换源选择，多源时序号输入）
  const handleToggleDashboardTemplate = useCallback(
    async (id: string) => {
      const result = await toggleDashboardTemplate(id);
      if (!result.ok) {
        toast(result.error ?? "操作失败", "error");
        return;
      }
      toast("模板状态已更新", "success");
    },
    [toggleDashboardTemplate]
  );
  const handleCreateDashboardFromTemplate = useCallback(
    async (templateId: string) => {
      const enabled = allDatasources.filter((src) => src.enabled !== false);
      if (enabled.length === 0) {
        toast("没有可用的数据源，请先在设置中启用", "error");
        return;
      }
      const picked =
        enabled.length === 1
          ? enabled[0].id
          : window.prompt(
              `选择目标数据源（输入序号）：\n${enabled
                .map((s, i) => `${i + 1}. ${s.name} (${s.id})`)
                .join("\n")}`
            );
      if (!picked) return;
      const idx = Number(picked);
      const targetSourceId =
        enabled.length === 1 ? enabled[0].id : enabled[idx - 1]?.id;
      if (!targetSourceId) {
        toast("无效的数据源序号", "error");
        return;
      }
      const result = await createDashboardFromTemplate(templateId, targetSourceId);
      if (!result.ok) {
        toast(result.error ?? "用模板新建失败", "error");
        return;
      }
      toast("已从模板创建新看板", "success");
      if (result.newId) {
        void handlePreviewDashboard(result.newId);
      }
    },
    [allDatasources, createDashboardFromTemplate, handlePreviewDashboard]
  );
  // 重新分析：优先回到看板原会话（上下文与数据源选择延续）；原会话已删除则
  // 明确报错终止——新建会话顶替会丢失原分析上下文，跑出的是另一份分析。
  // 直接塞进无关的当前活跃会话更不可取：其锁定的数据源可能不含看板原数据源
  // （服务端对未知源静默不装载工具），模型拿不到取数工具而失败
  const handleReanalyzeDashboard = useCallback(
    async (prompt?: string, originSessionId?: string) => {
      if (!prompt) {
        toast("该收藏未记录原始提问，请在输入框输入问题后发送", "info");
        return;
      }
      const origin = originSessionId
        ? sessions.find((s) => s.id === originSessionId)
        : undefined;
      if (originSessionId && !origin) {
        // 原会话已删除：无法恢复原上下文与数据源选择，终止并提示
        toast("原会话已删除，无法重新分析", "error");
        return;
      }
      let targetId: string | null = currentSessionId;
      let targetSources: string[] | undefined = activeSession?.enabledSources;
      // 提交意图确定：竖起「提交将发」标记，拦截切换渲染触发的重连探测
      pendingSubmitRef.current = true;
      if (origin && origin.id !== currentSessionId) {
        // 原会话仍在但不活跃：安全停流后切换。handleSelectSession 内部
        // setMessages 会同步更新 useChat 的 messagesRef，await 返回后立即
        // append 无竞态（消息不会拼到旧会话历史上）
        stopActiveStream({ silent: true });
        streamingSessionIdRef.current = null;
        await handleSelectSession(origin.id);
        targetId = origin.id;
        targetSources = origin.enabledSources;
      }
      // 其余情形（原会话即当前会话 / 导入快照无来源记录）：在当前会话重新分析
      if (!targetId) {
        pendingSubmitRef.current = false;
        toast("没有可用的会话，请稍后重试", "error");
        return;
      }
      // 显式按请求传 body：useChat 的 extraMetadataRef 要等重渲染才刷新，
      // 切会话后立即 append 必须覆盖 sources/sessionId，否则请求仍带旧会话的数据源
      streamingSessionIdRef.current = targetId;
      markStreamStart(targetId);
      void Promise.resolve(
        append(
          { role: "user", content: prompt },
          { body: { sources: targetSources, sessionId: targetId } }
        )
      ).catch(() => {
        // 提交失败：isLoading 不会翻转，在此放下标记恢复后续重连能力
        pendingSubmitRef.current = false;
      });
      setPreviewDashboard(null);
    },
    [
      sessions,
      currentSessionId,
      activeSession?.enabledSources,
      pendingSubmitRef,
      stopActiveStream,
      streamingSessionIdRef,
      handleSelectSession,
      markStreamStart,
      append,
    ]
  );
  const handleRenameDashboard = useCallback(
    async (id: string, title: string) => {
      const ok = await renameDashboard(id, title);
      toast(ok ? "已重命名" : "重命名失败", ok ? "success" : "error");
      // 预览弹窗标题读的是打开时拉取的完整记录快照，rename 只刷新列表摘要，
      // 须同步回写预览记录，否则弹窗标题滞留在旧值（id 守卫：勿覆盖切换后的其他看板）
      if (ok) {
        setPreviewDashboard((prev) =>
          prev?.id === id ? { ...prev, title } : prev
        );
      }
    },
    [renameDashboard]
  );
  // 活看板数据刷新：重放 queries（零 LLM）→ 重新拉取完整记录（含新 dsl）回写预览。
  // 函数式回写 + id 匹配守卫：刷新期间用户关闭预览或切换到其他看板时，
  // 迟到的刷新结果不得重新打开/覆盖预览
  const handleRefreshDashboard = useCallback(
    async (id: string) => {
      const res = await refreshDashboardData(id);
      if (!res.ok) return res;
      const record = await getDashboard(id);
      if (!record) {
        return { ok: false as const, error: "刷新成功但获取最新看板失败" };
      }
      setPreviewDashboard((prev) => (prev?.id === id ? record : prev));
      return { ok: true as const, record, stale: res.stale };
    },
    [refreshDashboardData, getDashboard]
  );
  const handleDeleteDashboard = useCallback(
    async (id: string) => {
      const ok = await removeDashboard(id);
      toast(ok ? "已删除收藏" : "删除失败", ok ? "success" : "error");
      if (ok) setPreviewDashboard(null);
    },
    [removeDashboard]
  );
  // 导出快照：拉完整记录（含 dsl）→ 下载 <title>.ginkgo.json
  const handleExportDashboard = useCallback(
    async (id: string) => {
      const record = await getDashboard(id);
      if (!record) {
        toast("看板不存在或已删除", "error");
        return;
      }
      try {
        await downloadDashboardSnapshot(record);
        toast("已导出快照", "success");
      } catch {
        toast("导出失败", "error");
      }
    },
    [getDashboard]
  );
  // 导入快照：客户端解析校验（JSON 可解析 + dsl 非空）→ 落库（origin 置空，视为手动导入）
  const handleImportDashboard = useCallback(
    async (file: File) => {
      const text = await file.text().catch(() => null);
      if (text === null) {
        toast("读取文件失败", "error");
        return;
      }
      const verdict = parseDashboardSnapshot(text);
      if (!verdict.ok) {
        toast(verdict.error, "error");
        return;
      }
      const res = await favoriteDashboard(verdict.value);
      if (res.ok) {
        toast("已导入看板库", "success");
      } else {
        toast(res.error || "导入失败", "error");
      }
    },
    [favoriteDashboard]
  );
  // 预览看板的交互动作：注入输入框（不自动发送、不迁移模式），并关闭预览让用户看到输入区
  const handlePreviewAction = useCallback(
    (action: RendererAction) => {
      setInput(action.prompt);
      setPreviewDashboard(null);
    },
    [setInput]
  );

  return {
    dashboardSummaries,
    favoritedMessageIds,
    previewDashboard,
    setPreviewDashboard,
    handleFavoriteDashboard,
    handlePinDashboard,
    handlePreviewDashboard,
    handleCanvasRefresh,
    handleCanvasPrint,
    handleToggleDashboardTemplate,
    handleCreateDashboardFromTemplate,
    handleReanalyzeDashboard,
    handleRenameDashboard,
    handleRefreshDashboard,
    handleDeleteDashboard,
    handleExportDashboard,
    handleImportDashboard,
    handlePreviewAction,
  };
}
