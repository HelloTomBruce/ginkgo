/**
 * @ginkgolab/datasources 子出口 `./session`（RFC T0.6 §1.1 契约一归属表，
 * TASK-104 登记）。应用消费数据源会话面的唯一入口：
 *
 * - `resolveSessionSources` / `createDatasourceCapability`：三态选择解析 +
 *   ctx.datasources capability 工厂（TASK-103 产物，F1.1/F1.2/F1.5）；
 * - `composeDatasourceTools`：组合面窄接口（F1.3——应用消费数据源的唯一
 *   组合出口；不暴露 manager 任何写面）；
 * - L0 契约类型自 `@ginkgolab/app-sdk` re-export（F1.7 归属：协议住 app-sdk，
 *   adapter 住本子出口，app-kit 零 datasources 职责——应用直接 import 本
 *   子出口，不经 app-kit 聚合）。
 *
 * 本文件零实现，只做聚合；运行时实现住同目录 compose.ts / resolveSessionSources.ts。
 */
export {
  createDatasourceCapability,
  resolveSessionSources,
  type SessionActiveSummary,
  type SessionSourceDescriptor,
  type SessionSourcesManager,
} from "./resolveSessionSources";
export {
  composeDatasourceTools,
  type ComposeDatasourceToolsOptions,
  type ComposeDatasourcesManager,
  type ComposedDatasourceTool,
  type ComposedDatasourceTools,
  type DatasourceToolDescriptor,
} from "./compose";

// L0 契约类型 re-export（类型面聚合：消费方 import 本子出口即可拿全契约词汇）
export type {
  DatasourceCapability,
  DatasourceDiagnosticCode,
  DatasourceSelection,
  DatasourceSelectionDiagnostic,
  DatasourceSessionResolution,
  DatasourceSourceSummary,
  DatasourceToolsComposition,
  SelectionResolutionMode,
} from "@ginkgolab/app-sdk";
