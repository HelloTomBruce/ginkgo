import type { DbDialect, DbDialectClient } from "./dialect";
import { MODEL_QUERY_ARG_KEYS } from "../../gateway/policy";

export interface DbToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface DbToolsConnection {
  listTools(): Promise<DbToolDefinition[]>;
  callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;
  close(): Promise<void>;
}

/**
 * execute_sql 属性定义。F2.5/C2 模型面白名单：键集以 policy.MODEL_QUERY_ARG_KEYS
 * 为唯一事实，仅 {sql, params}——skipCache/bypassExplain/cacheTtlMs 及任何策略
 * 字段**永不进模型 schema**（contract test 断言键集相等，双向锁定）。
 */
function buildExecuteSqlProperties(dbType: string): Record<string, unknown> {
  const defs: Record<string, unknown> = {
    sql: {
      type: "string",
      description: `标准的 ${dbType} SELECT 查询，例如: SELECT channel, SUM(amount) FROM orders GROUP BY channel`,
    },
    params: {
      type: "array",
      description:
        "可选参数绑定值（按占位符顺序；位置占位 ? 或命名占位 {pN} 视方言而定），全参数化防注入",
      items: {},
    },
  };
  // F2.5/C2 唯一事实校验：属性键集必须逐字等于 MODEL_QUERY_ARG_KEYS（仅 sql/params）。
  // 漂移（新增策略键/漏键）在装配期即抛错，而非静默扩大模型面。
  const keys = Object.keys(defs).sort();
  const expected = [...MODEL_QUERY_ARG_KEYS].sort();
  if (
    keys.length !== expected.length ||
    keys.some((k, i) => k !== expected[i])
  ) {
    throw new Error(
      `execute_sql 模型 schema 键集漂移：[${keys.join(",")}] ≠ ` +
        `MODEL_QUERY_ARG_KEYS(${expected.join(",")})（F2.5 白名单唯一事实）`
    );
  }
  return defs;
}

/**
 * 原生数据库工具连接装配器：
 * 直接调用 DbDialect 接口（listTables / describeTable），
 * 彻底消除进程内伪 MCP Server (JSON-RPC) 传输开销。
 *
 * TASK-109 迁移（F2.1 单执行器）：execute_sql 退化为**工具定义/描述来源**——
 * callTool 不再承载 SQL 执行 case；五条调用链（agent/gateway/card/distinct/
 * sample）全部经 ReadOnlyQueryExecutor → 方言执行器 → DbDialect.readOnlyQuery。
 * 直连 `conn.callTool("execute_sql")` 已不存在于执行链（守卫测试固化）。
 */
export function createDbToolsConnection(
  dialect: DbDialect,
  client: DbDialectClient,
  sourceName: string
): DbToolsConnection {
  const tools: DbToolDefinition[] = [
    {
      name: "list_tables",
      description: `列出 ${sourceName} 中可查询的数据表。仅用于表名发现，不返回任何数据内容；查某张表的列结构请用 describe_table，取数请用 execute_sql。`,
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "describe_table",
      description: `查看 ${sourceName} 中某张表的列名与类型。仅用于写 SQL 前的结构确认，不返回数据；取数请用 execute_sql。`,
      inputSchema: {
        type: "object",
        properties: {
          table_name: {
            type: "string",
            description: '数据表名，例如: "orders"',
          },
        },
        required: ["table_name"],
      },
    },
    {
      name: "execute_sql",
      description: `在 ${sourceName} 中安全执行只读 SELECT 查询，用于指标聚合与明细钻取。强制只读事务、语句超时与行数封顶保护。严禁非 SELECT/WITH 语句（DDL/DML 会被只读安全拦截）；表名或列名未经确认时请先 list_tables / describe_table，避免盲目试错消耗步数。`,
      inputSchema: {
        type: "object",
        properties: buildExecuteSqlProperties(dialect.dbType),
        required: ["sql"],
      },
    },
  ];

  return {
    listTools: async () => tools,
    callTool: async (name: string, args: Record<string, unknown>) => {
      switch (name) {
        case "list_tables": {
          try {
            const tables = await dialect.listTables(client);
            return {
              content: [{ type: "text", text: JSON.stringify(tables) }],
            };
          } catch (err: unknown) {
            const errorMessage =
              err instanceof Error ? err.message : String(err);
            return {
              isError: true,
              content: [
                { type: "text", text: `目录查询失败: ${errorMessage}` },
              ],
            };
          }
        }

        case "describe_table": {
          const tableName = (args?.table_name as string) || "";
          try {
            const columns = await dialect.describeTable(client, tableName);
            if (columns.length === 0) {
              return {
                isError: true,
                content: [{ type: "text", text: `未找到数据表: ${tableName}` }],
              };
            }
            return {
              content: [{ type: "text", text: JSON.stringify(columns) }],
            };
          } catch (err: unknown) {
            const errorMessage =
              err instanceof Error ? err.message : String(err);
            return {
              isError: true,
              content: [
                { type: "text", text: `目录查询失败: ${errorMessage}` },
              ],
            };
          }
        }

        // F2.1：execute_sql 执行 case 已移除——SQL 执行唯一路径是
        // ReadOnlyQueryExecutor（dbTools 仅保留上述工具定义供装配）。
        // 命中即视为未知工具（守卫测试断言直连路径不可执行）。

        default:
          return {
            isError: true,
            content: [{ type: "text", text: `Unknown tool: ${name}` }],
          };
      }
    },
    close: async () => {
      await client.close();
    },
  };
}
