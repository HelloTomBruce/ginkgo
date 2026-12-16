"use client";
import React, { useState, useCallback, useMemo } from "react";
import { useLlmSettings } from "@/hooks/useLlmSettings";
import { isVisionModel } from "@/lib/llmProviders";
import { useSessionManager } from "@/hooks/useSessionManager";
import { DashboardPreviewModal } from "@/components/chat/DashboardPreviewModal";
import { ChatSidebar } from "@/components/chat/ChatSidebar";
import { ChatHeaderBar } from "@/components/chat/ChatHeaderBar";
import { AppQuickActionModals } from "@/components/chat/AppQuickActionModals";
import { WelcomeScreen, type WelcomeState } from "@/components/chat/WelcomeScreen";
import { WorkspaceSlot } from "@/components/chat/WorkspaceSlot";
import { MessageList } from "@/components/chat/MessageList";
import { ChatInput } from "@/components/chat/ChatInput";
import { useDatasourceList } from "@/components/chat/datasources/useDatasources";
import { SettingsModal } from "@/components/chat/SettingsModal";
import { AppStoreModal } from "@/components/chat/AppStoreModal";
import { ModelSwitcher } from "@/components/chat/ModelSwitcher";
import { ReasoningEffortSwitcher } from "@/components/chat/ReasoningEffortSwitcher";
import { ContextUsageIndicator } from "@/components/chat/ContextUsageIndicator";
import type { AppCanvasData, AppQuickActionModalProps } from "@ginkgolab/app-sdk";
import { extractUiSpec } from "@/lib/extractUiSpec";
import { mergePromptIntoInput } from "@/lib/chat/promptInsertion";
import { useActiveApp } from "@/hooks/useActiveApp";
import { useDevAppReload } from "@/hooks/useDevAppReload";
import { usePresetQueries } from "@/hooks/usePresetQueries";
import { useAppClientEntry } from "@/hooks/useAppClientEntry";
import { useWorkspaceContext } from "@/hooks/useWorkspaceContext";
import { useChatSessionController } from "@/hooks/useChatSessionController";
import { useDashboardActions } from "@/hooks/useDashboardActions";
import { mergeClientContractWithRuntime } from "@/lib/apps/clientRuntimeMerge";
import { localizeClientContract } from "@/lib/apps/localizeClient";
import { UiSpecToolProvider } from "@ginkgolab/components";
import { clientTools } from "@/lib/clientTools";
import { authedFetch } from "@/lib/auth";
import { Toaster } from "@/components/Toaster";
import { useLocale, getOutputLocale } from "@/i18n";
/**
 * AST 沙箱等开发工具仅在 dev 环境露出。
 * 客户端 bundle 中 NODE_ENV 由构建时静态内联（next dev → development，
 * next build → production），生产分支整体被 tree-shake。
 */
/**
 * 组合层：唯一接线点。
 * 状态在 useLlmSettings / useSessionManager 中管理，展示在 chat/ 下的专注子组件中。
 */

