import type { AppDeliverableContract } from "@ginkgolab/app-sdk";

/**
 * 演示工坊的交付物契约（纯数据，同构）：
 * finish_task 终态语义绑定「spec 已编译、html+pptx 已落盘」——证据标记取编译器
 * 收尾时报告的产物路径片段（decks/ 与 .pptx），与 prompt 修订纪律同源。
 * 静态定义（src/index.ts）与 npm 安装入口（src/install.ts）共用本契约。
 */
export const pptDeliverable: AppDeliverableContract = {
  toolDescription:
    "显式宣告演示文稿任务已达成终态并闭环。当叙事大纲已确认、slide-spec 已写入沙箱、" +
    "且 compile_deck 编译成功产出 .pptx 与网页版后调用。调用此工具表示本轮演示任务全部结束，无需再做其他操作。",
  rejectReason:
    "尚未产出幻灯片交付物（spec 未写入或未编译出 .pptx），不能宣告 completed。" +
    "请先完成 slide-spec 并调用 compile_deck 编译；若确属信息缺失或遇到阻塞，请改用 status=insufficient_data 或 status=blocked。",
  wrapUpWithArtifact:
    "演示文稿已确认闭环。若幻灯片产物（.pptx 与网页版）已编译落盘，严禁重复输出 spec 或重新编译，" +
    "直接输出一句简要闭环致辞：指明产物路径（decks/ 下的 .pptx 为主交付物，可在 PowerPoint / WPS 中继续编辑）与页数即可自然结束。",
  wrapUpPlainText: "任务已确认闭环。请直接自然结束当前回复，无需重复输出。",
  evidenceMarkers: ["decks/", ".pptx"],
};
