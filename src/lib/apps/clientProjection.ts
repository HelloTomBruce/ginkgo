import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * 契约字段处置登记表（W6d，2026-12 评审）：**新增 AppClientContract 字段必须在这里
 * 表态**（satisfies 编译期强制），否则 TS 报错——替代"加字段忘了投影"的手工漏项
 * （messages 曾漏过一次）。
 *
 * 处置语义：
 *   - `data`     → 原样透传（纯数据，宿主纯数据驱动渲染）；
 *   - `derived`  → 由 buildClientProjection 里的专用逻辑生成（hasWorkspace 等
 *                  存在性归一字段，不能照抄）；
 *   - `drop`     → 投影丢弃（组件/函数不可序列化，或宿主暂不渲染）。
 */
const FIELD_DISPOSITION = {
  // ---- data：纯数据，原样保留 ----
  welcomeMessage: "data",
  appName: "data",
  appDescription: "data",
  appCategory: "data",
  presetQueries: "data",
  messages: "data",
  defaultSessionTitle: "data",
  defaultInteractionMode: "data",
  streamingHint: "data",
  workspaceTitle: "data",
  sidebarTabs: "data",
  workspaceMount: "data",
  messageExtensions: "data",
  toolRenderers: "data",
  // ---- derived：由专用逻辑生成（存在性归一 / 函数剥离）----
  hasWorkspace: "derived",
  hasInputAccessory: "derived",
  approvalRules: "derived", // 剥离 condition 函数后透传
  sidebarQuickActions: "derived", // 剥离 onClick/Component 后按宿主能力过滤
  // ---- drop：不可序列化或宿主暂不渲染 ----
  WorkspaceComponent: "drop",
  InputAccessoryComponent: "drop",
  settingsSections: "drop",
  uiSpecLibrary: "drop",
  MessageBlockExtension: "drop",
  resolvePresetQueries: "drop",
} as const satisfies Record<keyof AppClientContract, "data" | "derived" | "drop">;

/** 纯数据字段集合（由登记表派生，勿手工维护） */
const DATA_FIELDS = Object.entries(FIELD_DISPOSITION)
  .filter(([, disposition]) => disposition === "data")
  .map(([key]) => key as keyof AppClientContract);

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
 *   sidebarTabs/streamingHint 等）——宿主对这些字段的渲染是纯数据驱动；
 * - 组件引用剥离，并按存在性归一 hasWorkspace/hasInputAccessory（宿主渲染工作台
 *   面板要求组件存在，归一避免出现空转切换钮）；
 * - resolvePresetQueries 函数剥离——客户端回落静态 presetQueries（契约既定语义）；
 * - approvalRules 剥离 condition 函数——投影后的规则语义为「该工具全部调用均需
 *   人工审批」（声明式语义，client 端无函数执行能力）；
 * - sidebarQuickActions 剥离 onClick/Component——剥离后两者皆无的条目由宿主内置
 *   能力 key 解析，声明了 Component/onClick 的条目整体丢弃（宿主无法渲染）；
 * - settingsSections / uiSpecLibrary / MessageBlockExtension 整体丢弃——组件与
 *   运行时对象不可序列化，由 clientEntry 的 IIFE 经 clientRuntimeMerge 合并补齐。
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
  // 工作台兜底：宿主通用文件产物工作台（FilesWorkbenchPanel）始终可作为兜底
  // （v0.5 起 workspaceView 语义已移除，hasWorkspace 不再依赖应用自带组件）
  const filesViewFallback = true;

  // 纯数据字段：按登记表派生（新增 data 字段自动透传，无需改本函数）。
  // welcomeMessage/presetQueries 是契约必填，循环一定覆盖（在 DATA_FIELDS 里），
  // 断言类型用 Partial + 收口转正。
  const dataProjection: Partial<AppClientContract> = {};
  for (const key of DATA_FIELDS) {
    const value = client[key];
    if (value !== undefined) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (dataProjection as any)[key] = value;
    }
  }

  const projection = {
    ...dataProjection,
    welcomeMessage: dataProjection.welcomeMessage ?? "",
    presetQueries: dataProjection.presetQueries ?? [],

    hasWorkspace:
      Boolean(client.hasWorkspace) &&
      (hasWorkspaceComponent || filesViewFallback || hasClientEntry),
    hasInputAccessory:
      Boolean(client.hasInputAccessory) &&
      (hasInputAccessoryComponent || hasClientEntry),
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
