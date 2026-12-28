import type {
  DbDialect,
  DbDialectClient,
  DbQueryResult,
  DialectReadOnlyOptions,
} from "./dialect";

/**
 * MySQL 方言：mysql2 惰性加载——驱动缺失时给出可操作的降级提示而非崩溃。
 * 只读保障：START TRANSACTION READ ONLY + SET SESSION max_execution_time
 * （仅对 SELECT 生效，防慢查询）。词法黑名单已移出本层（F2.3 exactly-once：
 * 编排层恰好一次词法断言 + 方言执行器归一/包裹，见 TASK-109 迁移）。
 *
 * 取消能力（登记表 §3.6）：engine-timeout-only、supportsAbort=false——
 * 无 driver 取消实现；超时由引擎变量（MySQL 5.7+ SELECT）+ 编排层
 * watchdog 兜底（MariaDB 变量失配登记于 policy.ts capabilities.note）。
 */
export const mysqlDialect: DbDialect = {
  dbType: "mysql",

  async connect(connectionString: string): Promise<DbDialectClient> {
    let mysql: typeof import("mysql2/promise");
    try {
      mysql = await import("mysql2/promise");
    } catch {
      throw new Error("MySQL 驱动未安装：请在服务端执行 pnpm add mysql2");
    }
    const pool = mysql.createPool({
      uri: connectionString,
      connectionLimit: 2,
      connectTimeout: 3000,
    });
    return {
      query: async (sql: string, params?: unknown[]) => {
        // 占位符参数必须透传（describeTable 依赖 ? 绑定）；无参数时不带第二参
        const [rows] =
          params === undefined
            ? await pool.query(sql)
            : await pool.query(sql, params);
        const list = Array.isArray(rows) ? rows : [];
        return {
          rows: list as Record<string, unknown>[],
          rowCount: list.length,
        } satisfies DbQueryResult;
      },
      close: async () => {
        await pool.end();
      },
    };
  },

  async listTables(client) {
    // table 是 MySQL 保留字，别名必须反引号转义（PostgreSQL 非保留可裸用）
    const res = await client.query(
      `SELECT table_name AS \`table\`
       FROM information_schema.tables
       WHERE table_schema = DATABASE()
       ORDER BY table_name`
    );
    return res.rows as { table: string }[];
  },

  async describeTable(client, table) {
    // column 同为保留字；type 一并转义保持统一
    const res = await client.query(
      `SELECT column_name AS \`column\`, data_type AS \`type\`
       FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = ?
       ORDER BY ordinal_position`,
      [table]
    );
    return res.rows as { column: string; type: string }[];
  },

  async readOnlyQuery(client, sql, params?, opts?: DialectReadOnlyOptions) {
    const timeoutMs = opts?.statementTimeoutMs ?? 5000;
    // max_execution_time 取整数毫秒字面量（数值由编排层 policy 合成，无注入面）
    await client.query(
      `SET SESSION max_execution_time=${Math.max(1, Math.round(timeoutMs))}`
    );
    await client.query("START TRANSACTION READ ONLY");
    try {
      const result = await client.query(sql, params);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  },

  async ping(client) {
    await client.query("SELECT 1");
  },
};
