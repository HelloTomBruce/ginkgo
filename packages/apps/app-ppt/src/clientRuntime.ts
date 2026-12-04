/**
 * 客户端组件入口（npm 安装形态）。
 *
 * 宿主经 GET /api/apps/ppt/client-entry 下发本文件（构建为 IIFE，全局名
 * __GINKGO_PLUGIN__），浏览器加载后从全局取回这些插槽组件。
 *
 * 与内置形态（src/index.ts）的差异：这里只导出**客户端插槽组件与组件库**，
 * 不含 manifest / server 契约——那些走服务端定义。
 *
 * dashboardLibrary：UiSpec 渲染引擎（底座通用能力）消费的组件库实例。
 * 它是运行时对象（含函数），无法经 /api/apps 的 JSON 投影下发——第三方
 * 应用的自持组件库必须随客户端 bundle 一起送达（与 WorkspaceComponent 同通道）。
 */
import type { AppSidebarQuickActionSpec } from "@ginkgolab/app-sdk";
import { StyleLibraryModal } from "./client/StyleLibraryModal";

export { PptWorkspace as WorkspaceComponent } from "./client/PptWorkspace";
export { pptLibrary as dashboardLibrary } from "./client/pptLibrary";

export const sidebarQuickActions: AppSidebarQuickActionSpec[] = [
  {
    key: "style-library",
    label: "风格模板",
    icon: "Palette",
    Component: StyleLibraryModal,
  },
];
