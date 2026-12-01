/**
 * 客户端组件入口（npm 安装形态）。
 *
 * 宿主经 GET /api/apps/ppt/client-entry 下发本文件（构建为 IIFE，全局名
 * __GINKGO_PLUGIN__），浏览器加载后从全局取回这些插槽组件。
 *
 * 与内置形态（src/index.ts）的差异：这里只导出**客户端插槽组件**，
 * 不含 manifest / server 契约——那些走服务端定义。
 */
export { PptWorkspace as WorkspaceComponent } from "./client/PptWorkspace";
