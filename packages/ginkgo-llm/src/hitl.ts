/**
 * @deprecated 已升级为交互卡机制（InteractionSpec，docs/interaction-spec-plan.md）。
 * 本文件保留为过渡 shim：旧 import 路径（./hitl）继续可用，指向
 * ./interaction 的 createInteractionTool。旧 purpose/instruction 入参形态
 * 不再受支持——消费方请迁移到 createInteractionTool（新入参 title/kind/controls）。
 * 过渡期满（宿主 InteractionCard 落地后）删除本文件。
 */
export { createInteractionTool as createHumanInputTool } from "./interaction";
export type { InteractionToolDeps as HumanInputToolDeps } from "./interaction";
