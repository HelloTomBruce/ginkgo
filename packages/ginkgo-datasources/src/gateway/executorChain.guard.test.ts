import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * F2.1 单执行器守卫测试（TASK-109/110 迁移验收）：
 *
 * 1. 五链同漏斗：agent tool 绑定 / gateway.executeQuery / schema card 探针 /
 *    distinct / describeTableResource 样本行——每条链的 SQL 都必须经
 *    ReadOnlyQueryExecutor → DialectQueryExecutor（spy 方言执行器单点）；
 *    直连 `conn.callTool("execute_sql")` 的执行 case 已从 dbTools 移除
 *    （dbTools 退化为工具定义/描述来源，命中即 Unknown tool）。
 * 2. F2.5/C2 模型面白名单：execute_sql inputSchema 仅 {sql, params}
 *    （键集 = MODEL_QUERY_ARG_KEYS）；绑定 call args 混入策略键
 *    （skipCache/bypassExplain/cacheTtlMs）被剥离忽略——skipCache 不再能
 *    绕过缓存，bypassExplain 不再能跳过预检。
 * 3. F2.7 失效单 owner：manager.upsert（同 id 改连接串）失效 queryCache，
 *    旧缓存不得命中。
 * 4. exactly-once 抽样：单次链调用恰好一次方言执行（无双重执行/双重预检）。
 */

// ---- 方言执行器单点 spy：包装真实实现，记录到达方言层的每次执行 ----
const { dialectExecutions } = vi.hoisted(() => ({
  dialectExecutions: [] as {
    sql: string;
    rowLimit: unknown;
    hasSignal: boolean;
  }[],
}));

vi.mock("../connectors/db/dialectExecutor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../connectors/db/dialectExecutor")>();
  return {
    ...actual,
    createDialectQueryExecutor: (
      resolve: Parameters<typeof actual.createDialectQueryExecutor>[0]
    ) => {
      const inner = actual.createDialectQueryExecutor(resolve);
      return {
        execute: async (
          req: Parameters<typeof inner.execute>[0]
        ): Promise<Awaited<ReturnType<typeof inner.execute>>> => {
          dialectExecutions.push({
            sql: req.sql,
            rowLimit: req.rowLimit,
            hasSignal: Boolean(req.signal),
          });
          return inner.execute(req);
        },
      };
    },
  };
});

import { createDatasourceManager, type DatasourceToolBinding } from "../manager";
import { createDbToolsConnection } from "../connectors/db/dbTools";
import { duckdbDialect } from "../connectors/db/duckdbDialect";
import type { DbDialectClient } from "../connectors/db/sqlGuard";
import { MODEL_QUERY_ARG_KEYS } from "../gateway/policy";
import { getDistinctValues } from "../distinctValues";
import type { FileSourceConfig, DbSourceConfig } from "../config";

let rootDir: string;
let configPath: string;
let filesDir: string;
let manager: ReturnType<typeof createDatasourceManager>;

const SOURCE: FileSourceConfig = {
  id: "csv1",
  name: "销售表",
  kind: "file",
  enabled: true,
};

const CSV = Buffer.from(
  "city,amount\n北京,100\n上海,250\n北京,80\n",
  "utf-8"
);

/** 执行链 Sql 工具绑定（五链之链 1 入口） */
async function sqlBinding(): Promise<DatasourceToolBinding> {
  const tools = await manager.tools(SOURCE);
  const binding = tools.find((t) => t.originalName === "execute_sql");
  expect(binding).toBeDefined();
  return binding!;
}

beforeEach(() => {
  dialectExecutions.length = 0;
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "executor-chain-guard-"));
  configPath = path.join(rootDir, "datasources.json");
  filesDir = path.join(rootDir, "files");
  fs.writeFileSync(configPath, JSON.stringify({ sources: [SOURCE] }), "utf-8");
  manager = createDatasourceManager({ configPath, filesDir });
});

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true });
});

