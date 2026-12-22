import type { AppClientContract, AppClientData } from "@ginkgolab/app-sdk";

/**
 * general 客户端契约的纯数据部分（不含组件与函数引用，服务端/安装入口安全）。
 *
 * D1 投影建模：数据面权威类型是 L0 的 `AppClientData`（不再手写全字段 Pick——
 * 新增数据字段由协议白名单编译期强制）；本类型在此之上仅附加 general 特有的
 * 两个**应用级可序列化**字段：sidebarTabs（本应用 spec 无组件）与 toolRenderers
 * （仅 builtin 字面量条目，组件渲染器在 ./clientRuntime.ts 运行时面）。
 * DataSpec 化（sidebarTabs 剥组件的键控双列表）留给 ABI-2 候选（remediation §10）。
 *
 * 与 ./manifest.ts（完整客户端契约，运行时面：WorkspaceComponent / 组件渲染器）
 * 分离——npm 安装形态下本文件随 install 定义交付（`GET /api/apps` 的 JSON 序列化
 * 投影可承载），组件类字段由宿主通用文件产物工作台（FilesWorkbenchPanel）兜底，
 * client-runtime IIFE 通道接入后与运行期组件合并（app-ppt 同款双通道）。
 */
export const generalClientData: AppClientData &
  Pick<AppClientContract, "sidebarTabs" | "toolRenderers"> = {
  welcomeMessage:
    "你好！我是通用智能助手。我可以协助你编写代码、撰写方案、自动化浏览与操作网页、解答技术与业务问题。有什么我可以帮你的？",
  presetQueries: [
    { id: "code-refactor", text: "帮我审查并重构一段代码，提升可维护性", category: "代码工程" },
    { id: "arch-outline", text: "撰写一份软件系统架构设计方案提纲", category: "方案写作" },
    { id: "browse-hn", text: "打开 Hacker News (https://news.ycombinator.com) 浏览首页并总结今日排名前三的技术热点", category: "网页浏览" },
    { id: "explain-2pc-tcc", text: "解释分布式事务中 2PC 与 TCC 的核心差异", category: "技术问答" },
  ],
  // 界面文案多语言覆盖层（i18n-plan §4）：messages[locale]?.[field] ?? 扁平字段
  messages: {
    "en-US": {
      welcomeMessage:
        "Hi! I'm your general-purpose assistant. I can help you write code, draft documents, automate and operate web pages, and answer technical or business questions. How can I help?",
      workspaceTitle: "Workspace Artifacts",
      sidebarTabs: { presets: "Presets" },
      presetQueries: {
        "code-refactor": "Review and refactor a piece of code for better maintainability",
        "arch-outline": "Draft an outline of a software system architecture proposal",
        "browse-hn":
          "Open Hacker News (https://news.ycombinator.com), browse the front page, and summarize today's top 3 tech stories",
        "explain-2pc-tcc":
          "Explain the core differences between 2PC and TCC in distributed transactions",
      },
      // i18n 试点（评审 D1）：宿主渲染的消息区扩展文案随界面语言覆盖
      messageExtensions: {
        planConfirm: {
          label: "Confirm plan & start building",
          actionPrompt:
            "The plan is confirmed. Follow the approved plan strictly to build the code and deliverables.",
        },
        toolSettledHint:
          "Sandbox file operations and commands are done; the model is composing the response...",
      },
    },
  },
  // 声明通用助手的工作区插槽（组件侧由宿主 FilesWorkbenchPanel 兜底）
  hasWorkspace: true,
  // 支持挂载本地文件夹为会话工作区（侧栏「选择文件夹」按钮）
  workspaceMount: true,
  workspaceTitle: "工作区产物",
  hasInputAccessory: false,
  defaultInteractionMode: "plan",
  sidebarTabs: [
    {
      key: "presets",
      label: "推荐",
      icon: "Compass",
      description: "常用指令与探索场景",
    },
  ],
  // 工具渲染器**数据面**：内置渲染器（builtin 字面量，可 JSON 投影）随安装/种子
  // 形态直接生效；组件渲染器（diagram 预览/导出）是运行时面，见 ./clientRuntime.ts
  // （IIFE 通道，按 toolName 合并、runtime 追加）。修复历史缺口：此前 install
  // 形态连 builtin 元数据都拿不到（渲染降级为宿主通用卡片）。
  toolRenderers: [
    {
      toolName: "edit_file",
      renderer: "diff",
      defaultOpen: true,
      title: "代码变更审阅",
    },
    {
      toolName: "write_file",
      renderer: "diff",
      defaultOpen: true,
      title: "文件变更",
    },
    {
      toolName: "run_command",
      renderer: "terminal",
      defaultOpen: false,
    },
  ],
  // 人机协同审批（Human-in-the-Loop）：**可序列化声明**，workspace 与安装/种子
  // 形态共用同一份（argsMatch = condition 的数据化等价物，见 app-sdk 类型注释）。
  // 语义：命中高危终端命令模式时拦截，等用户批准再执行。
  approvalRules: [
    {
      toolName: "run_command",
      riskLevel: "danger",
      title: "高危终端命令审批",
      argsMatch: {
        field: "command",
        pattern: "\\brm\\s+-[rf]{1,2}\\b|\\bgit\\s+reset\\s+--hard\\b|\\bgit\\s+clean\\b|\\bkill\\b",
        flags: "i",
      },
      defaultRejectFeedback:
        "用户拒绝执行该高危终端命令，请尝试使用更安全或非破坏性的替代方案。",
    },
  ],
  // 消息流扩展：Plan 规划模式快捷确认与工具执行过渡。
  // patterns 属输出语言轴（评审 i18n D1）：默认中文短语 + en-US 输出覆盖
  // （patternsByOutputLocale 由宿主在匹配点按当前输出语言解析）；en 短语与
  // prompt.ts 的输出语言指令配套（模型被要求以对应短语收尾规划）。
  messageExtensions: {
    planConfirm: {
      // 锚点必须是「征询式短语」（模型请求确认的固定话术）：禁止「请确认」「确认方案」
      // 等通用短语——Plan 模式开场白复述模式说明时会命中，造成没有任何规划也渲染
      // 确认按钮（2026-12-22 dev 实测）。与 prompt.ts plan 段的收尾征询句要求同源。
      patterns: ["是否按此方案", "若认可上述方案"],
      patternsByOutputLocale: {
        "en-US": ["If you approve this plan", "please confirm the plan"],
      },
      label: "确认方案并开始构建",
      actionPrompt: "方案已确认，请严格按照上述规划执行落地构建代码与产物。",
    },
    toolSettledHint: "沙箱文件读写与命令执行已完成，大模型正在组织代码与方案输出...",
  },
};
