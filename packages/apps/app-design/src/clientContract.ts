import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * design 客户端契约的纯数据部分（不含组件与函数引用，服务端/安装入口安全）。
 *
 * 与 ./manifest.ts（完整客户端契约，仅多出 WorkspaceComponent 组件引用）分离——
 * npm 安装形态下本文件随 install 定义交付（`GET /api/apps`
 * 的 JSON 序列化投影可承载），工作台由宿主通用文件产物工作台
 * （FilesWorkbenchPanel）兜底（app-ppt 同款双通道语义）。
 */
export const designClientData: Pick<
  AppClientContract,
  | "welcomeMessage"
  | "presetQueries"
  | "defaultInteractionMode"
  | "workspaceView"
  | "workspaceMount"
  | "workspaceTitle"
  | "hasWorkspace"
  | "hasInputAccessory"
  | "sidebarTabs"
  | "toolRenderers"
  | "messageExtensions"
  | "approvalRules"

  | "messages"> = {
  welcomeMessage:
    "你好！我是体验设计工坊（Design Studio）助手。我可以为你创建交互式视觉画板（支持桌面/平板/移动端多视口）、建立与管理 Design System Token，并审计前端样式合规度。你想设计点什么？",
  presetQueries: [
    { id: "obs-dashboard", text: "帮我设计一套 SaaS 云原生可观测平台的监控大屏，包含核心 KPI 与实时告警", category: "视觉画板" },
    { id: "dark-tokens", text: "为暗黑科技风设计一套完整的全局 Design Tokens（主色、辅助色、状态色与字阶）", category: "设计系统" },
    { id: "audit-hardcoded", text: "扫描当前前端工作区代码，审查是否存在硬编码色值并输出 Audit 报告", category: "代码审查" },
  ],
  // 界面文案多语言覆盖层（i18n-plan §4）：messages[locale]?.[field] ?? 扁平字段
  messages: {
    "en-US": {
      welcomeMessage:
        "Hi! I'm the Design Studio assistant. I can create interactive visual canvases (desktop / tablet / mobile viewports), build and manage Design System tokens, and audit frontend style compliance. What would you like to design?",
      workspaceTitle: "Design Workbench",
      sidebarTabs: { presets: "Presets" },
      presetQueries: {
        "obs-dashboard":
          "Design a monitoring dashboard for a SaaS cloud-native observability platform, with core KPIs and real-time alerts",
        "dark-tokens":
          "Design a complete set of global Design Tokens for a dark tech aesthetic (primary, secondary, status colors, and type scale)",
        "audit-hardcoded":
          "Scan the current frontend workspace code, check for hardcoded color values, and output an audit report",
      },
    },
  },
  hasWorkspace: true,
  workspaceView: "files",
  workspaceMount: true,
  workspaceTitle: "设计工作台",
  hasInputAccessory: false,
  defaultInteractionMode: "plan",
  sidebarTabs: [
    {
      key: "presets",
      label: "推荐",
      icon: "Compass",
      description: "设计灵感与常用场景",
    },
  ],
  toolRenderers: [
    {
      toolName: "edit_file",
      renderer: "diff",
      defaultOpen: true,
      title: "画板代码修改",
    },
    {
      toolName: "write_file",
      renderer: "diff",
      defaultOpen: true,
      title: "画板代码生成",
    },
  ],
  // 人机协同审批（HITL）：**可序列化声明**，workspace 与安装/种子形态共用一份
  // （原 condition 函数在安装形态会被投影剥离 → 审批静默失效）。
  approvalRules: [
    {
      toolName: "write_file",
      riskLevel: "warning",
      title: "设计规范全局文件写入",
      argsMatch: { field: "path", pattern: "design-system\\.json|canvas\\.json" },
      defaultRejectFeedback:
        "用户拒绝直接覆盖全局设计系统或画板结构，请重新确认配置方案。",
    },
  ],
  messageExtensions: {
    planConfirm: {
      patterns: ["请确认", "是否按此方案", "确认方案", "设计方案已就绪", "认可上述设计规划"],
      label: "确认设计方案并开始构建",
      actionPrompt: "设计方案已确认，请严格按照上述规划执行落地并生成视觉画板与规范文件。",
    },
    toolSettledHint: "画板文件与服务调度已完成，大模型正在组织设计说明与呈现指引...",
  },
};