describe("F2.1 五链同漏斗（全部路经统一执行器 → 方言执行器）", () => {
  it("链 1 · agent tool：execute_sql 绑定 call 经执行器（agent-query 行控决策下传）", async () => {    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const binding = await sqlBinding();

    const before = dialectExecutions.length;
    const res = (await binding.call({
      sql: "SELECT city FROM sales",
    })) as { rows: Record<string, unknown>[]; rowCount: number };

    expect(res.rows).toEqual([{ city: "北京" }, { city: "上海" }, { city: "北京" }]);
    expect(dialectExecutions.length).toBe(before + 1);
    // agent-query 默认 policy：append-if-missing 200 下传方言层
    expect(dialectExecutions[dialectExecutions.length - 1].rowLimit).toEqual({
      semantics: "append-if-missing",
      maxRows: 200,
    });
  });

  it("链 2 · gateway-query：executeQuery 经执行器（单次调用恰好一次方言执行）", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    // ingest 触发的后台建卡与计数窗口并发（链 5 注释同款竞态）：
    // refresh 加入同一串行链，resolve 即代表已入队重建完成，计数窗口干净
    await manager.refreshSchemaCard("csv1");
    const gateway = manager.gateway!;

    const before = dialectExecutions.length;
    const res = await gateway.executeQuery({
      sourceId: "csv1",
      sql: "SELECT sum(amount) AS total FROM sales",
    });

    expect(res.rows).toEqual([{ total: 430 }]);
    expect(dialectExecutions.length).toBe(before + 1);
    expect(dialectExecutions[dialectExecutions.length - 1].rowLimit).toEqual({
      semantics: "append-if-missing",
      maxRows: 200,
    });
  });

  it("链 3 · schema-profile：card 探针聚合查询经执行器（rowLimit=null）", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const before = dialectExecutions.length;

    await manager.refreshSchemaCard("csv1");
    const card = await manager.getSchemaCard("csv1");
    expect(card).not.toBeNull();

    // 逐表聚合 + topValues 查询全部到达方言执行器（≥2 次），且均不带行控
    const probeExecs = dialectExecutions.slice(before);
    expect(probeExecs.length).toBeGreaterThanOrEqual(2);
    for (const exec of probeExecs) {
      expect(exec.rowLimit).toBeNull();
      expect(exec.sql).toMatch(/SELECT /i);
    }
    const got = card!;
    expect(got.card.tables[0].rowCount).toBe(3);
  });

  it("链 4 · distinct：getDistinctValues 经执行器（LIMIT 201 哨兵 SQL 下传；db 源）", async () => {
    // distinct 仅支持 db 源（file 源 unsupported 是既有语义）——本链用真实 sqlite 源
    const cityDb = path.join(rootDir, "cities.db");
    const db = new DatabaseSync(cityDb);
    db.exec("CREATE TABLE cities (city TEXT)");
    db.exec("INSERT INTO cities (city) VALUES ('北京'), ('上海'), ('北京')");
    db.close();
    manager.upsert({
      id: "cities-lite",
      name: "城市库",
      kind: "db",
      dbType: "sqlite",
      connectionString: `sqlite:${cityDb}`,
      enabled: true,
    });

    const before = dialectExecutions.length;
    // manager 结构满足 DistinctGateway（get + executeWithPurpose）
    const verdict = await getDistinctValues(manager, "cities-lite", "city", "cities");

    // 排序规则按方言 collation（不跨库稳定）→ 以排序后的集合断言取值域
    expect(verdict).toMatchObject({ ok: true, truncated: false, cached: false });
    expect(
      (verdict.ok ? verdict.values : []).slice().sort()
    ).toEqual(["北京", "上海"].slice().sort());
    expect(dialectExecutions.length).toBe(before + 1);
    const exec = dialectExecutions[dialectExecutions.length - 1];
    expect(exec.sql).toContain("SELECT DISTINCT city AS city FROM cities");
    expect(exec.sql).toContain("LIMIT 201");
    expect(exec.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 201 });
  });

  it("链 5 · sample：describeTableResource 样本行经执行器（显式 LIMIT 3 保留）", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const gateway = manager.gateway!;
    const detail = await gateway.describeTableResource("csv1", "sales");
    // 守卫目标：「样本经执行器」。方言执行总数会因异步 schema card 画像
    // （ingest 后串行重灌）竞态而波动，故按 SQL 形态定位样本执行断言。
    const sampleExec = dialectExecutions.find((e) =>
      e.sql.includes("SELECT * FROM sales LIMIT 3")
    );
    expect(sampleExec).toBeDefined();
    expect(detail.sampleRows.length).toBe(3);
    const exec = sampleExec!;
    // 样本 SQL 形态固化：SELECT * + LIMIT 3（显式 LIMIT 保留，不再追加封顶）
    expect(exec.sql).toBe("SELECT * FROM sales LIMIT 3");
    expect(exec.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 3 });
  });

  it("词法断言先于方言层：写 SQL 在五链任一入口即拒，方言执行器零调用", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const binding = await sqlBinding();
    const before = dialectExecutions.length;

    await expect(
      binding.call({ sql: "DROP TABLE sales" })
    ).rejects.toThrow(/安全限制/);
    await expect(
      manager.gateway!.executeQuery({ sourceId: "csv1", sql: "DELETE FROM sales" })
    ).rejects.toThrow(/安全限制/);

    expect(dialectExecutions.length).toBe(before);
  });

  it("直连死路：conn.callTool(\"execute_sql\") 已不在执行链（dbTools 退化为定义来源）", async () => {
    const fakeClient: DbDialectClient = {
      query: vi.fn(async () => ({ rows: [{ sneak: 1 }], rowCount: 1 })),
      close: vi.fn(async () => {}),
    };
    const conn = createDbToolsConnection(duckdbDialect, fakeClient, "哨兵源");

    const res = await conn.callTool("execute_sql", { sql: "SELECT 1" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Unknown tool");
    // 底层方言客户端未被触达——无任何 SQL 经此路径执行
    expect(fakeClient.query).not.toHaveBeenCalled();

    // 工具定义仍保留（listTools 供装配/描述消费）
    const defs = await conn.listTools();
    expect(defs.map((d) => d.name)).toEqual([
      "list_tables",
      "describe_table",
      "execute_sql",
    ]);
  });
});

