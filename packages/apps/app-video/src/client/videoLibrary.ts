import { createLibrary } from "@openuidev/react-lang";
import { RootComponent } from "@ginkgolab/components/layout/Root";
import { StorylineCardDef } from "./StorylineCard";
import { StyleBoardCardDef } from "./StyleBoardCard";

/**
 * video 自持 UiSpec 组件库（与 pptLibrary 同构：dashboardLibrary 通道注入）。
 *
 * 底座通用能力（UiSpecRenderer 渲染引擎）在 L2 ginkgo-components；
 * 方案卡归应用维护——plan 档模型输出 ```ginkgo 围栏 DSL（调用语法见 prompt
 * 方案前置段），宿主提取后交本库解析渲染。须含 Root（解析不出根节点 = 整段失效）。
 */
export const videoLibrary = createLibrary({
  components: [RootComponent, StorylineCardDef, StyleBoardCardDef],
  root: "Root",
});
