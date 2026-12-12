import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * ppt 客户端契约的纯数据部分（不含组件引用，服务端/安装入口安全）。
 * 完整客户端运行期组件（WorkspaceComponent、dashboardLibrary 等）由
 * ./clientRuntime.ts 打包为 IIFE（manifest.clientEntry），浏览器运行时通过
 * GET /api/apps/ppt/client-entry 加载并与本纯数据投影合并。
 */
export const pptClientData: Pick<
  AppClientContract,
  | "welcomeMessage"
  | "presetQueries"
  | "defaultInteractionMode"
  | "workspaceView"
  | "workspaceMount"
  | "workspaceTitle"
  | "hasInputAccessory"
  | "sidebarTabs"
  | "dashboardToolbar"
  | "messageExtensions"
  | "toolRenderers"
  | "messages"
> = {
  welcomeMessage:
    "你好！我是演示工坊。告诉我你的演示场景与受众，我会先规划叙事大纲，你确认后我再逐页设计，最终交付可在 PowerPoint / WPS 中打开继续编辑的 .pptx 文件（附可放映的网页版）。",
  presetQueries: [
    {
      id: "launch-deck",
      text: "为新产品发布做一份 15 分钟的发布会演示，先给我叙事大纲",
      category: "发布演示",
    },
    {
      id: "course-deck",
      text: "把这份课程讲义整理成 20 页教学课件，每页附演讲者备注",
      category: "课程课件",
    },
    {
      id: "weekly-brief",
      text: "基于本周项目进展生成一份向管理层汇报的 8 页简报",
      category: "工作汇报",
    },
    {
      id: "tech-share",
      text: "把这份技术方案文档改造成对内分享幻灯片，突出架构与权衡",
      category: "技术分享",
    },
  ],
  // 界面文案多语言覆盖层（i18n-plan §4）：messages[locale]?.[field] ?? 扁平字段
  messages: {
    "en-US": {
      welcomeMessage:
        "Hi! I'm the Presentation Studio. Tell me about your presentation scenario and audience — I'll draft a narrative outline first, then design page by page after your confirmation, and deliver a .pptx file you can keep editing in PowerPoint / WPS (plus a presentable web version).",
      workspaceTitle: "Slide Artifacts",
      sidebarTabs: { presets: "Presets" },
      presetQueries: {
        "launch-deck":
          "Create a 15-minute launch presentation for a new product — start with the narrative outline",
        "course-deck":
          "Turn this course handout into a 20-page teaching deck with speaker notes on every page",
        "weekly-brief":
          "Generate an 8-page briefing for management based on this week's project progress",
        "tech-share":
          "Turn this technical proposal document into an internal sharing deck, highlighting the architecture and trade-offs",
      },
    },
  },
  // 先出叙事大纲，确认后再逐页设计（platform plan → execute 节奏）
  defaultInteractionMode: "plan",
  workspaceView: "files",
  // 支持挂载本地文件夹为会话工作区（侧栏「选择文件夹」按钮）
  workspaceMount: true,
  workspaceTitle: "幻灯片产物",
  hasInputAccessory: false,
  sidebarTabs: [
    {
      key: "presets",
      label: "推荐",
      icon: "Compass",
      description: "演示场景与方法卡",
    },
  ],
  // UiSpec 区块标题（agent 输出的版式预览 DSL 在对话内渲染为组件；组件库见 manifest.dashboardLibrary）
  dashboardToolbar: { title: "版式预览" },
  // 消息流扩展：Plan 轮产出叙事大纲后的快捷确认（patterns 与 prompt plan 段收尾话术同源）
  messageExtensions: {
    planConfirm: {
      patterns: ["请确认大纲", "若认可上述叙事结构", "大纲已就绪，请确认"],
      label: "确认大纲并开始逐页设计",
      actionPrompt:
        "大纲已确认。请按 spec-first 流程先写 spec 草稿：meta + style + 方案中拟定的 deck 级 palette/typeScale + layouts（3-5 个版式模板，元素内容字段带 slot 标记）+ 每版式一页 layout:template 占位页；随后调用 compile_deck，把返回的 previewDsl 原样粘贴到回复请我确认版式；我确认版式后再逐页填充并编译终稿。",
    },
  },
  // 工具调用高级渲染（纯数据配置，安装形态与内置形态共享）：spec 页级修订走 diff 审阅
  toolRenderers: [
    {
      toolName: "write_file",
      renderer: "diff",
      defaultOpen: true,
      title: "幻灯片写入",
    },
    {
      toolName: "edit_file",
      renderer: "diff",
      defaultOpen: true,
      title: "spec 页级修订",
    },
  ],
};
