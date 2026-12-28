import { SOURCE_ID_PATTERN, type DynamicSourceConfig } from "./config";
import type { QueryPurpose } from "./gateway/policy";

/**
 * 字段去重值拉取（筛选器选项的数据源能力）：FilterBar 声明式选项的后端。
 *
 * GET distinct 经统一执行器（F2.1 链 4：ReadOnlyQueryExecutor，purpose=distinct
 * 默认 policy——显式 LIMIT 201 哨兵语义保持、explain off、共享缓存跳过），
 * 200 条封顶 + 超限哨兵（truncated 标记让前端退化为输入框）；模块级 TTL 缓存
 * （源 id+field+table 为键，5 分钟）防 distinct 压源（专用缓存去留待 Q2.4）。
 *
 * 非 db 源（http-mcp/stdio-cli/file）返回 unsupported——调用方退化为自由输入，
 * 后续按连接器能力扩展。
 *
 * 归属：字段去重是对「数据源」的读取能力而非 analytics 领域逻辑（§4.1 下沉），
 * 宿主 /api/datasources/:id/distinct 经 HTTP 工厂消费（原路由反向 import
 * analytics 是本下沉要消除的污染）。
 */

export const DISTINCT_VALUES_CAP = 200;
export const DISTINCT_TTL_MS = 5 * 60 * 1000;

/** 合法表名（schema-qualified 至多三段）：distinct 与物化预览共用同一词汇 */
export const TABLE_RE = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*){0,2}$/;

export interface DistinctCacheEntry {
  values: string[];
  truncated: boolean;
  at: number;
}

// 模块级缓存：进程生命周期内复用（单文件哲学一致，无需持久化）
const cache = new Map<string, DistinctCacheEntry>();

export function clearDistinctCache(): void {
  cache.clear();
}

export type DistinctVerdict =
  | { ok: true; values: string[]; truncated: boolean; cached: boolean }
  | {
      ok: false;
      reason: "invalid-params" | "source-unavailable" | "unsupported" | "query-failed";
      detail?: string;
    };

/**
 * 数据源网关（datasource manager 的结构子集，便于测试注入）。
 * F2.1：SQL 执行面收敛到统一执行器入口——purpose 由本模块显式声明为
 * "distinct"；网关实现方（manager）保证经 ReadOnlyQueryExecutor。
 */
export interface DistinctGateway {
  get(id: string): DynamicSourceConfig | undefined;
  executeWithPurpose(
    sourceId: string,
    purpose: QueryPurpose,
    req: { sql: string; params?: unknown[]; signal?: AbortSignal }
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

function isValidParams(
  sourceId: string,
  field: string,
  table: string
): boolean {
  return (
    SOURCE_ID_PATTERN.test(sourceId) &&
    /^[A-Za-z_$][\w$]{0,63}$/.test(field) &&
    TABLE_RE.test(table)
  );
}

/**
 * 拉取字段去重值（带 TTL 缓存）。ttlMs 供测试注入（0 = 永不过期语义反转：
 * 每次都重新拉取）。
 */
export async function getDistinctValues(
  gateway: DistinctGateway,
  sourceId: string,
  field: string,
  table: string,
  opts?: { ttlMs?: number }
): Promise<DistinctVerdict> {
  if (!isValidParams(sourceId, field, table)) {
    return { ok: false, reason: "invalid-params", detail: `${sourceId}/${field}/${table}` };
  }
  const ttlMs = opts?.ttlMs ?? DISTINCT_TTL_MS;
  const key = `${sourceId}\u0000${field}\u0000${table}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) {
    return { ok: true, values: hit.values, truncated: hit.truncated, cached: true };
  }

  const source = gateway.get(sourceId);
  if (!source || source.enabled === false) {
    return { ok: false, reason: "source-unavailable", detail: sourceId };
  }
  if (source.kind !== "db") {
    return {
      ok: false,
      reason: "unsupported",
      detail: `源类型 ${source.kind} 暂不支持 distinct 拉取，请使用自由输入`,
    };
  }

  // LIMIT 201 = 200 条 + 1 哨兵：>200 即 truncated（前端退化为输入框）
  const sql = `SELECT DISTINCT ${field} AS ${field} FROM ${table} ORDER BY ${field} LIMIT ${
    DISTINCT_VALUES_CAP + 1
  }`;
  try {
    // F2.1 链 4：经统一执行器（词法断言/EXPLAIN/行控/字节预算由编排层
    // exactly-once 承载；连接建立与方言只读由方言执行器承载）
    const report = await gateway.executeWithPurpose(sourceId, "distinct", { sql });
    const rows = report.rows;
    if (!Array.isArray(rows)) {
      return { ok: false, reason: "query-failed", detail: "结果不含行数组" };
    }
    const truncated = rows.length > DISTINCT_VALUES_CAP;
    const values = rows
      .slice(0, DISTINCT_VALUES_CAP)
      .map((r) => String(r[field] ?? ""))
      .filter((v) => v !== "");
    const entry: DistinctCacheEntry = { values, truncated, at: Date.now() };
    cache.set(key, entry);
    return { ok: true, values, truncated, cached: false };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: "query-failed",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
