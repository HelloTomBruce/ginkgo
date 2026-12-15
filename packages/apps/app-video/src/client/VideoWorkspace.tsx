"use client";

/**
 * 视频工坊工作台（npm 安装形态，经 clientEntry IIFE 送达）——装配壳：
 * 工具栏 + Tab 行 + 七面板切换 + 灯箱挂载。
 *
 * 样式与交互对齐平台设计体系：Tailwind 语义 token（bg-card / text-foreground /
 * text-brand-fg / bg-muted），亮暗双套跟随宿主系统，零硬编码色值——与
 * PptWorkspace 同构的薄壳姿态：只读投影沙箱产物，写操作永远走「对话 → agent」。
 * 数据全部经宿主签发的 request 走动作分发网关（POST /api/apps/video/action）。
 *
 * 模块结构（DP3 拆分，主壳 ≤300 行）：
 * - workspaceTypes.ts                 共享类型与纯工具
 * - parseTimeline.ts / parseCheck.ts  纯函数解析器（可直测）
 * - useWorkspaceActions               动作网关 + 清单/预览/工程切换编排
 * - useVariableForm                   变量表单草稿状态机
 * - panels/*                          七个展示型面板（props 注入，无自有动作）
 */
import { useCallback, useEffect, useState } from "react";
import {
  Clapperboard,
  Film,
  Images,
  LayoutGrid,
  ListChecks,
  ListTree,
  MonitorPlay,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";
import { WorkspaceTabs, type WorkspaceTabItem } from "@ginkgolab/components/ui/tabs";
// 插件 IIFE 内无宿主 react-dom：下拉用零依赖 Select（自绘 listbox，无 Portal/
// 原生弹层）——Radix Select 的 Portal 在插件 shim 环境会崩
import { Select } from "@ginkgolab/components/ui/select";
import { useWorkspaceActions } from "./useWorkspaceActions";
import { useVariableForm } from "./useVariableForm";
import type { Tab } from "./workspaceTypes";
import { OverviewPanel } from "./panels/OverviewPanel";
import { PreviewPanel } from "./panels/PreviewPanel";
import { StoryboardPanel } from "./panels/StoryboardPanel";
import { SnapshotLightbox } from "./panels/SnapshotLightbox";
import { VariablesPanel } from "./panels/VariablesPanel";
import { TimelinePanel } from "./panels/TimelinePanel";
import { CheckPanel } from "./panels/CheckPanel";
import { RendersPanel } from "./panels/RendersPanel";

/** Tab 定义（图标 + 标签）：视觉由平台 WorkspaceTabs 原语统一 */
const TABS: WorkspaceTabItem<Tab>[] = [
  { value: "概览", label: "概览", icon: <LayoutGrid className="w-3.5 h-3.5" /> },
  { value: "预览", label: "预览", icon: <MonitorPlay className="w-3.5 h-3.5" /> },
  { value: "故事板", label: "故事板", icon: <Images className="w-3.5 h-3.5" /> },
  { value: "变量", label: "变量", icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
  { value: "时间线", label: "时间线", icon: <ListTree className="w-3.5 h-3.5" /> },
  { value: "检查", label: "检查", icon: <ListChecks className="w-3.5 h-3.5" /> },
  { value: "成片", label: "成片", icon: <Film className="w-3.5 h-3.5" /> },
];

export function VideoWorkspace({
  appId,
  sessionId,
  request,
  onClose,
}: AppWorkspaceProps) {
  const actions = useWorkspaceActions(appId, sessionId, request);
  const vars = useVariableForm(actions.callAction, actions.setError, actions.reloadSnapshots);
  const [tab, setTab] = useState<Tab>("概览");
  const appIdStr = String(appId ?? "video");

  const reloadSnapshots = actions.reloadSnapshots;
  // 故事板自动同步：Agent 在对话中生成关键帧后，工作台无需手动刷新；
  // 进入该 Tab 立即重拉 + 停留期间轻量轮询（隐藏标签页不轮询）。
  useEffect(() => {
    if (tab !== "故事板") return;
    void reloadSnapshots();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void reloadSnapshots();
    }, 5000);
    return () => clearInterval(timer);
  }, [tab, reloadSnapshots]);

  /** Tab 级懒加载编排：预览拉链接、变量拉声明、时间线/检查按缓存直通 CLI */
  const loadTab = useCallback(
    async (t: Tab) => {
      if (t === "预览" && !actions.previewUrl && !actions.previewLoading) void actions.loadPreview();
      if (t === "变量") {
        vars.setVarSavedMsg(null); // 初次进 Tab 清上次保存提示（保存路径内的加载不清）
        void vars.loadVariables();
      }
      if ((t === "时间线" && !actions.timeline) || (t === "检查" && !actions.check)) {
        actions.setTabLoading(t);
        try {
          if (t === "时间线") {
            const r = await actions.callAction("video_timeline");
            actions.setTimeline(r?.output ?? r?.error ?? "（暂无时间线：先在沙箱内搭建工程）");
            actions.setTimelineLabels(r?.labels ?? {});
          } else {
            const r = await actions.callAction("video_check");
            actions.setCheck(r?.output ?? r?.error ?? "（暂无检查结果）");
          }
        } finally {
          actions.setTabLoading(null);
        }
      }
    },
    [actions, vars]
  );

  return (
    <div className="flex flex-col h-full bg-card border-l border-border select-none min-w-0" data-testid="video-workspace">
      {/* 顶部工具栏（PptWorkspace 同款紧凑形态） */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/40 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Clapperboard className="w-4 h-4 text-brand-fg shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate">视频工坊</span>
          {/* 工程选择器：多工程时显示（单工程「自动」与唯一项等价，不渲染降噪） */}
          {actions.projects.length > 1 && (
            <Select
              value={actions.activeProject}
              onChange={actions.switchProject}
              options={[
                { value: "", label: "自动（登记顺序）" },
                ...actions.projects.map((p) => ({ value: p.dir, label: p.title })),
              ]}
              className="w-40"
              title="目标工程：时间线 / 检查 / 预览 / 变量 / 清单都跟随此选择"
              ariaLabel="目标工程"
              testId="video-project-select"
            />
          )}
          <span className="text-2xs bg-muted px-1.5 rounded-full text-foreground-subtle shrink-0">
            {actions.projects.length > 0
              ? `${actions.projects.length} 工程 · ${actions.renders.length} 成片`
              : "沙箱暂无工程"}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void actions.refresh()}
            disabled={actions.loading}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors disabled:opacity-30"
            title="刷新工程与产物"
            data-testid="video-refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${actions.loading ? "animate-spin" : ""}`} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors text-xs"
              title="收起工作台"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Tab 行（平台 WorkspaceTabs 原语：托盘 + 激活片，与通用助手工作台一致） */}
      <div className="px-3 pt-2">
        <WorkspaceTabs
          tabs={TABS}
          value={tab}
          onChange={(t) => {
            setTab(t);
            void loadTab(t);
          }}
        />
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-auto p-4 text-xs text-foreground-subtle space-y-3">
        {actions.error && <div className="text-danger-fg">{actions.error}</div>}

        {tab === "概览" && <OverviewPanel projects={actions.projects} renders={actions.renders} />}

        {tab === "预览" && (
          <PreviewPanel
            previewUrl={actions.previewUrl}
            previewLoading={actions.previewLoading}
            error={actions.error}
            onLoad={() => void actions.loadPreview()}
            onStop={() => void actions.stopPreview()}
            onCopy={actions.copyPreviewLink}
            copied={actions.copiedLink}
          />
        )}

        {tab === "故事板" && (
          <StoryboardPanel
            snapshots={actions.snapshots}
            appId={appIdStr}
            sessionId={actions.sid}
            onOpenLightbox={actions.setPreviewIdx}
          />
        )}

        {tab === "变量" && <VariablesPanel form={vars} />}

        {tab === "时间线" && (
          <TimelinePanel
            timeline={actions.timeline}
            labels={actions.timelineLabels}
            loading={actions.tabLoading === "时间线"}
          />
        )}

        {tab === "检查" && (
          <CheckPanel check={actions.check} loading={actions.tabLoading === "检查"} />
        )}

        {tab === "成片" && (
          <RendersPanel renders={actions.renders} appId={appIdStr} sessionId={actions.sid} />
        )}
      </div>

      {/* 关键帧大图预览（灯箱自含键盘交互；下标状态归 actions） */}
      {actions.previewIdx != null && (
        <SnapshotLightbox
          snapshots={actions.snapshots}
          index={actions.previewIdx}
          onNavigate={actions.setPreviewIdx}
          onClose={() => actions.setPreviewIdx(null)}
          appId={appIdStr}
          sessionId={actions.sid}
        />
      )}
    </div>
  );
}
