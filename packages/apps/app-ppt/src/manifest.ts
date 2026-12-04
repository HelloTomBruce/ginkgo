import type { AppClientContract } from "@ginkgolab/app-sdk";
import { PptWorkspace } from "./client/PptWorkspace";
import { pptManifest } from "./manifestMeta";
import { pptClientData } from "./clientContract";
import { pptLibrary } from "./client/pptLibrary";
import { StyleLibraryModal } from "./client/StyleLibraryModal";

export { pptManifest };

/**
 * app-ppt「演示工坊」完整客户端契约（工作台形态，宿主内置注册时使用）。
 * npm 安装形态的纯数据契约见 ./clientContract.ts 与 ./install.ts。
 */
export const pptClient: AppClientContract = {
  ...pptClientData,
  // 工作区视图语义：文件产物工作台（幻灯片只读投影）
  hasWorkspace: true,
  // UiSpec 组件库自持（与 analytics 同构）：底座渲染引擎通用，组件归应用维护
  dashboardLibrary: pptLibrary,
  // 工作台插槽：三件套清单 + HTML 放映投影（写操作走对话 → agent）
  WorkspaceComponent: PptWorkspace,
  // 侧边栏底部快捷入口：风格模板库预览与提示词一键带入
  sidebarQuickActions: [
    {
      key: "style-library",
      label: "风格模板",
      icon: "Palette",
      Component: StyleLibraryModal,
    },
  ],
};
