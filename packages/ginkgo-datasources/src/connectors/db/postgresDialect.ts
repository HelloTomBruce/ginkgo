import { Pool } from "pg";
import type {
  DbDialect,
  DbDialectClient,
  DbQueryResult,
  DialectReadOnlyOptions,
} from "./dialect";

/**
 * PostgreSQL 方言：独立于应用 demo 库（@/lib/postgres 的单例 pool），
 * 每个动态 pg 源持有自己的小连接池。
 *
 * TASK-109 迁移（F2.3 exactly-once）：词法断言/行封顶移出本层
 * （编排层恰好一次词法 + 方言执行器归一/包裹）；本层独占：
 * 只读事务（BEGIN READ ONLY）+ 引擎超时（statement_timeout）+
 * driver 取消（pg_cancel_backend，executor 内部通道——登记表 §3.6）。
 */

/** client → 池引用，供 server-cancel 取消通道使用（不暴露到接口上） */
const pgPools = new WeakMap<DbDialectClient, { pool: Pool; pid?: number }>();

/**
 * abort → pg_cancel_backend（登记表 mechanism: server-cancel）：
 * 词法黑名单挡的是用户 SQL（pg_cancel_backend 是危险关键字），方言层内部的
 * 取消通道合法（RFC §3.6 依据 T0.2 §4.5）。backend pid 惰性获取并在池上缓存。
 * 取消后连接处置（登记表 connectionAfterCancel=reset）：主查询catch 路径
 * ROLLBACK 收敛事务状态，专用连接回到可开新事务状态。
 */
function attachPgCancel(
  client: DbDialectClient,
  signal: AbortSignal
): { dispose(): void } {
  const channel = pgPools.get(client);
  if (!channel) return { dispose: () => {} };
  const onAbort = () => {
    void (async () => {
      try {
        let { pid } = channel;
        if (pid === undefined) {
          const res = await channel.pool.query("SELECT pg_backend_pid() AS pid");
          pid = Number((res.rows[0] as { pid?: unknown } | undefined)?.pid);
          channel.pid = pid;
        }
        if (Number.isFinite(pid)) {
          await channel.pool.query("SELECT pg_cancel_backend($1)", [pid]);
        }
      } catch {
        // 取消通道失败不影响主流程（编排层 watchdog 兜底）
      }
    })();
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return { dispose: () => signal.removeEventListener("abort", onAbort) };
}

export const postgresDialect: DbDialect = {
  dbType: "postgres",

  async connect(connectionString: string): Promise<DbDialectClient> {
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 3000,
      max: 2,
    });
    // 持住一根专用连接：只读事务 / statement_timeout / 业务查询必须在同一连接上生效，
    // 否则 Pool 逐次取连接会让 BEGIN READ ONLY 形同虚设
    const dedicated = await pool.connect();
    const client: DbDialectClient = {
      query: async (sql: string, params?: unknown[]) => {
        const res = await dedicated.query(sql, params);
        const result: DbQueryResult = {
          rows: res.rows as Record<string, unknown>[],
          rowCount: res.rowCount ?? res.rows.length,
        };
        return result;
      },
      close: async () => {
        try {
          dedicated.release();
        } finally {
          await pool.end();
        }
      },
    };
    pgPools.set(client, { pool });
    return client;
  },

  async listTables(client) {
    const res = await client.query(
      `SELECT table_name AS table
       FROM information_schema.tables
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
       ORDER BY table_name`
    );
    return res.rows as { table: string }[];
  },

  async describeTable(client, table) {
    const res = await client.query(
      `SELECT column_name AS column, data_type AS type
       FROM information_schema.columns
       WHERE table_name = $1
       ORDER BY ordinal_position`,
      [table]
    );
    return res.rows as { column: string; type: string }[];
  },

  async readOnlyQuery(client, sql, params?, opts?: DialectReadOnlyOptions) {
    const timeoutMs = opts?.statementTimeoutMs ?? 5000;
    await client.query("BEGIN READ ONLY");
    // statement_timeout 取整数毫秒字面量（数值由编排层 policy 合成，无注入面）
    await client.query(
      `SET LOCAL statement_timeout = ${Math.max(1, Math.round(timeoutMs))}`
    );
    const cancel = opts?.signal ? attachPgCancel(client, opts.signal) : undefined;
    try {
      const result = await client.query(sql, params);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      cancel?.dispose();
    }
  },

  async ping(client) {
    await client.query("SELECT 1");
  },
};
