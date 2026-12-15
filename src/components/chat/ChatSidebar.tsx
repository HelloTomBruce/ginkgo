"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Hint } from "@ginkgolab/components/ui/hint";
import {
  Plus,
  History,
  Compass,
  Search,
  Trash2,
  Sparkles,
  LayoutGrid,
  Eye,
  RefreshCw,
  Edit3,
  Check,
  Star,
  Download,
  Upload,
  BookOpen,
  MoreHorizontal,
  Bookmark,
  Copy,
  Folder,
  FolderPlus,
  Box,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  Pin,
  Palette,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ginkgolab/components/ui/dialog";
import { Button } from "@ginkgolab/components/ui/button";
import type { AppSidebarQuickActionIcon } from "@ginkgolab/app-sdk";
import type { SessionSummary } from "@/lib/sessionStore";
import type { AppDefinition } from "@/types/app";
import type { WorkspaceRecord } from "@/lib/workspaceStore";
import { comparePinnedRecords, sortPinnedFirst } from "@/lib/pinnedOrder";
import { authHeaders } from "@/lib/auth";
import { toast } from "@/lib/toast";
// 仅取类型（编译期擦除）
import type { DashboardSummary } from "@ginkgolab/components/dashboard";
import { SessionListItem, formatSessionTime } from "./SessionListItem";
import { AppSwitcher } from "./AppSwitcher";
import { WorkspaceCreateDialog } from "./WorkspaceCreateDialog";
import { GinkgoLogo } from "@/components/GinkgoLogo";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import { getLocale, t, useLocale } from "@/i18n";

const QUICK_ACTION_ICONS: Record<
  AppSidebarQuickActionIcon,
  React.ComponentType<{ className?: string }>
> = {
  BookOpen,
  LayoutGrid,
  Sparkles,
  Palette,
  Compass,
};

function resolveQuickActionIcon(
  icon?: string
): React.ComponentType<{ className?: string }> {
  if (icon && Object.hasOwn(QUICK_ACTION_ICONS, icon)) {
    return QUICK_ACTION_ICONS[icon as AppSidebarQuickActionIcon];
  }
  return Compass;
}

/** 侧栏推荐项视图模型：由宿主按应用声明（resolvePresetQueries / presetQueries）组装 */
interface PresetQuery {
  id: string;
  title: string;
  query: string;
}

/** 工作区未加载/为空时的兜底默认工作区（id 与服务端 DEFAULT_WORKSPACE_ID 对齐） */
function fallbackDefaultWorkspace(appId: string): WorkspaceRecord {
  return {
    id: "ws_default",
    name: t("sidebar.defaultWorkspace"),
    appId,
    createdAt: 0,
    updatedAt: 0,
  };
}

interface ChatSidebarProps {
  /** 当前应用 ID（缺省取平台默认应用） */
  activeAppId?: string;
  /**
   * 当前应用定义（必填，宿主组合根解析：服务端目录投影优先、registry 兜底）。
   * 侧栏禁止自行经 appRegistry 解析——非内置应用不在打包期 registry，
   * 本地解析必然错误回落默认应用（曾致演示工坊渲染出 analytics 的
   * 方法论/组件入口与看板 Tab）。
   */
  currentApp: AppDefinition;
  /** 切换应用回调 */
  onSwitchApp?: (appId: string) => void;
  sessions: SessionSummary[];
  currentSessionId: string;
  editingSessionId: string | null;
  editingTitleText: string;
  /** 看板收藏库（服务端存储，跨浏览器可用） */
  dashboards: DashboardSummary[];
  onPreviewDashboard: (id: string) => void;
  /** 重新分析：prompt 交回看板原会话（原会话已删除时上层报错终止；无来源记录回退当前会话） */
  onReanalyzeDashboard: (prompt?: string, originSessionId?: string) => void;
  onRenameDashboard: (id: string, title: string) => void;
  onDeleteDashboard: (id: string) => void;
  /** 导出快照：父层拉取完整记录后下载 .ginkgo.json */
  onExportDashboard: (id: string) => void;
  /** 存为模板 / 取消模板（父层调 save-as-template 或 update kind=favorite） */
  onToggleDashboardTemplate: (id: string) => void;
  /** 用模板新建（父层弹换源选择后调 from-template） */
  onCreateDashboardFromTemplate: (id: string) => void;
  /** 导入快照：父层负责解析校验与落库（origin 置空） */
  onImportDashboard: (file: File) => void;
  onCreateNewChat: (opts?: { workspaceId?: string }) => void;
  onSelectSession: (sessionId: string) => void;
  onStartRename: (e: React.MouseEvent, session: SessionSummary) => void;
  onSaveRename: (sessionId: string) => void;
  onDeleteSession: (e: React.MouseEvent, sessionId: string) => void;
  onTogglePinSession?: (e: React.MouseEvent, sessionId: string) => void;
  /** 正在输出（流式生成）中的会话 ID 集合 */
  streamingSessionIds?: ReadonlySet<string>;
  /** 有会话正在输出的应用 ID 集合（应用切换器徽标） */
  streamingAppIds?: ReadonlySet<string>;
  onEditTitleChange: (text: string) => void;
  onCancelEdit: () => void;
  onPresetSelect: (preset: string) => void;
  /** 推荐列表：宿主按应用声明组装（resolvePresetQueries 插槽或静态 presetQueries） */
  presetQueries: PresetQuery[];
  /** 打开应用自治弹层（sidebarQuickActions 声明 Component 的动作，宿主按 key 管理 open） */
  onOpenAction: (key: string) => void;
  /** 侧栏是否收起（缺省 false） */
  isCollapsed?: boolean;
  /** 展开/收起切换回调 */
  onToggleCollapse?: () => void;
  /** 打开应用中心回调 */
  onOpenAppStore?: () => void;
  /** 可用应用列表（由宿主注入已启用集合；缺省用 registry 全量） */
  apps?: AppDefinition[];
}

/**
 * 新建工作区「快取消」判定：人类不可能在 2s 内完成一次目录选择，
 * 更短时间返回取消 = 原生框没获得焦点就被系统直接取消（回退手输的信号）。
 */
const NEW_WORKSPACE_FAST_CANCEL_MS = 2000;

// 模块级计时助手：组件作用域内直接调 Date.now 会触发 react-hooks/purity
function nowMs(): number {
  return Date.now();
}

function isFastCancel(startedAt: number): boolean {
  return nowMs() - startedAt < NEW_WORKSPACE_FAST_CANCEL_MS;
}

export function ChatSidebar({
  activeAppId = DEFAULT_APP_ID,
  currentApp,
  onSwitchApp,
  onOpenAppStore,
  apps,
  sessions,
  currentSessionId,
  editingSessionId,
  editingTitleText,
  dashboards,
  onPreviewDashboard,
  onReanalyzeDashboard,
  onRenameDashboard,
  onDeleteDashboard,
  onExportDashboard,
  onImportDashboard,
  onToggleDashboardTemplate,
  onCreateDashboardFromTemplate,
  onCreateNewChat,
  onSelectSession,
  onStartRename,
  onSaveRename,
  onDeleteSession,
  onTogglePinSession,
  streamingSessionIds,
  streamingAppIds,
  onEditTitleChange,
  onCancelEdit,
  onPresetSelect,
  presetQueries,
  onOpenAction,
  isCollapsed = false,
  onToggleCollapse,
}: ChatSidebarProps) {
  const { t } = useLocale();
  // 当前应用由宿主组合根解析后传入（见 currentApp 注释）——本组件零应用解析语义
  const appTabs = useMemo(
    () => currentApp.client.sidebarTabs ?? [],
    [currentApp.client.sidebarTabs]
  );

  const [rawSidebarTab, setSidebarTab] = useState<string>("history");
  // 派生有效 tab：若当前选中 tab 不在有效列表中，自动平滑 fallback 到 "history"
  const effectiveTab =
    rawSidebarTab === "history" || appTabs.some((t) => t.key === rawSidebarTab)
      ? rawSidebarTab
      : "history";

  const activeTabSpec = appTabs.find((t) => t.key === effectiveTab);

  // 推荐列表由宿主按应用声明组装后传入（resolvePresetQueries 插槽或静态
  // presetQueries），本组件零应用语义、纯渲染

  const [sessionSearch, setSessionSearch] = useState("");
  // 待二次确认删除的目标（会话/工作区统一走同一个确认弹窗，评审 F9）
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: "session"; session: SessionSummary }
    | { kind: "workspace"; workspace: WorkspaceRecord }
    | null
  >(null);
  // 快照导入：隐藏 file input（选择后清空 value，允许重复导入同一文件）
  const importFileRef = useRef<HTMLInputElement>(null);

  // 工作区状态与折叠管理
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({});
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Record<string, boolean>>({});
  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  // 选择器优先流程：pending = 正在等系统选择框；notice = 回退对话框的原因提示
  const [pickerPending, setPickerPending] = useState(false);
  const [createDialogNotice, setCreateDialogNotice] = useState<string | null>(null);

  const fetchWorkspaces = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/workspaces?appId=${encodeURIComponent(activeAppId)}`, {
        headers: { ...authHeaders() },
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.workspaces)) {
          setWorkspaces(sortPinnedFirst(data.workspaces));
        }
      }
    } catch (err) {
      if (process.env.NODE_ENV !== "test") {
        console.error("[ChatSidebar] 获取工作区列表失败:", err);
      }
    }
  }, [activeAppId]);

  useEffect(() => {
    let isCancelled = false;
    void (async () => {
      if (!isCancelled) {
        await fetchWorkspaces();
      }
    })();
    return () => {
      isCancelled = true;
    };
  }, [fetchWorkspaces]);

  // 置顶 / 取消置顶工作区
  const handleTogglePinWorkspace = async (e: React.MouseEvent, ws: WorkspaceRecord) => {
    e.stopPropagation();
    const nextPinned = !ws.pinnedAt;
    const prevWorkspaces = workspaces;
    setWorkspaces((prev) => {
      const base =
        prev.length > 0 ? prev : [fallbackDefaultWorkspace(activeAppId)];
      const updated = base.map((item) => {
        if (item.id !== ws.id) return item;
        const copy = { ...item };
        if (nextPinned) copy.pinnedAt = Date.now();
        else delete copy.pinnedAt;
        return copy;
      });
      return sortPinnedFirst(updated);
    });
    try {
      const res = await fetch("/api/workspaces", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ id: ws.id, pinned: nextPinned }),
      });
      if (!res.ok) {
        setWorkspaces(prevWorkspaces);
        const data = await res.json().catch(() => ({}));
        toast(data.error || t("sidebar.toast.pinFailed"), "error");
      }
    } catch {
      setWorkspaces(prevWorkspaces);
      toast(t("sidebar.toast.pinRequestFailed"), "error");
    }
  };

  // 删除自定义工作区（二次确认由确认弹窗完成，此处只执行）
  const handleDeleteWorkspace = async (ws: WorkspaceRecord) => {
    try {
      const res = await fetch(`/api/workspaces?id=${encodeURIComponent(ws.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        toast(t("sidebar.toast.deleted", { name: ws.name }), "success");
        await fetchWorkspaces();
        // 如果当前会话属于被删除的工作区，平滑切换到其他会话或新建默认会话
        const curSession = sessions.find((s) => s.id === currentSessionId);
        if (curSession?.workspaceId === ws.id) {
          const fallbackSession = sessions.find((s) => s.workspaceId !== ws.id);
          if (fallbackSession) {
            onSelectSession(fallbackSession.id);
          } else {
            onCreateNewChat({ workspaceId: "ws_default" });
          }
        }
      } else {
        const data = await res.json().catch(() => ({}));
        toast(data.error || t("sidebar.toast.deleteFailed"), "error");
      }
    } catch {
      toast(t("sidebar.toast.deleteRequestFailed"), "error");
    }
  };

  // 新建工作区：**选择器优先**——点击即唤起系统原生文件夹选择框（跨平台，
  // 见 nativeFolderPicker.ts），选中即挂载并自动建会话。
  // 三态契约：选中 → 挂载；取消（≥2s，人类真实操作）→ 静默关闭；其余
  // （<2s 的「快取消」= 框没获得焦点被系统直接取消、选择器不可用、已有框在等）
  // → 回退手输对话框并附原因提示，不静默（旧实现「点了没反应」的教训）。
  const handleNewWorkspaceClick = async () => {
    if (pickerPending) return;
    const startedAt = nowMs();
    // 非空 = 需要回退手输对话框（快取消/不可用/占用/网络失败）
    let fallbackNotice: string | null = null;
    setPickerPending(true);
    try {
      const res = await fetch("/api/workspace/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // locale：原生选择框标题与失败提示按界面语言渲染（服务端无「当前语言」概念）
        body: JSON.stringify({ appId: activeAppId, locale: getLocale() }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (data.workspace) {
        await handleWorkspaceCreated(data.workspace as { id: string; name: string });
        return; // finally 不打开对话框
      }
      if (data.canceled) {
        if (isFastCancel(startedAt)) {
          fallbackNotice = t("workspace.picker.focusLost");
        }
        // 真人取消（慢）→ 静默关闭；快取消 → fallbackNotice 已置位，由 finally 打开对话框
        return;
      }
      const error = typeof data.error === "string" ? data.error : t("workspace.picker.unavailable");
      const hint = typeof data.hint === "string" ? `。${data.hint}` : "";
      fallbackNotice = `${error}${hint}`;
    } catch {
      fallbackNotice = t("workspace.picker.invokeFailed");
    } finally {
      setPickerPending(false);
      if (fallbackNotice !== null) {
        setCreateDialogNotice(fallbackNotice);
        setShowCreateWorkspace(true);
      }
    }
  };

  const handleWorkspaceCreated = async (workspace: { id: string; name: string }) => {
    setShowCreateWorkspace(false);
    setCreateDialogNotice(null);
    toast(t("sidebar.toast.mounted", { name: workspace.name }), "success");
    await fetchWorkspaces();
    // 自动在该新工程工作区下创建会话
    onCreateNewChat({ workspaceId: workspace.id });
  };

  // 过滤后的会话列表
  const filteredSessions = useMemo(() => {
    if (!sessionSearch.trim()) return sessions;
    const q = sessionSearch.toLowerCase();
    return sessions.filter((s) => s.title.toLowerCase().includes(q));
  }, [sessions, sessionSearch]);

  const orderedWorkspaces = useMemo(() => {
    const base =
      workspaces.length > 0
        ? workspaces
        : [fallbackDefaultWorkspace(activeAppId)];
    return sortPinnedFirst(base);
  }, [workspaces, activeAppId]);

  // 会话按工作区归类分组（若会话绑定的工作区已被删除，自动安全归入默认工作区，防止历史孤儿不可见）
  const sessionsByWorkspace = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const ws of orderedWorkspaces) {
      map.set(ws.id, []);
    }
    // 确保默认工作区键存在
    if (!map.has("ws_default")) {
      map.set("ws_default", []);
    }
    const validWsIds = new Set(orderedWorkspaces.map((w) => w.id));
    for (const s of filteredSessions) {
      const wsId = s.workspaceId && validWsIds.has(s.workspaceId) ? s.workspaceId : "ws_default";
      if (!map.has(wsId)) {
        map.set(wsId, []);
      }
      map.get(wsId)!.push(s);
    }
    for (const list of map.values()) {
      list.sort(comparePinnedRecords);
    }
    return map;
  }, [orderedWorkspaces, filteredSessions]);

  // 当前活跃会话所属的工作区 ID，供顶部「新建会话」时自然继承
  const currentSessionWorkspaceId = useMemo(() => {
    const active = sessions.find((s) => s.id === currentSessionId);
    return active?.workspaceId;
  }, [sessions, currentSessionId]);

  return (
    <aside
      className={`border-r border-border bg-card flex flex-col shrink-0 transition-[margin,opacity] duration-base ease-in-out ${
        isCollapsed
          ? "-ml-72 w-72 overflow-hidden opacity-0 pointer-events-none border-r-0"
          : "ml-0 w-72 opacity-100"
      }`}
      aria-hidden={isCollapsed}
    >
      {/* 顶部品牌 + 应用切换器 */}
      <div className="p-3 border-b border-border-subtle">
        <div className="flex items-center justify-between gap-2 mb-2.5 px-1">
          <div className="flex items-center gap-2 min-w-0">
            <GinkgoLogo className="logo-glow w-5 h-5 shrink-0" />
            <span className="text-sm font-semibold tracking-tight text-foreground truncate">Ginkgo</span>
          </div>
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="p-1 rounded-md text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
              title={t("sidebar.collapse")}
              aria-label={t("sidebar.collapse")}
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>
        <AppSwitcher
          activeAppId={activeAppId}
          onSwitchApp={onSwitchApp ?? (() => {})}
          onOpenAppStore={onOpenAppStore}
          streamingAppIds={streamingAppIds}
          {...(apps ? { apps } : {})}
        />
      </div>

      {/* 顶部操作：新建会话与新建工作区 */}
      <div className="p-3 border-b border-border-subtle flex items-center gap-2">
        <button
          onClick={() => onCreateNewChat({ workspaceId: currentSessionWorkspaceId })}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-medium shadow-2xs hover:shadow-glow-brand active:scale-[0.985] transition-[background-color,box-shadow,transform] duration-base"
        >
          <Plus className="w-4 h-4" />
          <span>{t("sidebar.newSession")}</span>
        </button>
        {currentApp.client.workspaceMount && (
          <button
            onClick={handleNewWorkspaceClick}
            disabled={pickerPending}
            className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border border-border text-foreground-subtle hover:text-foreground hover:bg-muted text-xs font-medium transition-all shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
            title={t("workspace.mountHint")}
          >
            <FolderPlus className="w-3.5 h-3.5 text-brand-fg" />
            <span>{pickerPending ? t("workspace.picker.picking") : t("workspace.create")}</span>
          </button>
        )}
      </div>

      {/* 侧边栏导航 Tab 切换（单视图应用无分段可切，直接隐藏壳——「点了没反应」的
          孤分段是纯装饰；appTabs 声明≥1 时才渲染，评审补充项） */}
      {appTabs.length > 0 && (
        <div className="px-3 pt-2">
          <div className="flex bg-muted p-1 rounded-lg text-xs font-medium gap-0.5" role="tablist" aria-label={t("sidebar.tablistLabel")}>
            <button
              role="tab"
              aria-selected={effectiveTab === "history"}
              onClick={() => setSidebarTab("history")}
              className={`flex-1 flex items-center justify-center gap-1 py-1.5 rounded-md transition-all ${
                effectiveTab === "history"
                  ? "bg-card text-brand-fg shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>{t("sidebar.tab.history")} ({sessions.length})</span>
            </button>
            {appTabs.map((tab) => {
            const countBadge =
              tab.key === "dashboards" ? ` (${dashboards.length})` : "";

            const IconComp =
              tab.icon === "LayoutGrid" || tab.key === "dashboards"
                ? LayoutGrid
                : tab.icon === "Compass" || tab.key === "presets"
                ? Compass
                : tab.icon === "Sparkles"
                ? Sparkles
                : tab.icon === "Star"
                ? Star
                : tab.icon === "BookOpen"
                ? BookOpen
                : Compass;

            return (
              <button
                key={tab.key}
                role="tab"
                aria-selected={effectiveTab === tab.key}
                onClick={() => setSidebarTab(tab.key)}
                className={`flex-1 flex items-center justify-center gap-1 py-1.5 rounded-md transition-all ${
                  effectiveTab === tab.key
                    ? "bg-card text-brand-fg shadow-xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <IconComp className="w-3.5 h-3.5" />
                <span>
                  {tab.label}
                  {countBadge}
                </span>
              </button>
            );
          })}
          </div>
        </div>
      )}

      {/* 历史会话列表视图：按工作区分组平铺展开 */}
      {effectiveTab === "history" && (
        <div className="flex-1 flex flex-col min-h-0 px-3 py-2 space-y-2">
          {/* 搜索框 */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-foreground-faint" />
            <input
              type="text"
              value={sessionSearch}
              onChange={(e) => setSessionSearch(e.target.value)}
              placeholder={t("sidebar.searchPlaceholder")}
              className="w-full pl-8 pr-2.5 py-1.5 bg-surface-sunken border border-border/80 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>

          {/* 工作区列表平铺展开 */}
          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {filteredSessions.length === 0 && workspaces.length === 0 ? (
              <div className="text-center py-8 text-xs text-foreground-faint">
                {t("sidebar.noSessions")}
              </div>
            ) : (
              orderedWorkspaces.map((ws) => {
                const groupSessions = sessionsByWorkspace.get(ws.id) ?? [];
                // 如果搜索中且该工作区无匹配会话，跳过展示
                if (sessionSearch.trim() && groupSessions.length === 0) return null;

                const isCollapsed = Boolean(collapsedWorkspaces[ws.id]);
                const isExpanded = Boolean(expandedWorkspaces[ws.id]);
                const isPinnedWs = Boolean(ws.pinnedAt);
                const hasStreamingSession = groupSessions.some((s) =>
                  streamingSessionIds?.has(s.id)
                );
                const visibleSessions = isExpanded
                  ? groupSessions
                  : groupSessions.slice(0, 5);

                return (
                  <div key={ws.id} className="space-y-0.5" data-pinned={isPinnedWs ? "true" : undefined}>
                    {/* 工作区分组头：点击整行可折叠展开 */}
                    <div
                      onClick={() =>
                        setCollapsedWorkspaces((prev) => ({
                          ...prev,
                          [ws.id]: !prev[ws.id],
                        }))
                      }
                      className={`flex items-center justify-between px-1.5 py-1 text-xs text-foreground-subtle group rounded-md cursor-pointer select-none transition-colors ${
                        isPinnedWs
                          ? "bg-brand-soft/50 hover:bg-brand-soft/80"
                          : "hover:bg-muted/60"
                      }`}
                    >
                      <div
                        className="flex items-center gap-1.5 min-w-0 flex-1 truncate"
                        title={ws.path ? t("sidebar.workspacePath", { path: ws.path }) : t("sidebar.defaultSandbox")}
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 text-foreground-faint shrink-0 transition-transform ${
                            isCollapsed ? "" : "rotate-90"
                          }`}
                        />
                        {ws.path ? (
                          <Folder className="w-3.5 h-3.5 text-brand-fg shrink-0" />
                        ) : (
                          <Box className="w-3.5 h-3.5 text-brand-fg shrink-0" />
                        )}
                        <span className="truncate text-foreground font-medium text-[12px]">
                          {ws.name}
                        </span>
                        <span className="text-11 text-foreground-faint shrink-0">
                          ({groupSessions.length})
                        </span>
                        {hasStreamingSession && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-2xs font-medium bg-gold-soft-strong text-gold-fg-strong border border-gold-border shrink-0 leading-none"
                            title={t("sidebar.workspaceStreaming")}
                          >
                            <span className="relative flex h-1.5 w-1.5">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-gold-solid opacity-75" />
                              <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-gold-solid" />
                            </span>
                            <span>{t("common.streaming")}</span>
                          </span>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Hint label={isPinnedWs ? t("sidebar.unpinWorkspace") : t("sidebar.pinWorkspace")}>
                          <button
                            type="button"
                            onClick={(e) => handleTogglePinWorkspace(e, ws)}
                            aria-label={isPinnedWs ? t("sidebar.unpinWorkspaceNamed", { name: ws.name }) : t("sidebar.pinWorkspaceNamed", { name: ws.name })}
                            aria-pressed={isPinnedWs}
                            className={`p-1.5 -m-1 rounded transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              isPinnedWs
                                ? "opacity-90 group-hover:opacity-100 group-focus-within:opacity-100 text-brand-fg hover:bg-brand-soft-hover"
                                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-foreground-faint hover:text-foreground hover:bg-muted"
                            }`}
                          >
                            <Pin className={`w-3 h-3 ${isPinnedWs ? "fill-current" : ""}`} />
                          </button>
                        </Hint>

                        <button
                          type="button"
                          onClick={() => onCreateNewChat({ workspaceId: ws.id })}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring p-1.5 -m-1 hover:bg-muted rounded text-foreground-subtle hover:text-foreground transition-all"
                          aria-label={t("sidebar.newSessionIn", { name: ws.name })}
                          title={t("sidebar.newSessionIn", { name: ws.name })}
                        >
                          <Plus className="w-3 h-3" />
                        </button>

                        {ws.id !== "ws_default" && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDelete({ kind: "workspace", workspace: ws });
                            }}
                            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring p-1.5 -m-1 hover:bg-danger-soft rounded text-foreground-faint hover:text-danger-fg transition-all"
                            aria-label={t("sidebar.deleteWorkspaceNamed", { name: ws.name })}
                            title={t("sidebar.deleteWorkspaceNamed", { name: ws.name })}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 所属会话列表（未折叠时展示） */}
                    {!isCollapsed && (
                      <div className="space-y-0.5 pl-2">
                        {groupSessions.length === 0 ? (
                          <div className="px-3 py-1 text-11 text-foreground-faint">
                            {t("sidebar.workspaceEmpty")}
                          </div>
                        ) : (
                          visibleSessions.map((session) => (
                            <SessionListItem
                              key={session.id}
                              session={session}
                              isActive={session.id === currentSessionId}
                              isStreaming={Boolean(streamingSessionIds?.has(session.id))}
                              isEditing={editingSessionId === session.id}
                              editingTitleText={editingTitleText}
                              onSelect={onSelectSession}
                              onStartRename={onStartRename}
                              onSaveRename={onSaveRename}
                              onDelete={() => {
                                // 行内按钮已在 SessionListItem 内 stopPropagation
                                setPendingDelete({ kind: "session", session });
                              }}
                              onTogglePin={onTogglePinSession}
                              onEditTitleChange={onEditTitleChange}
                              onCancelEdit={onCancelEdit}
                            />
                          ))
                        )}

                        {/* 超过 5 条自动折叠，展示全部操作 */}
                        {groupSessions.length > 5 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedWorkspaces((prev) => ({
                                ...prev,
                                [ws.id]: !prev[ws.id],
                              }))
                            }
                            className="w-full text-center py-1 text-11 text-foreground-subtle hover:text-foreground hover:bg-muted/60 rounded transition-colors flex items-center justify-center gap-1"
                          >
                            <span>
                              {isExpanded
                                ? t("sidebar.showLess")
                                : t("sidebar.showAll", { count: groupSessions.length })}
                            </span>
                            <ChevronDown
                              className={`w-3 h-3 transition-transform ${
                                isExpanded ? "rotate-180" : ""
                              }`}
                            />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* 应用自治自定义组件 Tab */}
      {effectiveTab !== "history" && activeTabSpec?.Component && (
        <div className="flex-1 overflow-y-auto px-3 py-2">
          <activeTabSpec.Component
            appId={activeAppId}
            onSelectPrompt={onPresetSelect}
          />
        </div>
      )}

      {/* 内置看板收藏库视图 */}
      {effectiveTab === "dashboards" && !activeTabSpec?.Component && (
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2 px-1 pb-1">
            <div className="text-11 font-semibold text-foreground-faint uppercase tracking-wider truncate">
              {t("sidebar.dashboards.title")}
            </div>
            <Hint label={t("sidebar.dashboards.importHint")}>
              <button
                onClick={() => importFileRef.current?.click()}
                aria-label={t("sidebar.dashboards.importAction")}
                className="shrink-0 flex items-center gap-1 text-11 text-muted-foreground hover:text-brand-fg px-1.5 py-1 rounded-lg hover:bg-brand-soft transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{t("common.import")}</span>
              </button>
            </Hint>
            <input
              ref={importFileRef}
              type="file"
              accept=".json,application/json"
              aria-label={t("sidebar.dashboards.importHint")}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportDashboard(file);
                e.target.value = "";
              }}
            />
          </div>
          {dashboards.length === 0 ? (
            <div className="text-center py-10 px-3 text-xs text-foreground-faint leading-relaxed">
              <Star className="w-5 h-5 mx-auto mb-2 text-foreground-faint" />
              {t("sidebar.dashboards.empty")}
              <br />
              {t("sidebar.dashboards.emptyGuideA")} <span className="text-warning-fg">{t("sidebar.dashboards.emptyGuideStar")}</span> {t("sidebar.dashboards.emptyGuideB")}
            </div>
          ) : (
            dashboards.map((d) => (
              <DashboardListItem
                key={d.id}
                dashboard={d}
                onPreview={onPreviewDashboard}
                onReanalyze={onReanalyzeDashboard}
                onRename={onRenameDashboard}
                onDelete={onDeleteDashboard}
                onExport={onExportDashboard}
                onToggleTemplate={onToggleDashboardTemplate}
                onCreateFromTemplate={onCreateDashboardFromTemplate}
              />
            ))
          )}
        </div>
      )}

      {/* 预设推荐场景视图 */}
      {effectiveTab === "presets" && !activeTabSpec?.Component && (
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5">
          <div className="text-11 font-semibold text-foreground-faint uppercase tracking-wider px-1 pb-1">
            {activeTabSpec?.description || t("sidebar.presets.fallbackTitle")}
          </div>
          {presetQueries.length === 0 ? (
            <div className="text-center py-8 text-xs text-foreground-faint">
              {t("sidebar.presets.empty")}
            </div>
          ) : (
            presetQueries.map((preset) => (
              <button
                key={preset.id}
                onClick={() => onPresetSelect(preset.query)}
                className="w-full text-left text-xs p-2.5 rounded-lg hover:bg-muted text-foreground-subtle transition-colors flex items-start gap-2"
              >
                <Sparkles className="w-3.5 h-3.5 text-brand-fg shrink-0 mt-0.5" />
                <span className="line-clamp-2 leading-relaxed">
                  <span className="text-foreground-faint">[{preset.title}]</span>{" "}
                  {preset.query}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {/* 底部功能栏 */}
      <div className="p-3 border-t border-border-subtle space-y-1.5 bg-surface-sunken/50">
        {/* 应用声明的快捷动作：Component 弹层经 onOpenAction 交宿主统一管理，
            onClick 应用自治——零宿主内置 key 解析 */}
        {(currentApp.client.sidebarQuickActions ?? []).map((action) => {
          const handler =
            action.onClick ??
            (action.Component ? () => onOpenAction(action.key) : undefined);
          if (!handler) return null;
          const ActionIcon = resolveQuickActionIcon(action.icon);
          return (
            <button
              key={action.key}
              onClick={handler}
              className="w-full text-xs p-2 rounded-lg border border-border text-foreground-subtle hover:bg-muted transition-colors flex items-center gap-2"
            >
              <ActionIcon className="w-3.5 h-3.5" />
              <span>{action.label}</span>
            </button>
          );
        })}
      </div>
      <WorkspaceCreateDialog
        open={showCreateWorkspace}
        appId={activeAppId}
        notice={createDialogNotice}
        onOpenChange={(open) => {
          setShowCreateWorkspace(open);
          if (!open) setCreateDialogNotice(null);
        }}
        onCreated={handleWorkspaceCreated}
      />
      {/* 删除二次确认弹窗（会话/工作区共用，评审 F9） */}
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {pendingDelete?.kind === "workspace" ? t("sidebar.deleteDialog.workspaceTitle") : t("sidebar.deleteDialog.sessionTitle")}
            </DialogTitle>
            <DialogDescription>
              {pendingDelete?.kind === "workspace"
                ? t("sidebar.deleteDialog.workspaceDesc", { name: pendingDelete.workspace.name })
                : t("sidebar.deleteDialog.sessionDesc", { name: pendingDelete?.session.title ?? "" })}
              {pendingDelete?.kind === "session" &&
                streamingSessionIds?.has(pendingDelete.session.id) && (
                  <span className="block mt-1.5 text-danger-fg font-medium">
                    {t("sidebar.deleteDialog.streamingWarning")}
                  </span>
                )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDelete(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="bg-danger-solid text-danger-on-solid hover:bg-danger-solid-hover"
              onClick={(e) => {
                if (!pendingDelete) return;
                const target = pendingDelete;
                setPendingDelete(null);
                if (target.kind === "session") {
                  onDeleteSession(e, target.session.id);
                } else {
                  void handleDeleteWorkspace(target.workspace);
                }
              }}
            >
              {t("sidebar.confirmDelete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

/** 看板收藏列表项：外露仅「查看」，其余操作收纳进「...」下拉菜单（删除二次确认在菜单内完成） */
function DashboardListItem({
  dashboard,
  onPreview,
  onReanalyze,
  onRename,
  onDelete,
  onExport,
  onToggleTemplate,
  onCreateFromTemplate,
}: {
  dashboard: DashboardSummary;
  onPreview: (id: string) => void;
  onReanalyze: (prompt?: string, originSessionId?: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onExport: (id: string) => void;
  /** 存为模板（收藏）/ 取消模板（模板） */
  onToggleTemplate: (id: string) => void;
  /** 用模板新建（仅模板项出现） */
  onCreateFromTemplate: (id: string) => void;
}) {
  const { t } = useLocale();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(dashboard.title);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // 菜单关闭（任意路径）时复位删除确认态
  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmDelete(false);
  };

  // 菜单外点击 / Escape 关闭
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const saveRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== dashboard.title) onRename(dashboard.id, trimmed);
    setEditing(false);
  };

  const menuItemClass =
    "w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted transition-colors disabled:opacity-40 disabled:pointer-events-none";

  return (
    <div
      onClick={() => !editing && onPreview(dashboard.id)}
      className="group relative flex items-center justify-between p-2.5 rounded-xl text-xs cursor-pointer transition-all border border-transparent hover:bg-muted/80 text-foreground-subtle"
    >
      <div className="min-w-0 flex-1 pr-1">
        {editing ? (
          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveRename();
                if (e.key === "Escape") setEditing(false);
              }}
              aria-label={t("sidebar.dashboards.renameNamed", { name: dashboard.title })}
              className="flex-1 min-w-0 px-2 py-1 bg-surface-sunken border border-brand-border-strong rounded-lg focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <button
              onClick={saveRename}
              aria-label={t("sidebar.saveTitle")}
              className="p-1 rounded text-success-fg hover:bg-success-soft"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              <Star className="w-3 h-3 text-warning-fg fill-current shrink-0" />
              <span className="font-medium truncate">{dashboard.title}</span>
              {dashboard.kind === "template" && (
                <span className="shrink-0 px-1 py-0.5 rounded bg-brand-soft text-brand-fg text-2xs font-medium">
                  {t("sidebar.dashboards.template")}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-11 text-foreground-faint truncate">
              {dashboard.prompt ? dashboard.prompt : t("sidebar.dashboards.noPrompt")}
            </div>
            {/* 第 3 行：时间信息（收藏时间 + 数据时间，中点分隔） */}
            <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-foreground-faint">
              <span className="shrink-0" title={t("sidebar.dashboards.favoritedAt", { time: new Date(dashboard.updatedAt).toLocaleString() })}>
                {formatSessionTime(dashboard.updatedAt)}
              </span>
              {dashboard.dataUpdatedAt !== undefined && (
                <>
                  <span className="text-foreground-faint">·</span>
                  <span
                    className="shrink-0 text-success-fg/80"
                    title={t("sidebar.dashboards.dataConfirmedAt", { time: new Date(dashboard.dataUpdatedAt).toLocaleString() })}
                  >
                    {t("sidebar.dashboards.data")} {formatSessionTime(dashboard.dataUpdatedAt)}
                  </span>
                </>
              )}
            </div>
            {/* 第 4 行：数据源徽章（多源只显首个 +「+N」，全量悬停可见） */}
            {dashboard.sourceNames && dashboard.sourceNames.length > 0 && (
              <div className="mt-1 flex items-center gap-1 min-w-0">
                <span className="px-1 py-0.5 rounded bg-muted text-2xs text-foreground-faint truncate">
                  {dashboard.sourceNames[0]}
                </span>
                {dashboard.sourceNames.length > 1 && (
                  <span
                    className="shrink-0 text-2xs text-foreground-faint cursor-default"
                    title={dashboard.sourceNames.join(" / ")}
                  >
                    +{dashboard.sourceNames.length - 1}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 行内操作：仅外露「查看」；其余收纳进「...」菜单（编辑态隐藏；点击不冒泡到行预览） */}
      {!editing && (
        <div
          className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
            menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <Hint label={t("sidebar.dashboards.preview")}>
            <button
              onClick={() => onPreview(dashboard.id)}
              aria-label={t("sidebar.dashboards.previewNamed", { name: dashboard.title })}
              className="p-1.5 rounded-lg text-foreground-faint hover:text-brand-fg hover:bg-brand-soft"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          </Hint>

          <div className="relative" ref={menuRef}>
            <Hint label={t("common.moreActions")}>
              <button
                onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
                aria-label={t("sidebar.dashboards.moreActionsNamed", { name: dashboard.title })}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className="p-1.5 rounded-lg text-foreground-faint hover:text-foreground-subtle hover:bg-muted"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            </Hint>

            {menuOpen && (
              <div
                role="menu"
                aria-label={t("sidebar.dashboards.menuNamed", { name: dashboard.title })}
                className="absolute right-0 top-full mt-1 z-30 w-40 rounded-xl border border-border bg-card shadow-lg py-1"
              >
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    onReanalyze(dashboard.prompt, dashboard.origin?.sessionId);
                  }}
                  disabled={!dashboard.prompt}
                  aria-label={t("sidebar.dashboards.reanalyzeNamed", { name: dashboard.title })}
                  title={dashboard.prompt ? t("sidebar.dashboards.reanalyzeHint") : t("sidebar.dashboards.reanalyzeDisabledHint")}
                  className={menuItemClass}
                >
                  <RefreshCw className="w-3.5 h-3.5 text-foreground-faint" />
                  <span>{t("sidebar.dashboards.reanalyze")}</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    onToggleTemplate(dashboard.id);
                  }}
                  aria-label={dashboard.kind === "template" ? t("sidebar.dashboards.removeTemplateNamed", { name: dashboard.title }) : t("sidebar.dashboards.saveTemplateNamed", { name: dashboard.title })}
                  className={menuItemClass}
                >
                  <Bookmark className="w-3.5 h-3.5 text-foreground-faint" />
                  <span>{dashboard.kind === "template" ? t("sidebar.dashboards.removeTemplate") : t("sidebar.dashboards.saveTemplate")}</span>
                </button>
                {dashboard.kind === "template" && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      closeMenu();
                      onCreateFromTemplate(dashboard.id);
                    }}
                    aria-label={t("sidebar.dashboards.createFromTemplateNamed", { name: dashboard.title })}
                    className={menuItemClass}
                  >
                    <Copy className="w-3.5 h-3.5 text-foreground-faint" />
                    <span>{t("sidebar.dashboards.createFromTemplate")}</span>
                  </button>
                )}
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    onExport(dashboard.id);
                  }}
                  aria-label={t("sidebar.dashboards.exportNamed", { name: dashboard.title })}
                  className={menuItemClass}
                >
                  <Download className="w-3.5 h-3.5 text-foreground-faint" />
                  <span>{t("sidebar.dashboards.export")}</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    setDraft(dashboard.title);
                    setEditing(true);
                  }}
                  aria-label={t("sidebar.dashboards.renameNamed", { name: dashboard.title })}
                  className={menuItemClass}
                >
                  <Edit3 className="w-3.5 h-3.5 text-foreground-faint" />
                  <span>{t("common.rename")}</span>
                </button>
                <div className="my-1 border-t border-border-subtle" />
                {confirmDelete ? (
                  <button
                    role="menuitem"
                    onClick={() => {
                      closeMenu();
                      onDelete(dashboard.id);
                    }}
                    aria-label={t("sidebar.dashboards.confirmDeleteNamed", { name: dashboard.title })}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-danger-fg bg-danger-soft hover:bg-danger-soft-hover transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t("sidebar.confirmDelete")}</span>
                  </button>
                ) : (
                  <button
                    role="menuitem"
                    onClick={() => setConfirmDelete(true)}
                    aria-label={t("sidebar.dashboards.deleteNamed", { name: dashboard.title })}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-danger-fg hover:bg-danger-soft transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t("sidebar.dashboards.deleteFavorite")}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
