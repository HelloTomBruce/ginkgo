/**
 * @ginkgolab/diagram - 服务端全量出口
 *
 * 客户端安全子集（纯类型 / 预设 / 提示词 / 目录）从 `./types`、`./presets`、
 * `./prompts`、`./catalog` 独立出口——它们零 Node 依赖，可进客户端构建；
 * 本入口含 `node:*` 与子进程能力，禁止被客户端 bundle 引用。
 */

export * from "./types";
export * from "./catalog";
export { createDiagramTools, extractIcons, type CreateDiagramToolsOptions, type DiagramToolsPackage } from "./tools";
export { checkDiagramHealth, type DiagramHealth } from "./health";
export {
  resolveDiagramAssetRoot,
  listReferenceFiles,
  readReferenceFile,
  resetDiagramAssetRootCache,
} from "./assetResolver";
export {
  isPythonAvailable,
  resetPythonProbeCache,
  runExtractScript,
  assertWithinWorkspace,
  PythonUnavailableError,
  EXTRACT_SCRIPTS,
  type ExtractFormat,
  type RunExtractOptions,
} from "./pythonRunner";
export { verifyDiagramHtml, normalizedController } from "./checks/selfCheck";
export { checkGeometry } from "./validators/geometry";
export { exportSvgDocument, assertExportGate, hasDiagramStylesheet } from "./exporter/svg";
