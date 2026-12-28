import type { DatasourceManager, DatasourceToolBinding } from "../manager";
import { QueryCacheManager } from "./queryCache";
import type {
  CatalogOverviewItem,
  ExecuteQueryArgs,
  QueryGatewayConfig,
  QueryResultWithMeta,
  TableDetailResource,
} from "./types";

/** 表名标识符白名单：允许 表 / 库.表 两段形态，杜绝经表名插值注入 */
const TABLE_IDENTIFIER_RE = /^[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)*$/;

interface GatewayQueryPayload {
  rows: Record<string, unknown>[];
  rowCount: number;
}

/**
 * 统一数据源查询网关与路由器：
 * - executeQuery / describeTableResource 样本行全部经 manager 统一执行器
 *   （ReadOnlyQueryExecutor，F2.1 单执行器）——purpose 分别为 gateway-query /
 *   sample（RFC T0.6 §3.4 链 2 / 链 5）；
 * - 提供两阶段 Schema 懒加载资源接口。
 *
 * TASK-109 迁移说明：已移除「共享守卫管线 + 管线后 raw callTool」双段链；
 * 网关不再自建守卫/缓存/EXPLAIN 逻辑，全部由编排层 exactly-once 承载
 * （词法断言、缓存、EXPLAIN 预检、行上限、字节预算、超时/取消）。
 * ExecuteQueryArgs 上的 skipCache/bypassExplain/cacheTtlMs 为历史 REST 面
 * 遗留字段：现按 F2.5「策略只能来自装配/配置代码」忽略不生效（purpose 默认
 * policy 唯一裁决）；类型字段待 types.ts 契约修订时移除。
 */
export class QueryGateway {
  private cache: QueryCacheManager<GatewayQueryPayload>;
  private manager: DatasourceManager;
  private config: QueryGatewayConfig;

  constructor(
    manager: DatasourceManager,
    config?: QueryGatewayConfig,
    /** 共享缓存实例：与 manager 工具绑定同一实例，保证失效一致性 */
    sharedCache?: QueryCacheManager<unknown>
  ) {
    this.manager = manager;
    this.config = config ?? {};
    // F2.4 单实例不变量：缓存唯一 owner 是 manager。显式 sharedCache 优先；
    // 其次从 manager 取同一实例（直接构造网关的场景——invalidate 必须打在
    // 真实缓存上）；仅当 manager 不暴露缓存时才兜底自建（自建实例与执行链
    // 隔离，只服务于网关自身的 invalidate 语义，不承载查询缓存读写）。
    this.cache = (sharedCache ??
      manager.getQueryCache?.() ??
      new QueryCacheManager({
        maxEntries: config?.maxCacheEntries,
        defaultTtlMs: config?.defaultCacheTtlMs,
      })) as QueryCacheManager<GatewayQueryPayload>;
  }

  /**
   * 按数据源 ID 与工具原名检索已绑定的工具调用契约
   */
  async getTool(
    sourceId: string,
    toolName: string
  ): Promise<DatasourceToolBinding | undefined> {
    const conf = this.manager.get(sourceId);
    if (!conf || conf.enabled === false) return undefined;
    const tools = await this.manager.tools(conf);
    return tools.find(
      (t) => t.originalName === toolName || t.name === `${sourceId}_${toolName}`
    );
  }

  /**
   * 核心方法：执行 SQL 查询（经统一执行器，purpose=gateway-query）
   */
  async executeQuery(args: ExecuteQueryArgs): Promise<QueryResultWithMeta> {
    // skipCache/bypassExplain/cacheTtlMs：F2.5 下不再生效（见类注释），不透传
    const { sourceId, sql, params } = args;
    const startTime = Date.now();

    const conf = this.manager.get(sourceId);
    if (!conf || conf.enabled === false) {
      throw new Error(`数据源 [${sourceId}] 未就绪或未启用`);
    }

    const report = await this.manager.executeWithPurpose(
      sourceId,
      "gateway-query",
      { sql, params }
    );

    return {
      rows: report.rows,
      rowCount: report.rowCount,
      cacheHit: report.cacheHit,
      cachedAt: report.cachedAt,
      durationMs: Date.now() - startTime,
      explainReport: report.explainReport,
    };
  }

  /**
   * 两阶段发现第一阶段：获取全量数据源及其表名概览（不含详细字段，防上下文撑爆）
   */
  async listCatalogs(): Promise<CatalogOverviewItem[]> {
    const list = this.manager.list().filter((c) => c.enabled !== false);
    const results: CatalogOverviewItem[] = [];

    for (const item of list) {
      const listTool = await this.getTool(item.id, "list_tables");
      let tables: string[] = [];
      if (listTool) {
        try {
          const res = (await listTool.call({})) as { tables?: unknown[] };
          if (res && Array.isArray(res.tables)) {
            tables = res.tables
              .map((t: unknown) =>
                typeof t === "string"
                  ? t
                  : String((t as { table?: string })?.table ?? "")
              )
              .filter(Boolean);
          }
        } catch {
          // 容错降级
          tables = [];
        }
      }

      results.push({
        sourceId: item.id,
        name: item.name,
        type: item.dbType ?? item.kind,
        tables,
      });
    }

    return results;
  }

  /**
   * 两阶段发现第二阶段：按需拉取特定表的详细 Schema 与前 3 条样本数据
   */
  async describeTableResource(
    sourceId: string,
    tableName: string
  ): Promise<TableDetailResource> {
    if (!TABLE_IDENTIFIER_RE.test(tableName)) {
      throw new Error(`非法表名标识符: ${tableName}`);
    }

    const describeTool = await this.getTool(sourceId, "describe_table");
    if (!describeTool) {
      throw new Error(`数据源 [${sourceId}] 未提供 describe_table 工具`);
    }

    const descRes = (await describeTool.call({
      table_name: tableName,
      table: tableName,
    })) as {
      columns?: Array<{
        column?: string;
        name?: string;
        type?: string;
        comment?: string;
      }>;
    };
    const columns: TableDetailResource["columns"] = [];

    if (descRes && Array.isArray(descRes.columns)) {
      for (const col of descRes.columns) {
        columns.push({
          name: String(col.column || col.name),
          type: String(col.type || "string"),
          comment: col.comment ? String(col.comment) : undefined,
        });
      }
    }

    // 尝试拉取 3 条样本数据辅助模型理解实际取值
    // （F2.1 链 5：样本经统一执行器 purpose=sample 默认 policy——显式 LIMIT 3
    // 保留、explain=bypass（现状 bypassExplain:true 语义平移）、cache=on；
    // 失败静默降级为 []，现状不变）
    let sampleRows: Record<string, unknown>[] = [];
    try {
      const report = await this.manager.executeWithPurpose(sourceId, "sample", {
        sql: `SELECT * FROM ${tableName} LIMIT 3`,
      });
      sampleRows = report.rows;
    } catch {
      sampleRows = [];
    }

    return {
      sourceId,
      tableName,
      columns,
      sampleRows,
    };
  }

  /**
   * 清除网关缓存（共享实例时等同清除该源的全部缓存）
   */
  invalidateCache(sourceId?: string): void {
    this.cache.invalidate(sourceId);
  }

  getCacheManager(): QueryCacheManager<GatewayQueryPayload> {
    return this.cache;
  }
}

/** 向后兼容别名 */
export const McpGateway = QueryGateway;
export type McpGateway = QueryGateway;
