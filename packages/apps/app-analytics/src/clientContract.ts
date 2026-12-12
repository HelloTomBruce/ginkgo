import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * analytics 客户端契约的纯数据部分（不含组件与函数引用，服务端/安装入口安全）。
 *
 * 与 ./manifest.ts（完整客户端契约，含 WorkspaceComponent / dashboardLibrary /
 * sidebarQuickActions 弹层组件 / settingsSections 分区组件 / resolvePresetQueries
 * 运行期插槽）分离——npm 安装形态下本文件随 install 定义交付（`GET /api/apps`
 * 的 JSON 序列化投影可承载），组件与运行期插槽由 client-runtime IIFE
 * （manifest.clientEntry → __GINKGO_PLUGIN__）经 clientRuntimeMerge 合并
 * （app-ppt 同款双通道）。
 */
export const analyticsClientData: Pick<
  AppClientContract,
  | "welcomeMessage"
  | "defaultSessionTitle"
  | "presetQueries"
  | "defaultInteractionMode"
  | "workspaceView"
  | "workspaceTitle"
  | "hasWorkspace"
  | "hasInputAccessory"
  | "sidebarTabs"
  | "dashboardToolbar"
  | "messageExtensions"

  | "messages"> = {
  welcomeMessage:
    "你好！我是智能数据分析师。我可以连接你的数据库与数据源，通过自然语言生成指标看板、归因漏斗与业务复盘报告。请问你想分析什么？",
  defaultSessionTitle: "营销获客与商业分析会话",
  presetQueries: [
    { id: "explore-metrics", text: "分析近 30 天核心业务指标与异常波动", category: "探索分析" },
    { id: "channel-funnel", text: "按渠道复盘获客成本与转化漏斗", category: "获客转化" },
    { id: "delivery-load", text: "分析迭代交付进度与团队负载分布", category: "研发效能" },
  ],
  // 界面文案多语言覆盖层（i18n-plan §4）：messages[locale]?.[field] ?? 扁平字段
  messages: {
    "en-US": {
      welcomeMessage:
        "Hi! I'm your intelligent data analyst. I can connect to your databases and data sources, and generate metric dashboards, attribution funnels, and business review reports from natural language. What would you like to analyze?",
      defaultSessionTitle: "Marketing & Business Analysis Session",
      workspaceTitle: "Analytics Canvas",
      sidebarTabs: { dashboards: "Dashboards", presets: "Presets" },
      presetQueries: {
        "explore-metrics":
          "Analyze core business metrics and anomaly fluctuations over the last 30 days",
        "channel-funnel": "Review acquisition cost and conversion funnel by channel",
        "delivery-load": "Analyze iteration delivery progress and team load distribution",
      },
    },
  },
  hasWorkspace: true,
  workspaceView: "canvas",
  workspaceTitle: "数据分析画布",
  hasInputAccessory: true,
  defaultInteractionMode: "plan",
  sidebarTabs: [
    { key: "dashboards", label: "看板", icon: "LayoutGrid" },
    {
      key: "presets",
      label: "推荐",
      icon: "Compass",
      description: "一键带入分析模板（按方法卡生成）",
    },
  ],
  // 消息内看板工具条：三项操作全开（general 等其他应用未声明则不渲染操作按钮）
  dashboardToolbar: { title: "动态看板", pin: true, favorite: true, exportPdf: true },
  // 消息区扩展：patterns 与 prompt.ts 对模型输出话术的硬性要求同源维护
  messageExtensions: {
    planConfirm: {
      patterns: ["请确认以下分析方案", "澄清点说明", "分析思路确认"],
      label: "按此思路开始分析",
      actionPrompt:
        "请按上述已确认的分析思路开始执行，产出完整的分析报告与看板。",
    },
    completion: {
      title: "数据取数与分析计算已全部完成",
      buttonLabel: "立即生成报告与看板",
      actionPrompt:
        "数据取数与计算已全部完成。请立即基于上述结果，输出完整的 Markdown 深度分析报告以及 ```ginkgo 可视化动态看板代码块。",
    },
    toolSettledHint: "数据查询已完成，大模型正在组织分析洞察并构建视觉看板...",
  },
};
