/**
 * 客户端组件入口（npm 安装形态，analytics/ppt/video clientRuntime 同构）。
 *
 * 宿主经 GET /api/apps/general/client-entry 下发本文件（构建为 IIFE，全局名
 * __GINKGO_PLUGIN__），浏览器加载后从全局注册表取回插槽组件，与 /api/apps
 * 的纯数据投影（install 定义的 clientContract）按 key 合并（runtime 覆盖 base）。
 *
 * WorkspaceComponent（ArtifactViewer 多维工作台壳：文件树 / Git 变更 / 终端 /
 * 浏览器切片）与 toolRenderers 的组件渲染器（diagram 预览/导出）是运行时组件，
 * 无法经 /api/apps 的 JSON 投影下发——必须随客户端 bundle 送达。
 * builtin 渲染器（diff/terminal）是数据面，在 ./clientContract.ts（本文件不重复）。
 */
import type { AppToolRendererSpec } from "@ginkgolab/app-sdk";
import { DiagramToolPreview } from "./client/DiagramToolPreview";
import { DiagramExportPreview } from "./client/DiagramExportPreview";

export { ArtifactViewer as WorkspaceComponent } from "./client/ArtifactViewer";

/** 工具渲染器**运行时面**：只含组件渲染器，按 toolName 与数据面合并、runtime 追加 */
export const toolRenderers: AppToolRendererSpec[] = [
  {
    // 图表自检通过后，直接在消息时间线内嵌沙箱预览（无需另开右侧工作台）
    toolName: "diagram_check",
    renderer: DiagramToolPreview,
    defaultOpen: true,
    title: "图表设计预览",
  },
  {
    // 导出产物（.png / .svg）直接在消息时间线内嵌展示
    toolName: "diagram_export",
    renderer: DiagramExportPreview,
    defaultOpen: true,
    title: "图表导出",
  },
];
