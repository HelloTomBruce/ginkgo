import type { AppClientContract } from "@ginkgolab/app-sdk";

/**
 * 客户端契约（纯数据，服务端安全）：GET /api/apps 投影可序列化。
 * - `hasWorkspace` 是纯数据（随契约投影），dev 源码通道与 npm 安装形态共用——
 *   否则 dev 浏览器只注册 index 定义时会漏掉工作台入口；
 * - 工作台组件（VideoWorkspace）与方案卡组件库（videoLibrary）经 clientEntry
 *   IIFE 送达（TASK-043），dev 源码通道由 index.ts 直接挂载；
 *   未就绪时回落宿主通用文件产物工作台。
 */
export const videoClientData: AppClientContract = {
  // 围栏块流式提示：video 的 ginkgo 围栏内容是方案卡（非数据看板）
  streamingHint: "正在流式输出方案卡与风格板…",
  welcomeMessage:
    "你好！我是视频创作工坊助手。我按「方案卡 → 风格帧 → 关键帧故事板 → 渲染」的预览阶梯与你协作：先用三条故事线和风格板对齐方向（挑选即修订，确认才制作），再逐级出图确认，最后确定性渲染 MP4。你想做一条什么视频？",
  presetQueries: [
    {
      id: "launch-teaser",
      text: "做一条 10 秒的产品 launch 片：开场钩子、三个功能点、结尾 logo 定版",
      category: "产品发布",
    },
    {
      id: "data-animation",
      text: "把这份 CSV 的核心数字做成一条数据动画短片",
      category: "数据动画",
    },
    {
      id: "style-explore",
      text: "给我三条不同叙事方向的故事线和风格板，我先挑方向",
      category: "风格探索",
    },
  ],
  hasWorkspace: true,
  workspaceView: "files",
  workspaceMount: true,
  // 界面文案多语言覆盖层（i18n-plan §4）：messages[locale]?.[field] ?? 扁平字段
  messages: {
    "en-US": {
      welcomeMessage:
        "Hi! I'm the Video Studio assistant. We collaborate through a preview ladder — concept cards, style frames, keyframe storyboard, then render: first align on three storylines and style frames (picking is revising; only confirmation starts production), then confirm level by level, and finally deterministically render the MP4. What video would you like to make?",
      streamingHint: "Streaming concept cards and style frames…",
      presetQueries: {
        "launch-teaser":
          "Make a 10-second product launch teaser: opening hook, three feature beats, and a closing logo lockup",
        "data-animation": "Turn the key numbers in this CSV into a short data animation",
        "style-explore":
          "Give me three storylines and style frames in different narrative directions to pick from",
      },
    },
  },
  defaultInteractionMode: "plan",
  /**
   * 看板区块声明：方案卡经 ```ginkgo 围栏渲染时套宿主看板外壳——
   * 标题必须声明为视频域文案，否则吃到宿主兜底「动态看板」（analytics 语境泄漏）。
   * pin/favorite/exportPdf 不启用：方案卡不是看板收藏/画布协同的对象。
   */
  dashboardToolbar: { title: "方案卡" },
  messageExtensions: {
    planConfirm: {
      patterns: [
        "请确认",
        "确认方案",
        "方案已就绪",
        "故事线已就绪",
        "风格确认",
        "确认这个故事线和风格",
      ],
      label: "确认方案并开始制作",
      actionPrompt:
        "方案已确认：请按选定故事线与风格板搭建 HyperFrames 工程——先出风格帧（L1b）定 look，经确认后展开全部场景，check 全绿后出关键帧故事板，最后渲染正片。",
    },
    toolSettledHint: "工程文件已就绪，正在组织方案卡与下一步预览建议……",
  },
};
