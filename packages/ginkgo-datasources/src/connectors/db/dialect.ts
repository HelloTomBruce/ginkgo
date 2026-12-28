import { postgresDialect } from "./postgresDialect";
import { mysqlDialect } from "./mysqlDialect";
import { sqliteDialect } from "./sqliteDialect";
import { clickhouseDialect } from "./clickhouseDialect";

/**
 * DB 方言接口：动态数据库源的统一抽象。
 * 工具契约（execute_sql / list_tables / describe_table）由 dbMcpServer 承载，
 * 方言只负责连接、目录查询与「只读事务 + 超时 + 行数封顶」的执行包裹。
 *
 * 词法守卫与客户端契约在 ./sqlGuard（方言 → sqlGuard 单向依赖，杜绝循环）；
 * 此处 re-export 保持既有 `from "./dialect"` 引用零变化。
 */
export {
  assertReadOnlySql,
  enforceRowLimit,
  guardReadOnlySql,
  type DbQueryResult,
  type DbDialectClient,
} from "./sqlGuard";

import type { DbDialectClient, DbQueryResult } from "./sqlGuard";

/**
 * 方言执行选项（TASK-109 迁移产物）：编排层 policy 合成后下传，
 * per-dialect 落地归方言层独占（RFC §3.3 #5/#6/#7）。
 */
export interface DialectReadOnlyOptions {
  /**
   * 引擎级语句超时（毫秒）。方言按各自机制落地：
   * postgres statement_timeout / mysql max_execution_time /
   * clickhouse request_timeout（连接参数） / duckdb interrupt timer。
   * sqlite 无引擎超时（capabilities 登记表 supported:false），由编排层
   * 进程侧 watchdog 兜底（RFC §3.3 #6 编排层独占项）。
   */
  statementTimeoutMs?: number;
  /**
   * 一等取消 signal（F2.9）。方言按 capabilities.cancel.mechanism 落地：
   * postgres server-cancel（pg_cancel_backend，执行器内部通道）/ clickhouse
   * http-abort / duckdb driver-interrupt；mysql/sqlite 无取消实现（登记表），
   * 由编排层 watchdog/race 收口。取消后的连接处置按登记表
   * connectionAfterCancel（duckdb discard 待 Q2.5 实测修正）。
   */
  signal?: AbortSignal;
}

export interface DbDialect {
  /** duckdb 仅供 file 连接器内部使用，不进入 DIALECTS 用户配置注册表 */
  readonly dbType: "postgres" | "mysql" | "sqlite" | "clickhouse" | "duckdb";
  connect(connectionString: string): Promise<DbDialectClient>;
  listTables(client: DbDialectClient): Promise<{ table: string }[]>;
  describeTable(
    client: DbDialectClient,
    table: string
  ): Promise<{ column: string; type: string }[]>;
  /**
   * 方言只读执行包裹（TASK-109 起）：
   * 词法断言与行封顶**不再在本层**（F2.3 exactly-once——编排层独占词法断言、
   * 方言执行器独占归一/包裹，到达本层的 SQL 已是断言+包裹后的最终形态）；
   * 本方法只做只读事务/引擎只读 + 引擎级超时 + driver 取消 + 连接处置。
   * opts 可省略（历史三参调用兼容；省略时按各方言既有缺省超时落地）。
   */
  readOnlyQuery(
    client: DbDialectClient,
    sql: string,
    params?: unknown[],
    opts?: DialectReadOnlyOptions
  ): Promise<DbQueryResult>;
  ping(client: DbDialectClient): Promise<void>;
}

/** 方言注册表：扩展新数据库 = 新增方言文件并在此注册 */
export const DIALECTS: Record<
  "postgres" | "mysql" | "sqlite" | "clickhouse",
  DbDialect
> = {
  postgres: postgresDialect,
  mysql: mysqlDialect,
  sqlite: sqliteDialect,
  clickhouse: clickhouseDialect,
};
