import { describe, expect, it } from "vitest";
import { DIALECTS, type DbDialectClient } from "./dialect";
import { createDbToolsConnection } from "./dbTools";
import { MODEL_QUERY_ARG_KEYS } from "../../gateway/policy";

function makeFakeClient(
  rows: Record<string, unknown>[] = [{ id: 1 }]
): DbDialectClient {
  return {
    query: async () => ({ rows, rowCount: rows.length }),
    close: async () => {},
  };
}

describe("createDbToolsConnection (原生 DB 工具装配)", () => {
  it("listTools 返回数据库标准三大工具元数据", async () => {
    const conn = createDbToolsConnection(
      DIALECTS.postgres,
      makeFakeClient(),
      "业务库"
    );
    const tools = await conn.listTools();

    expect(tools.map((t) => t.name)).toEqual([
      "list_tables",
      "describe_table",
      "execute_sql",
    ]);
  });

  // TASK-109 迁移（F2.1 单执行器）：execute_sql 退化为**工具定义来源**，
  // callTool 不再承载 SQL 执行 case——五条调用链全部经 ReadOnlyQueryExecutor
  // → 方言执行器 → DbDialect.readOnlyQuery，直连 callTool("execute_sql")
  // 已不存在于执行链（fail-closed：不留可旁路执行器的历史通道）。
  it("execute_sql 定义仅作 schema 来源：模型面白名单键集 = MODEL_QUERY_ARG_KEYS（F2.5 双向锁定）", () => {
    const conn = createDbToolsConnection(
      DIALECTS.postgres,
      makeFakeClient(),
      "业务库"
    );
    void conn;
    // schema 来源经 buildExecuteSqlProperties 装配期校验（键集漂移即抛错），
    // 这里对 listTools 产物再断言一次键集唯一事实。
    return createDbToolsConnection(DIALECTS.postgres, makeFakeClient(), "业务库")
      .listTools()
      .then((tools) => {
        const exec = tools.find((t) => t.name === "execute_sql");
        expect(exec).toBeDefined();
        const props = (
          exec?.inputSchema as { properties?: Record<string, unknown> }
        )?.properties;
        expect(Object.keys(props ?? {}).sort()).toEqual(
          [...MODEL_QUERY_ARG_KEYS].sort()
        );
        expect((props?.sql as { type?: string })?.type).toBe("string");
      });
  });

  it("callTool execute_sql 不再执行：返回 unknown-tool 错误格式（F2.1 禁直连）", async () => {
    const client = makeFakeClient([{ name: "alice", amount: 100 }]);
    const conn = createDbToolsConnection(DIALECTS.postgres, client, "业务库");

    const res = await conn.callTool("execute_sql", {
      sql: "SELECT * FROM users",
    });

    // 直连通道已封死：不触达 fake client（query 若被调用会返回 alice 行，
    // 而这里是 unknown-tool 错误格式）
    expect(res.isError).toBe(true);
    expect(res.content[0].type).toBe("text");
    expect(res.content[0].text).toContain("Unknown tool");
  });

  it("callTool 未知工具名同样以 isError 格式化返回而不崩溃抛出", async () => {
    const conn = createDbToolsConnection(DIALECTS.postgres, makeFakeClient(), "业务库");

    const res = await conn.callTool("no_such_tool", { any: 1 });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Unknown tool");
  });
});
