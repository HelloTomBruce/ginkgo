import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { QueryGateway, McpGateway } from "./queryGateway";
import { createDatasourceManager, type DatasourceManager } from "../manager";

/**
 * QueryGateway 测试（TASK-109 迁移后）：
 * - executeQuery / describeTableResource 样本行全部经 manager 统一执行器
 *   （F2.1 单执行器，purpose=gateway-query / sample）——raw callTool 双段链已移除；
 * - 只读拦截/缓存命中语义用真实 manager + 真实 sqlite 源端到端验证；
 * - describe 装配面用 mock manager 验证（describe_table 非 SQL 链，不在五链内）。
 */

describe("QueryGateway 核心功能测试", () => {
  it("保持 McpGateway 别名向后兼容", () => {
    expect(McpGateway).toBe(QueryGateway);
  });

  describe("真实 sqlite 源端到端（统一执行器链）", () => {
    let rootDir: string;
    let configPath: string;
    let manager: ReturnType<typeof createDatasourceManager>;

    beforeEach(() => {
      rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "query-gw-test-"));
      configPath = path.join(rootDir, "datasources.json");
      const dbPath = path.join(rootDir, "main.db");
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
      db.exec("INSERT INTO users (id, name) VALUES (1, 'Alice'), (2, 'Bob')");
      db.close();
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          sources: [
            {
              id: "lite_main",
              name: "Lite",
              kind: "db",
              dbType: "sqlite",
              connectionString: `sqlite:${dbPath}`,
              enabled: true,
            },
          ],
        }),
        "utf-8"
      );
      manager = createDatasourceManager({ configPath });
    });

    afterEach(() => {
      fs.rmSync(rootDir, { recursive: true, force: true });
    });

    it("只读校验：拦截非只读 SQL（词法断言在执行器编排层，先于方言执行）", async () => {
      const gateway = new QueryGateway(manager);
      await expect(
        gateway.executeQuery({
          sourceId: "lite_main",
          sql: "DROP TABLE users",
        })
      ).rejects.toThrow(/安全限制/);
      // 拦截路径不产生任何缓存条目
      expect(manager.getQueryCache?.().size()).toBe(0);
    });

    it("正常执行与缓存命中机制（经统一执行器，purpose=gateway-query）", async () => {
      const gateway = new QueryGateway(manager);

      // 第一次调用：未命中缓存
      const res1 = await gateway.executeQuery({
        sourceId: "lite_main",
        sql: "SELECT id, name FROM users ORDER BY id",
      });
      expect(res1.rowCount).toBe(2);
      expect(res1.rows).toEqual([
        { id: 1, name: "Alice" },
        { id: 2, name: "Bob" },
      ]);
      expect(res1.cacheHit).toBe(false);

      // 第二次调用：命中缓存（共享实例）
      const res2 = await gateway.executeQuery({
        sourceId: "lite_main",
        sql: "SELECT id, name FROM users ORDER BY id",
      });
      expect(res2.rowCount).toBe(2);
      expect(res2.rows).toEqual([{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }]);
      expect(res2.cacheHit).toBe(true);
      // 共享缓存实例同一性（F2.4 不变量）
      expect(gateway.getCacheManager()).toBe(manager.getQueryCache?.());
    });

    it("写/多语句拒绝行为不变（多语句分号在词法层拦截）", async () => {
      const gateway = new QueryGateway(manager);
      await expect(
        gateway.executeQuery({ sourceId: "lite_main", sql: "SELECT 1; SELECT 2" })
      ).rejects.toThrow(/多个分号/);
    });
  });

  it("两阶段发现第一阶段：listCatalogs 返回表名概览", async () => {
    const mockManager = {
      list: vi.fn().mockReturnValue([
        { id: "pg_orders", name: "Orders DB", kind: "db", dbType: "postgres" },
      ]),
      get: vi.fn().mockReturnValue({ id: "pg_orders", enabled: true }),
      tools: vi.fn().mockResolvedValue([
        {
          name: "pg_orders_list_tables",
          originalName: "list_tables",
          call: vi.fn().mockResolvedValue({ tables: ["orders", "items"] }),
        },
      ]),
    } as unknown as DatasourceManager;

    const gateway = new QueryGateway(mockManager);
    const catalogs = await gateway.listCatalogs();

    expect(catalogs).toHaveLength(1);
    expect(catalogs[0].sourceId).toBe("pg_orders");
    expect(catalogs[0].tables).toEqual(["orders", "items"]);
  });

  it("两阶段发现第二阶段：describeTableResource 拦截非法表名注入", async () => {
    const mockManager = {} as unknown as DatasourceManager;
    const gateway = new QueryGateway(mockManager);

    await expect(
      gateway.describeTableResource("pg_orders", "orders; DROP TABLE users;--")
    ).rejects.toThrow(/非法表名/);
  });

  it("两阶段发现第二阶段：describe 装配 + 样本行经统一执行器（purpose=sample，LIMIT 3）", async () => {
    const executeWithPurpose = vi.fn().mockResolvedValue({
      rows: [{ id: 1, total: 99.9 }],
      rowCount: 1,
      cacheHit: false,
    });
    const mockManager = {
      get: vi.fn().mockReturnValue({ id: "pg_orders", enabled: true }),
      tools: vi.fn().mockResolvedValue([
        {
          name: "pg_orders_describe_table",
          originalName: "describe_table",
          call: vi.fn().mockResolvedValue({
            columns: [
              { column: "id", type: "int" },
              { column: "total", type: "decimal", comment: "总金额" },
            ],
          }),
        },
      ]),
      executeWithPurpose,
    } as unknown as DatasourceManager;

    const gateway = new QueryGateway(mockManager);
    const detail = await gateway.describeTableResource("pg_orders", "orders");

    expect(detail.tableName).toBe("orders");
    expect(detail.columns).toHaveLength(2);
    expect(detail.columns[1].name).toBe("total");
    expect(detail.columns[1].comment).toBe("总金额");
    expect(detail.sampleRows).toEqual([{ id: 1, total: 99.9 }]);
    // F2.1 链 5：样本经统一执行器，purpose=sample、SQL 形态固定 LIMIT 3
    expect(executeWithPurpose).toHaveBeenCalledWith("pg_orders", "sample", {
      sql: "SELECT * FROM orders LIMIT 3",
    });
  });
});