export default function ChatDashboard() {
  const { t, locale } = useLocale();
  const [showAppStore, setShowAppStore] = useState(false);
  // 当前活跃应用（组合根唯一解析点：两段式恢复 + 服务端目录投影 + 渲染回落派生）
  const {
    activeAppId,
    effectiveAppId,
    activeApp,
    catalogApps,
    catalogLoaded,
    switcherApps,
    handleSwitchApp,
    handleAppsChanged,
  } = useActiveApp();

  // 应用自治弹层（sidebarQuickActions 声明 Component 的快捷动作）：按 key 管理 open
  const [openQuickActionKey, setOpenQuickActionKey] = useState<string | null>(null);
  // 工作台双栏与分析画布状态（M3 协同工作台）
  const [rawViewMode, setViewMode] = useState<"chat-only" | "split" | "canvas-only">("chat-only");
  const [canvasData, setCanvasData] = useState<AppCanvasData | null>(null);
  // 客户端插槽组件：内置应用取本地定义；npm 安装的第三方应用经 manifest.clientEntry
  // 由宿主下发 IIFE 并取回全量运行期插槽，与基础契约合并为 effectiveClient（零应用领域语义）
  const {
    runtimeModule: pluginRuntimeModule,
    state: pluginClientState,
  } = useAppClientEntry(activeApp.manifest.id, activeApp.manifest.clientEntry);
  const effectiveClient = useMemo(
    // messages 覆盖层解析：messages[locale]?.[field] ?? 扁平字段（i18n-plan §4.1）
    () =>
      localizeClientContract(
        mergeClientContractWithRuntime(activeApp.client, pluginRuntimeModule),
        locale
      ),
    [activeApp.client, pluginRuntimeModule, locale]
  );
  const effectiveApp = useMemo(
    () =>
      effectiveClient === activeApp.client
        ? activeApp
        : { ...activeApp, client: effectiveClient },
    [activeApp, effectiveClient]
  );
  // 欢迎空态就绪判定：客户端目录未就绪时 activeApp 是宿主兜底定义（registry.ts
  // 的 NEUTRAL_FALLBACK），其名字/欢迎语**不是**用户的真实应用——绝不能渲染。
  // 历史缺陷：首屏把兜底欢迎语当应用欢迎语，配合"进页面就建会话"把它固化进了会话。
  const appReady = catalogApps.some((app) => app.manifest.id === effectiveAppId);
  const welcomeState: WelcomeState = appReady
    ? "ready"
    : catalogLoaded
      ? "unavailable"
      : "loading";
  // 插槽能力：由当前应用（含运行期插件导出）声明的工作台与辅助插槽组件
  const hasWorkspace = Boolean(effectiveClient.hasWorkspace);
  const WorkspaceComponent = effectiveClient.WorkspaceComponent;
  // 有客户端入口但仍在加载：先占位，避免闪一下通用文件视图
  const pluginClientLoading =
    Boolean(activeApp.manifest.clientEntry) &&
    !WorkspaceComponent &&
    pluginClientState === "loading";
  const InputAccessoryComponent = effectiveClient.InputAccessoryComponent;
  // 工作区视图语义（应用声明）：canvas=分析画布 / files=文件产物（缺省）
  const workspaceView = effectiveClient.workspaceView ?? "files";
  // 当当前应用未开启工作台插槽时，界面纯天然保持单栏对话
  const viewMode = hasWorkspace ? rawViewMode : "chat-only";
  const {
    showSettings,
    setShowSettings,
    providers,
    activeProviderId,
    activeModel,
    activeModelConfig,
    recentModels,
    switchActiveModel,
    saveProvider,
    deleteProvider,
    providerId,
    applyProvider,
    apiKey,
    setApiKey,
    baseURL,
    setBaseURL,
    model,
    setModel,
    accessToken,
    setAccessToken,
    temperature,
    setTemperature,
    reasoningEffort,
    setReasoningEffort,
    maxTokens,
    setMaxTokens,
    maxSteps,
    setMaxSteps,
    contextWindow,
    setContextWindow,
    fallbackModels,
    setFallbackModels,
    protocol,
    setProtocol,
    authHeaders,
    saveSettings,
    chatBody,
  } = useLlmSettings();
  // 数据源列表（输入区插槽选择与请求体 sources 组装共用）
  const { sources: allDatasources } = useDatasourceList();
  const {
    sessions,
    currentSessionId,
    activeSession,
    loaded: sessionsLoaded,
    editingSessionId,
    editingTitleText,
    setEditingSessionId,
    setEditingTitleText,
    saveCurrentSessionMessages,
    updateSessionSources,
    draftSources,
    setDraftSources,
    registerSetMessages,
    syncMessages,
    getMessages,
    ensureSessionId,
    handleCreateNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleStartRename,
    handleSaveRename,
    handleTogglePinSession,
    forkSession,
    rewindSession,
    planMode,
    setPlanMode,
    interactionMode,
    setInteractionMode,
  } = useSessionManager({
    appId: activeAppId,
    defaultSessionTitle: effectiveClient.defaultSessionTitle,
  });
  const workspaceContext = useWorkspaceContext({
    appId: activeAppId,
    sessionId: currentSessionId || undefined,
    workspaceId: activeSession?.workspaceId,
    enabled: hasWorkspace && viewMode !== "chat-only",
  });
  // 会话级数据源：列表来自 /api/datasources（上方已取），勾选集写入当前会话并随请求体透传
  const enabledPickerSources = useMemo(
    () => allDatasources.filter((s) => s.enabled !== false),
    [allDatasources]
  );
  const normalizeSourceSelection = useCallback(
    (ids: string[]) => {
      const allIds = enabledPickerSources.map((s) => s.id);
      const isFullSelection =
        ids.length === allIds.length && allIds.every((id) => ids.includes(id));
      // 全选恢复 undefined 语义：后续新增源自动纳入本会话
      return isFullSelection ? undefined : ids;
    },
    [enabledPickerSources]
  );
  const handleSourcesChange = useCallback(
    (ids: string[]) => {
      // 会话开始后锁定：上下文已建立在既有源上，中途改动会造成工具归因不一致
      if (getMessages().some((m) => m.role === "user")) return;
      const next = normalizeSourceSelection(ids);
      if (!currentSessionId) {
        // 欢迎态：预选暂存在会话域，随会话创建一并写入（不静默丢失）
        setDraftSources(next);
        return;
      }
      updateSessionSources(currentSessionId, next);
    },
    [
      currentSessionId,
      normalizeSourceSelection,
      updateSessionSources,
      getMessages,
      setDraftSources,
    ]
  );
  // 数据源选择的有效值：会话未落地时用欢迎态预选
  const effectiveEnabledSources = currentSessionId
    ? activeSession?.enabledSources
    : draftSources;
  const chatBodyWithSources = useMemo(
    () => ({
      ...chatBody,
      appId: activeAppId,
      sources: effectiveClient.hasInputAccessory
        ? effectiveEnabledSources
        : [],
      // 上下文治理：服务端按会话读写 token 锚点与摘要缓存
      sessionId: currentSessionId || undefined,
      // 语言轴透传（i18n-plan §5）：界面语言随请求；AI 输出语言有覆盖时独立携带
      locale,
      ...(getOutputLocale() ? { outputLocale: getOutputLocale() } : {}),
    }),
    [
      chatBody,
      activeAppId,
      effectiveClient.hasInputAccessory,
      effectiveEnabledSources,
      currentSessionId,
      locale,
    ]
  );
  // 当前会话实际启用的源（名称+id）：驱动加载提示与工具归因展示；useMemo 保 MessageItem memo 生效
  const sessionSources = useMemo(() => {
    if (!effectiveClient.hasInputAccessory) return [];
    const sel = effectiveEnabledSources;
    const list = sel
      ? enabledPickerSources.filter((s) => sel.includes(s.id))
      : enabledPickerSources;
    return list.map((s) => ({ id: s.id, name: s.name }));
  }, [effectiveClient.hasInputAccessory, enabledPickerSources, effectiveEnabledSources]);
  // 会话流控制器（useChat + 流生命周期 + 重连 + Plan-first + 用量派生，封装见 hook）
  const {
    messages,
    input,
    setInput,
    handleInputChange,
    status,
    error,
    isLoading,
    reload,
    append,
    handleChatSubmit,
    attachmentsUploading,
    handleRendererAction,
    stopActiveStream,
    handleStop,
    handleSelectSessionSafe,
    handleCreateNewChatSafe,
    handleDeleteSessionSafe,
    handleForkMessage,
    handleRewindMessage,
    streamingSessionIdRef,
    pendingSubmitRef,
    markStreamStart,
    streamingSessionIds,
    streamingAppIds,
    clearPlatformData,
    sourcesLocked,
    contextUsage,
    cumulativeStats,
  } = useChatSessionController({
    appId: activeAppId,
    model,
    contextWindow,
    authHeaders,
    body: chatBodyWithSources,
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
  });

  // dev-link 自动刷新（仅 ginkgo dev 进程生效；流式输出中延迟到生成结束再刷新）
  useDevAppReload(isLoading);
  /** 应用切换：先脱钩旧应用在途流（服务端后台续跑 + 输出中徽标），再切应用 */
  const handleSwitchAppSafe = useCallback(
    (appId: string) => {
      if (appId === activeAppId) return;
      stopActiveStream({ silent: true });
      streamingSessionIdRef.current = null;
      clearPlatformData();
      handleSwitchApp(appId);
    },
    [
      activeAppId,
      stopActiveStream,
      streamingSessionIdRef,
      clearPlatformData,
      handleSwitchApp,
    ]
  );

  const { presetQueries, handlePresetSelect } = usePresetQueries({
    app: effectiveApp,
    appId: activeAppId,
    setInput,
  });
  const handleQuickActionSelectPrompt: NonNullable<
    AppQuickActionModalProps["onSelectPrompt"]
  > = useCallback(
    (prompt, options) => {
      setInput(mergePromptIntoInput(input, prompt, options));
    },
    [input, setInput]
  );
  // ===== 看板收藏库交互域（列表/预览/画布钉选/模板/重新分析/导入导出，封装见 hook）=====
  // 能力门控（语义声明驱动）：仅声明了看板能力的应用挂载收藏库状态与请求
  // （dashboardsBaseUrl 指向看板宿主应用）；未声明的应用（general 等）不产生
  // 无效的 dashboards 请求（此前每次会话两个 404 噪音）
  const appHasDashboardCapability = Boolean(
    effectiveClient.dashboardToolbar ||
      effectiveClient.sidebarTabs?.some((t) => t.key === "dashboards")
  );
  const {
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
  } = useDashboardActions({
    enabled: appHasDashboardCapability,
    appId: activeAppId,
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
  });
  // 视图模式切换（统一入口）：工作台/画布依赖「会话沙箱」，欢迎态（无会话）下
  // 打开工作台属于显式动作 → 先落库建会话再展开，否则工作区上下文永远 pending。
  const changeViewMode = useCallback(
    (mode: "chat-only" | "split" | "canvas-only") => {
      if (mode === "chat-only" || currentSessionId) {
        setViewMode(mode);
        return;
      }
      void ensureSessionId().then((id) => {
        if (id) setViewMode(mode);
      });
    },
    [currentSessionId, ensureSessionId]
  );

  // 切换双栏协同：无画布数据时从最近一条助手消息提取 UiSpec 看板（工作台域逻辑）
  const handleSelectSplitView = useCallback(() => {
    changeViewMode("split");
    if (!canvasData) {
      const lastBoard = [...messages]
        .reverse()
        .find((m) => m.role === "assistant" && /```ginkgo/i.test(m.content || ""));
      if (lastBoard) {
        const extracted = extractUiSpec(lastBoard.content);
        if (extracted.uiSpecPart) {
          setCanvasData({
            id: lastBoard.id,
            title: t("dashboard.latestTitle"),
            dsl: extracted.uiSpecPart,
          });
        }
      }
    }
  }, [canvasData, changeViewMode, messages, t]);
  const handleOpenSettings = useCallback(() => setShowSettings(true), [setShowSettings]);
  const handleCloseSettings = useCallback(() => setShowSettings(false), [setShowSettings]);
  const handleCancelRename = useCallback(() => setEditingSessionId(null), [setEditingSessionId]);

  // 侧边栏展开/收起状态（支持本地存储记忆）
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      try {
        return localStorage.getItem("ginkgo_sidebar_collapsed") === "true";
      } catch {
        return false;
      }
    }
    return false;
  });

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("ginkgo_sidebar_collapsed", String(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  return (
    <div className="flex h-screen bg-surface-sunken text-foreground font-sans overflow-hidden">
      {/* 平台渲染引擎的客户端本地工具注入（消息流 / 画布 / 应用插槽组件共用） */}
      <UiSpecToolProvider tools={clientTools}>
      <ChatSidebar
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
        activeAppId={activeAppId}
        currentApp={effectiveApp}
        onSwitchApp={handleSwitchAppSafe}
        apps={switcherApps}
        streamingAppIds={streamingAppIds}
        onOpenAppStore={() => setShowAppStore(true)}
        sessions={sessions}
        currentSessionId={currentSessionId}
        editingSessionId={editingSessionId}
        editingTitleText={editingTitleText}
        dashboards={dashboardSummaries}
        onPreviewDashboard={handlePreviewDashboard}
        onReanalyzeDashboard={handleReanalyzeDashboard}
        onRenameDashboard={handleRenameDashboard}
        onDeleteDashboard={handleDeleteDashboard}
        onExportDashboard={handleExportDashboard}
        onToggleDashboardTemplate={handleToggleDashboardTemplate}
        onCreateDashboardFromTemplate={handleCreateDashboardFromTemplate}
        onImportDashboard={handleImportDashboard}
        onCreateNewChat={handleCreateNewChatSafe}
        onSelectSession={handleSelectSessionSafe}
        onStartRename={handleStartRename}
        onSaveRename={handleSaveRename}
        onDeleteSession={handleDeleteSessionSafe}
        onTogglePinSession={handleTogglePinSession}
        streamingSessionIds={streamingSessionIds}
        onEditTitleChange={setEditingTitleText}
        onPresetSelect={handlePresetSelect}
        presetQueries={presetQueries}
        onOpenAction={setOpenQuickActionKey}
        onCancelEdit={handleCancelRename}
      />
      {/* 主对话工作区 */}
      <main className="flex-1 flex flex-col h-full overflow-hidden">
        <ChatHeaderBar
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
          appIcon={activeApp.manifest.icon}
          title={activeSession?.title || activeApp.manifest.name}
          isStreaming={isLoading}
          hasWorkspace={hasWorkspace}
          viewMode={viewMode}
          onChangeViewMode={changeViewMode}
          onSelectSplitView={handleSelectSplitView}
          workspaceView={workspaceView}
          hasCanvasData={Boolean(canvasData)}
          onOpenSettings={handleOpenSettings}
        />
        {/* 工作台主体：支持纯对话、双栏协同与纯画布模式 */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* 左侧对话工作流：在 canvas-only 模式下隐藏 */}
          {viewMode !== "canvas-only" && (
            <div
              className={`flex flex-col h-full min-w-0 transition-all duration-panel ${
                viewMode === "split"
                  ? "w-full md:w-1/2 lg:w-5/12 border-r border-border"
                  : "w-full"
              }`}
            >
              {sessionsLoaded ? (
                <MessageList
                  key={currentSessionId}
                  sessionId={currentSessionId}
                  messages={messages}
                  emptyState={
                    <WelcomeScreen
                      state={welcomeState}
                      appName={
                        welcomeState === "ready"
                          ? activeApp.manifest.name
                          : undefined
                      }
                      welcomeMessage={
                        welcomeState === "ready"
                          ? effectiveClient.welcomeMessage
                          : undefined
                      }
                      presetQueries={presetQueries}
                      onPresetSelect={handlePresetSelect}
                    />
                  }
                  status={status}
                  error={error}
                  activeSources={sessionSources}
                  onRendererAction={handleRendererAction}
                  onReload={reload}
                  onStop={handleStop}
                  // 看板工具条能力注入：操作项与标题由当前应用声明（未声明则全部不出现）
                  messageExtensions={effectiveClient.messageExtensions}
                  toolRenderers={effectiveClient.toolRenderers}
                  approvalRules={effectiveClient.approvalRules}
                  dashboardTitle={effectiveClient.dashboardToolbar?.title ?? t("dashboard.fallbackTitle")}
                  dashboardLibrary={effectiveClient.dashboardLibrary}
                  streamingHint={effectiveClient.streamingHint}
                  dashboardExportEnabled={
                    effectiveClient.dashboardToolbar?.exportPdf ?? false
                  }
                  favoritedMessageIds={
                    effectiveClient.dashboardToolbar?.favorite
                      ? favoritedMessageIds
                      : undefined
                  }
                  onFavoriteDashboard={
                    effectiveClient.dashboardToolbar?.favorite
                      ? handleFavoriteDashboard
                      : undefined
                  }
                  onForkMessage={handleForkMessage}
                  onRewindMessage={handleRewindMessage}
                  pinnedMessageId={canvasData?.id}
                  onPinDashboard={
                    effectiveClient.dashboardToolbar?.pin
                      ? handlePinDashboard
                      : undefined
                  }
                />
              ) : (
                <div className="flex-1 flex items-center justify-center text-sm text-foreground-faint">
                  {t("dashboard.loading")}
                </div>
              )}
              <ChatInput
                input={input}
                isLoading={isLoading || !sessionsLoaded}
                mode={interactionMode}
                onModeChange={setInteractionMode}
                // 视觉能力：显式勾选优先，未声明时按模型名保守推断（与 ReasoningEffortSwitcher 同构）
                visionSupported={
                  typeof activeModelConfig?.supportsVision === "boolean"
                    ? activeModelConfig.supportsVision
                    : isVisionModel(activeModel)
                }
                attachmentsUploading={attachmentsUploading}
                // AI SDK 的 handleInputChange 只读 e.target.value，事件源类型安全收敛到 textarea
                onChange={(e) =>
                  handleInputChange(e as unknown as React.ChangeEvent<HTMLInputElement>)
                }
                onSubmit={handleChatSubmit}
                onStop={handleStop}
                modelSwitcherNode={
                  <ModelSwitcher
                    providers={providers}
                    activeProviderId={activeProviderId}
                    activeModel={activeModel}
                    onSwitchModel={switchActiveModel}
                    onOpenSettings={handleOpenSettings}
                    recentModels={recentModels}
                    variant="compact"
                  />
                }
                reasoningEffortNode={
                  <ReasoningEffortSwitcher
                    model={activeModel}
                    supportsReasoning={activeModelConfig?.supportsReasoning}
                    reasoningEffort={reasoningEffort}
                    onReasoningEffortChange={setReasoningEffort}
                  />
                }
                sourcePickerNode={
                  InputAccessoryComponent ? (
                    <InputAccessoryComponent
                      sources={enabledPickerSources}
                      selected={effectiveEnabledSources}
                      onChange={handleSourcesChange}
                      disabled={sourcesLocked}
                    />
                  ) : null
                }
                contextUsageNode={
                  <ContextUsageIndicator
                    promptTokens={contextUsage.promptTokens}
                    window={contextUsage.window}
                    cumulativeTokens={cumulativeStats.totalTokens}
                    cumulativeCostUsd={cumulativeStats.costUsd}
                  />
                }
              />
            </div>
          )}
          {/* 右侧扩展工作台插槽：仅当当前应用声明需要工作台插槽且处于展开态时渲染；
              无 WorkspaceComponent（第三方应用投影形态）回落宿主通用文件产物工作台 */}
          {hasWorkspace && viewMode !== "chat-only" && (
            <div
              className={`flex flex-col h-full min-w-0 transition-all duration-panel ${
                viewMode === "canvas-only" ? "w-full" : "hidden md:flex flex-1"
              }`}
            >
              <WorkspaceSlot
                appName={activeApp.manifest.name}
                workspaceComponent={WorkspaceComponent ?? undefined}
                pluginClientLoading={pluginClientLoading}
                workspaceTitle={effectiveClient.workspaceTitle}
                data={canvasData}
                sessionId={currentSessionId}
                appId={activeAppId}
                workspace={workspaceContext}
                request={authedFetch}
                messages={messages}
                isStreaming={isLoading}
                onClose={() => setViewMode("chat-only")}
                onAction={handleRendererAction}
                onRefresh={handleCanvasRefresh}
                onPrint={handleCanvasPrint}
                isExpanded={viewMode === "canvas-only"}
                onToggleExpand={() =>
                  setViewMode((prev) =>
                    prev === "canvas-only" ? "split" : "canvas-only"
                  )
                }
                onBoundaryReset={() => {
                  void handleCanvasRefresh("");
                }}
              />
            </div>
          )}
        </div>
      </main>
      {/* 收藏看板只读预览 */}
      <DashboardPreviewModal
        dashboard={previewDashboard}
        dashboardLibrary={effectiveClient.dashboardLibrary}
        onClose={() => setPreviewDashboard(null)}
        onReanalyze={handleReanalyzeDashboard}
        onRename={handleRenameDashboard}
        onDelete={handleDeleteDashboard}
        onAction={handlePreviewAction}
        onRefresh={handleRefreshDashboard}
        onPinToCanvas={handlePinDashboard}
      />
      <AppQuickActionModals
        app={effectiveApp}
        openKey={openQuickActionKey}
        onClose={() => setOpenQuickActionKey(null)}
        onSelectPrompt={handleQuickActionSelectPrompt}
        request={authedFetch}
      />
      {showSettings && (
        <SettingsModal
          providers={providers}
          activeProviderId={activeProviderId}
          activeModel={activeModel}
          onSaveProvider={saveProvider}
          onDeleteProvider={deleteProvider}
          onSwitchActiveModel={switchActiveModel}
          onOpenAppStore={() => setShowAppStore(true)}
          // 设置中心应用分区：当前应用经 client.settingsSections 声明（未声明则仅平台 tab）
          appId={activeAppId}
          currentAppHasDataTools={Boolean(activeApp.server.requiresDataTools)}
          currentAppName={activeApp.manifest.name}
          appSections={effectiveClient.settingsSections}
          providerId={providerId}
          apiKey={apiKey}
          baseURL={baseURL}
          model={model}
          accessToken={accessToken}
          temperature={temperature}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={setReasoningEffort}
          maxTokens={maxTokens}
          maxSteps={maxSteps}
          contextWindow={contextWindow}
          fallbackModels={fallbackModels}
          protocol={protocol}
          onProviderChange={applyProvider}
          onApiKeyChange={setApiKey}
          onBaseURLChange={setBaseURL}
          onModelChange={setModel}
          onAccessTokenChange={setAccessToken}
          onTemperatureChange={setTemperature}
          onMaxTokensChange={setMaxTokens}
          onMaxStepsChange={setMaxSteps}
          onContextWindowChange={setContextWindow}
          onFallbackModelsChange={setFallbackModels}
          onProtocolChange={setProtocol}
          onSave={saveSettings}
          onClose={handleCloseSettings}
        />
      )}
      {showAppStore && (
        <AppStoreModal
          isOpen={showAppStore}
          onClose={() => setShowAppStore(false)}
          onAppsChanged={handleAppsChanged}
        />
      )}
      <Toaster />
      </UiSpecToolProvider>
    </div>
  );
}
