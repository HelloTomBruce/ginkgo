/**
 * 客户端组件入口（npm 安装形态，analytics/ppt/video clientRuntime 同构）。
 *
 * 宿主经 GET /api/apps/general/client-entry 下发本文件（构建为 IIFE，全局名
 * __GINKGO_PLUGIN__），浏览器加载后从全局注册表取回插槽组件，与 /api/apps
 * 的纯数据投影（install 定义的 clientContract）按 key 合并（runtime 覆盖 base）。
 *
 * WorkspaceComponent（ArtifactViewer 多维工作台壳：文件树 / Git 变更 / 终端 /
 * 浏览器切片）与 toolRenderers（diff / terminal / diagram 预览渲染器）是
 * 运行时组件，无法经 /api/apps 的 JSON 投影下发——必须随客户端 bundle 送达。
 */
export { ArtifactViewer as WorkspaceComponent } from "./client/ArtifactViewer";
