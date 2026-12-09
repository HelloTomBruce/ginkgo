import type { AppDeliverableContract } from "@ginkgolab/app-sdk";

/**
 * 视频创作工坊的交付物契约（纯数据，同构）：finish_task 终态语义分阶段——
 * build 档绑定「check 全绿 + renders/ 下 MP4 已落盘」；plan 档的方案卡
 * （```ginkgo 围栏 StorylineCard / StyleBoardCard）经 planModeMarkers 放行，
 * 不会误触证据标记。
 * 静态定义（src/index.ts）与 npm 安装入口（src/install.ts）共用本契约。
 */
export const videoDeliverable: AppDeliverableContract = {
  toolDescription:
    "显式宣告视频任务已达成终态并闭环。当选定故事线与风格已确认、工程 check 全绿、" +
    "且 render 成功产出 MP4（renders/ 目录）后调用。调用此工具表示本轮视频任务全部结束，无需再做其他操作。",
  rejectReason:
    "尚未产出视频交付物（renders/ 下无 .mp4），不能宣告 completed。" +
    "请先完成工程搭建并通过 check、经用户确认后调用 render 渲染；" +
    "若确属信息缺失或遇到阻塞，请改用 status=insufficient_data 或 status=blocked。",
  wrapUpWithArtifact:
    "视频已确认闭环。若 MP4 已渲染落盘，严禁重复渲染或重跑 check，" +
    "直接输出一句简要闭环致辞：指明产物路径（renders/ 下的 .mp4）与时长即可自然结束；" +
    "如需继续改稿，提示用户可直接修改变量或场景后重渲染。",
  wrapUpPlainText: "任务已确认闭环。请直接自然结束当前回复，无需重复输出。",
  evidenceMarkers: ["renders/", ".mp4"],
  planModeMarkers: ["PlanReviewCard", "StorylineCard", "StyleBoardCard"],
};
