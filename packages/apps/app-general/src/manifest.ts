import type { AppClientContract } from "@ginkgolab/app-sdk";
import { ArtifactViewer } from "./client/ArtifactViewer";
import { DiagramToolPreview } from "./client/DiagramToolPreview";
import { DiagramExportPreview } from "./client/DiagramExportPreview";

// manifest 与客户端契约的纯数据部分收敛到服务端安全文件（单一事实来源）：
// manifestMeta / clientContract 同时被本文件（workspace 完整形态）与
// ./install.ts（npm 安装形态）消费，防止双份声明漂移。
export { generalManifest } from "./manifestMeta";
import { generalClientData } from "./clientContract";

export const generalClient: AppClientContract = {
  ...generalClientData,
  WorkspaceComponent: ArtifactViewer,
  // 工具渲染器：builtin 数据面（diff/terminal）已在 generalClientData；
  // 此处只追加组件渲染器运行时面（与 install 形态的 IIFE 通道同一批条目）
  toolRenderers: [
    ...(generalClientData.toolRenderers ?? []),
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
  ],
};
