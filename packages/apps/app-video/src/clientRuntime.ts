/**
 * 客户端组件入口（npm 安装形态，app-ppt clientRuntime 同构）。
 *
 * 宿主经 GET /api/apps/video/client-entry 下发本文件（构建为 IIFE，全局名
 * __GINKGO_PLUGIN__），浏览器加载后从全局注册表取回插槽组件。
 *
 * dashboardLibrary（videoLibrary：Root + StorylineCard + StyleBoardCard）与
 * WorkspaceComponent（VideoWorkspace）是运行时对象/组件，无法经 /api/apps
 * 的 JSON 投影下发——必须随客户端 bundle 送达。
 */
export { VideoWorkspace as WorkspaceComponent } from "./client/VideoWorkspace";
export { videoLibrary as dashboardLibrary } from "./client/videoLibrary";
