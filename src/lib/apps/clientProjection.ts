import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * 客户端契约投影（服务端 → 浏览器）。
 *
 * 背景：客户端 registry 单例是打包期常量（只含内置种子），npm 安装的第三方
 * 应用只在服务端 bootstrap 注册。浏览器拿到它们的唯一通道是 GET /api/apps
 * 携带的纯数据投影——组件引用（WorkspaceComponent 等）与函数（resolvePresetQueries、
 * approvalRules.condition、sidebarQuickActions.onClick）不可序列化，必须剥离。
 *
 * 投影规则：
 * - 数据字段原样保留（welcomeMessage/presetQueries/messageExtensions/toolRenderers/
 *   sidebarTabs/dashboardToolbar/streamingHint 等）——宿主对这些字段的渲染是纯数据驱动；
 * - 组件引用剥离，并按存在性归一 hasWorkspace/hasInputAccessory（宿主渲染工作台
 *   面板要求组件存在，归一避免出现空转切换钮）；
 * - resolvePresetQueries 函数剥离——客户端回落静态 presetQueries（契约既定语义）；
 * - approvalRules 剥离 condition 函数——投影后的规则语义为「该工具全部调用均需
 *   人工审批」（声明式语义，client 端无函数执行能力）；
 * - sidebarQuickActions 剥离 onClick/Component——剥离后两者皆无的条目由宿主内置
 *   能力 key 解析，声明了 Component/onClick 的条目整体丢弃（宿主无法渲染）；
 * - settingsSections / dashboardLibrary 整体丢弃——宿主当前无法渲染第三方应用的
 *   客户端组件与组件库实例。
 */
export interface ClientProjectionOptions {
  /** 应用声明了 manifest.clientEntry（客户端运行期可由 IIFE 补充组件/函数） */
  hasClientEntry?: boolean;
}

export function buildClientProjection(
  client: AppClientContract | undefined,
  options?: ClientProjectionOptions
): AppClientContract {
  if (!client) return { welcomeMessage: "", presetQueries: [] };

  const hasClientEntry = Boolean(options?.hasClientEntry);
  const hasWorkspaceComponent = Boolean(client.WorkspaceComponent);
  const hasInputAccessoryComponent = Boolean(client.InputAccessoryComponent);
  // files 视图可由宿主通用文件产物工作台（FilesWorkbenchPanel）兜底渲染，
  // 无需应用自带组件；canvas 视图语义强依赖应用插槽组件，仅当存在组件或声明 clientEntry 时保留 true。
  const filesViewFallback = (client.workspaceView ?? "files") === "files";

  const projection: AppClientContract = {
    welcomeMessage: client.welcomeMessage,
    presetQueries: client.presetQueries,
    ...(client.defaultSessionTitle !== undefined
      ? { defaultSessionTitle: client.defaultSessionTitle }
      : {}),
    ...(client.defaultInteractionMode !== undefined
      ? { defaultInteractionMode: client.defaultInteractionMode }
      : {}),
    hasWorkspace:
      Boolean(client.hasWorkspace) &&
      (hasWorkspaceComponent || filesViewFallback || hasClientEntry),
    ...(client.workspaceTitle !== undefined
      ? { workspaceTitle: client.workspaceTitle }
      : {}),
    hasInputAccessory:
      Boolean(client.hasInputAccessory) &&
      (hasInputAccessoryComponent || hasClientEntry),
    ...(client.sidebarTabs !== undefined ? { sidebarTabs: client.sidebarTabs } : {}),
    ...(client.dashboardToolbar !== undefined
      ? { dashboardToolbar: client.dashboardToolbar }
      : {}),
    ...(client.streamingHint !== undefined
      ? { streamingHint: client.streamingHint }
      : {}),
    ...(client.workspaceView !== undefined
      ? { workspaceView: client.workspaceView }
      : {}),
    ...(client.workspaceMount !== undefined
      ? { workspaceMount: client.workspaceMount }
      : {}),
    ...(client.messageExtensions !== undefined
      ? { messageExtensions: client.messageExtensions }
      : {}),
    // 多语言覆盖层：纯数据，按「数据字段原样保留」规则透传（docs/i18n-plan.md §4.2）
    ...(client.messages !== undefined ? { messages: client.messages } : {}),
    ...(client.toolRenderers !== undefined
      ? { toolRenderers: client.toolRenderers }
      : {}),
    ...(client.approvalRules !== undefined
      ? {
          approvalRules: client.approvalRules.map((rule) => {
            // condition 函数不可序列化：投影语义为「该工具全部调用均需审批」
            const { condition: _condition, ...rest } = rule;
            void _condition;
            return rest;
          }),
        }
      : {}),
    ...(client.sidebarQuickActions !== undefined
      ? {
          sidebarQuickActions: client.sidebarQuickActions
            .filter(
              (action) => action.Component === undefined && action.onClick === undefined
            )
            .map((action) => {
              const { Component: _c, onClick: _o, ...rest } = action;
              void _c;
              void _o;
              return rest;
            }),
        }
      : {}),
  };

  return projection;
}
