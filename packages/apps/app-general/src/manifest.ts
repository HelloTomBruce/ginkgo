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
  // 声明工具的高级通用展示渲染器（L2 @ginkgolab/components 驱动）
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
