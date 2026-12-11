/**
 * 跨源映射注册表（下沉后兼容出口）。
 *
 * 实现已下沉 L2 `@ginkgolab/datasources`（单一应用模型迁移 §4.1：跨源映射
 * 注册表读 config/cross-source-map.json + 源激活状态，语义归属是数据源能力
 * 而非 analytics 领域）。本文件只剩再导出——analytics 包内（server/index.ts、
 * crossSourceRoutes.ts、prompt.ts）与宿主薄壳的历史 import 路径不变，
 * Phase 3 收尾时消费方逐步改引 `@ginkgolab/datasources/crossSource` 后移除。
 */
export {
  CrossSourceRegistry,
  getDefaultCrossSourceRegistry,
  getCrossSourceMapPath,
  listCrossSourcePairs,
  listMappings,
  resolveCrossSourcePairs,
  getCrossSourceLinks,
  replaceMappings,
  reloadCrossSourceMap,
  validateMappings,
} from "@ginkgolab/datasources/crossSource";
export type {
  CrossSourcePair,
  CrossSourceLink,
  MappingEntry,
  MappingValidateResult,
} from "@ginkgolab/datasources/crossSource";