describe("F2.5/C2 模型面白名单（execute_sql schema 仅 {sql, params}）", () => {
  it("dbTools execute_sql 定义键集 = MODEL_QUERY_ARG_KEYS（双向锁定）", async () => {
    const fakeClient: DbDialectClient = { query: vi.fn(), close: vi.fn(async () => {}) };
    const conn = createDbToolsConnection(duckdbDialect, fakeClient, "白名单源");
    const defs = await conn.listTools();
    const execDef = defs.find((d) => d.name === "execute_sql")!;
    const props = Object.keys(
      (execDef.inputSchema as { properties: Record<string, unknown> }).properties
    ).sort();
    expect(props).toEqual([...MODEL_QUERY_ARG_KEYS].sort());
    expect(props).toEqual(["params", "sql"]);
    // 策略字段永不进模型 schema
    for (const policyKey of ["skipCache", "bypassExplain", "cacheTtlMs"]) {
      expect(props).not.toContain(policyKey);
    }
  });

  it("manager 绑定 inputSchema 同白名单（模型可见面键集一致）", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const binding = await sqlBinding();
    const props = Object.keys(
      (binding.inputSchema as { properties: Record<string, unknown> }).properties
    ).sort();
    expect(props).toEqual([...MODEL_QUERY_ARG_KEYS].sort());
  });

  it("策略键剥离忽略：args.skipCache=true 不再绕过缓存（第二次同参命中缓存）", async () => {
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
    const binding = await sqlBinding();

    const before = dialectExecutions.length;
    await binding.call({ sql: "SELECT city FROM sales", skipCache: true });
    expect(dialectExecutions.length).toBe(before + 1);
    expect(manager.getQueryCache?.().size()).toBe(1);

    // 同参同策略键：skipCache 被剥离 → 缓存照常命中，方言执行器零调用
    const r2 = (await binding.call({
      sql: "SELECT city FROM sales",
      skipCache: true,
    })) as { rows: Record<string, unknown>[] };
    expect(dialectExecutions.length).toBe(before + 1);
    expect(r2.rows).toEqual([{ city: "北京" }, { city: "上海" }, { city: "北京" }]);
  });
});

describe("F2.7 失效单 owner：upsert 同 id 改连接串后旧缓存不得命中", () => {
  it("sqlite 源换连接串：同 SQL 读到新库数据，缓存条目被清除", async () => {
    const oneDb = path.join(rootDir, "one.db");
    const twoDb = path.join(rootDir, "two.db");
    for (const [file, value] of [
      [oneDb, "one"],
      [twoDb, "two"],
    ] as const) {
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE t (v TEXT)");
      db.exec(`INSERT INTO t (v) VALUES ('${value}')`);
      db.close();
    }

    const dbSource = (connectionString: string): DbSourceConfig => ({
      id: "lite_swap",
      name: "Lite",
      kind: "db",
      dbType: "sqlite",
      connectionString,
      enabled: true,
    });

    manager.upsert(dbSource(`sqlite:${oneDb}`));
    const gateway = manager.gateway!;

    const q1 = await gateway.executeQuery({
      sourceId: "lite_swap",
      sql: "SELECT v FROM t",
    });
    expect(q1.rows).toEqual([{ v: "one" }]);
    expect(q1.cacheHit).toBe(false);
    // 结果已入缓存
    expect(manager.getQueryCache?.().size()).toBe(1);

    // 同 id 改连接串（F2.7 缺口修复点）：旧缓存必须失效
    manager.upsert(dbSource(`sqlite:${twoDb}`));
    const q2 = await gateway.executeQuery({
      sourceId: "lite_swap",
      sql: "SELECT v FROM t",
    });
    expect(q2.cacheHit).toBe(false);
    expect(q2.rows).toEqual([{ v: "two" }]);

    // 新值正常进入缓存：第三次命中
    const q3 = await gateway.executeQuery({
      sourceId: "lite_swap",
      sql: "SELECT v FROM t",
    });
    expect(q3.cacheHit).toBe(true);
    expect(q3.rows).toEqual([{ v: "two" }]);
  });
});
