/**
 * 会话数据源选择解析——契约一冻结点 F1.1/F1.2 的 L2 适配实现。
 *
 * 三态语义（RFC T0.6 §2.3 F1.1，逐字冻结）：
 * - undefined → 应用默认（首版口径 Q1.1 = 全部已配置且 enabled 的源）
 * - []        → 用户显式清空选择 → 无源（显式标记 explicit-none，不与 undefined 合并）
 * - 非空      → 仅返回已配置、enabled 且被选中的源
 *
 * 未知/停用 id 产出结构化诊断（F1.2），永不 throw、不静默丢弃：
 * - unknown-source  → id 未在任何已配置源中登记
 * - disabled-source → id 已配置但 enabled=false
 *
 * 归属与纪律：
 * - 协议类型住 L0 `@ginkgolab/app-sdk`（F1.7：app-sdk 协议 / datasources 适配 / app-kit 零职责）；
 * - 输入为窄接口（开放问题 Q1.2：manager 所有权未定案，不假设宿主单例，
 *   只取 resolveActive/list 的最小结构面；`DatasourceManager` 结构兼容该接口，
 *   见 manager.ts 同名方法）；
 * - activeSources 一律复用 `manager.resolveActive` 既有实现产出，本文件不做
 *   第二份 enabled 筛选——与现网三态消费语义（`Array.isArray` 判别法）同源；
 *   manager.ts:499 的 console.warn 路径随复用继续保留（F1.2：warn 可保留为日志）。
 * - 组合器 composeDatasourceTools 归 ./session/compose.ts（TASK-104），不在本卡。
 */
import type {
  DatasourceCapability,
  DatasourceSelection,
  DatasourceSelectionDiagnostic,
  DatasourceSessionResolution,
  DatasourceSourceSummary,
} from "@ginkgolab/app-sdk";

/**
 * 会话解析所需的窄 manager 面（`DatasourceManager` 的结构子集；
 * resolveActive/get/list 三者中仅取语义所需两项，避免引入写面/连接面）。
 */
export interface SessionSourcesManager {
  /** 既有三态筛选实现（manager.ts resolveActive）：undefined=全部启用源；非空=按选中序过滤 */
  resolveActive(ids: string[] | undefined): SessionActiveSummary[];
  /** 全量配置清单（含停用源），用于 unknown/disabled 诊断分型 */
  list(): SessionSourceDescriptor[];
}

/** `manager.resolveActive` 返回摘要的结构镜像（不 import ../manager，保持本文件零运行时依赖） */
export interface SessionActiveSummary {
  id: string;
  name: string;
  /** 与 manager.ActiveSourceSummary 一致；mcp 摘要走 ctx.activeSources 分型（F1.4），此处防御性过滤 */
  kind: "db" | "file" | "mcp";
  dbType?: string;
  tools: string[];
}

/** `manager.list()` 描述符的结构子集（含停用源，供诊断分型） */
export interface SessionSourceDescriptor {
  id: string;
  name: string;
  kind: "db" | "file";
  enabled: boolean;
  dbType?: string;
}

/**
 * 汇总 manager 摘要 → L0 契约摘要。kind=mcp 的条目不可能出现在
 * resolveActive 结果里（manager 配置源只有 db/file；MCP 摘要按 F1.4 走
 * `ctx.activeSources` 分型），此处过滤而非断言——解析器永不 throw（F1.2）。
 */
function toContractSummaries(
  summaries: SessionActiveSummary[]
): DatasourceSourceSummary[] {
  const out: DatasourceSourceSummary[] = [];
  for (const s of summaries) {
    if (s.kind !== "db" && s.kind !== "file") continue;
    out.push({
      id: s.id,
      name: s.name,
      kind: s.kind,
      dbType: s.dbType,
      tools: s.tools,
    });
  }
  return out;
}

/**
 * 三态解析（契约一核心语义）。纯同步、纯读面，永不 throw。
 *
 * @param manager 窄 manager 面（宿主 canonical 单例或应用自建实例皆可注入，Q1.2）
 * @param selection 会话级选择（三态：undefined / [] / 非空 id 数组）
 */
export function resolveSessionSources(
  manager: SessionSourcesManager,
  selection: DatasourceSelection
): DatasourceSessionResolution {
  // 三态一：undefined → 应用默认 = 全部已配置且 enabled 的源（F1.1 首版口径）
  if (selection === undefined) {
    return {
      activeSources: toContractSummaries(manager.resolveActive(undefined)),
      diagnostics: [],
      mode: "app-default",
    };
  }
  // 三态二：[] → 用户显式清空选择 → 无源（显式标记，禁止 truthy 合并）
  if (selection.length === 0) {
    return { activeSources: [], diagnostics: [], mode: "explicit-none" };
  }
  // 三态三：非空 → 仅已配置且 enabled 的选中源；未知/停用 id 结构化诊断
  const configured = new Map<string, SessionSourceDescriptor>(
    manager.list().map((d) => [d.id, d])
  );
  const diagnostics: DatasourceSelectionDiagnostic[] = [];
  for (const id of selection) {
    const descriptor = configured.get(id);
    if (!descriptor) {
      diagnostics.push({
        id,
        code: "unknown-source",
        message: `会话选择的数据源 id 未在当前配置中登记: ${id}`,
      });
    } else if (!descriptor.enabled) {
      diagnostics.push({
        id,
        code: "disabled-source",
        message: `会话选择的数据源已停用（enabled=false）: ${id}`,
      });
    }
  }
  return {
    activeSources: toContractSummaries(manager.resolveActive(selection)),
    diagnostics,
    mode: "filtered",
  };
}

/**
 * 由窄 manager 面组装 L0 `DatasourceCapability`（契约一 §2.2 接口）。
 * 宿主注入通道（F1.5 注入门 `datasources.read`）与 TASK-104 组合器的取数底座。
 */
export function createDatasourceCapability(
  manager: SessionSourcesManager
): DatasourceCapability {
  return {
    resolveSessionSources: (selection) => resolveSessionSources(manager, selection),
  };
}
