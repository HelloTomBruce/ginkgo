import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Pool } from "pg";
import { createClient as createChClient } from "@clickhouse/client";
import mysql from "mysql2/promise";
import { DuckDBInstance } from "@duckdb/node-api";

/**
 * 方言 conformance 矩阵（TASK-111 / RFC T0.6 §3.6 + F2.4/F2.7/F2.8/F2.9）。
 *
 * 执行分工：
 * - **CI 自动跑**：sqlite（node:sqlite 内置）与 duckdb（@duckdb/node-api 依赖已入包）
 *   ——两方言全矩阵无条件执行；
 * - **发布前容器矩阵**：postgres / clickhouse / mysql 以 describe.skipIf 门控
 *   （沿用 mysqlPinning.integration.test.ts 的 TEST_MYSQL_URL 约定）：
 *     TEST_PG_URL=postgresql://user:pass@host:5432/db      → postgres 全矩阵激活
 *     TEST_CLICKHOUSE_URL=http://user:pass@host:8123/db    → clickhouse 全矩阵激活
 *     TEST_MYSQL_URL=mysql://user:pass@host:3306/db        → mysql 全矩阵激活
 *   门控 env 未提供时整组跳过；不安装依赖、不拉容器。
 *
 * 统一断言矩阵（每方言同套断言体，参数化循环——conformance 形态）：
 *   1. 写拒绝（引擎只读）：绕过编排词法层直达方言执行器，引擎级硬约束兜底 + 数据零变更
 *   2. 编排层词法恰好一次：写语句/多语句拒绝且引擎零调用；尾分号归一放行
 *   3. 行封顶 policy 生效（经 executor，append-if-missing：无 LIMIT 追加 / 已有 LIMIT 保留）
 *   4. result bytes 上限：maxSerializedResultBytes 超限拒绝且不回写缓存
 *   5. purpose 默认表生效（sample/distinct/agent-query/schema-profile 差异行为）
 *   6. 缓存 key 含 policy revision（rowLimit/driverFetchLimit 翻 key；仅超时变化共享）
 *   7. 取消 signal 一等语义：入口即断 + 驱动取消机制实测 + cancel 遥测与登记表逐字一致
 *   8. 超时防线真实引擎收口（异步引擎：watchdog/引擎级超时竞速；sqlite 同步盲区实证）
 *   9. telemetry report 字段完整性（executor.execute 事件键集 + report 形状）
 *
 * 另含（方言无关组）：
 *   - 登记表快照一致性（DIALECT_EXECUTION_CAPABILITIES 五方言齐全 / Q2.1 false 锁）
 *   - 缓存污染与失效边界（F2.7：upsert 改连接串不命中旧缓存；delete/ingestFiles 失效）
 *
 * 矩阵文档：tasks/phase0/T2.4-dialect-conformance-matrix.md。
 */

import type { DbDialectClient } from "./sqlGuard";
import { sqliteDialect } from "./sqliteDialect";
import { duckdbDialect } from "./duckdbDialect";
import { postgresDialect } from "./postgresDialect";
import { clickhouseDialect } from "./clickhouseDialect";
import { mysqlDialect } from "./mysqlDialect";
import { createDialectQueryExecutor } from "./dialectExecutor";
import {
  computeExecutorCacheKey,
  createReadOnlyQueryExecutor,
  type DialectQueryExecutor,
  type QueryExecutionReport,
  type ReadOnlyQueryExecutor,
} from "../../gateway/executor";
import { QueryCacheManager } from "../../gateway/queryCache";
import {
  DIALECT_EXECUTION_CAPABILITIES,
  DbDialectType,
  defaultPolicyFor,
  resolveQueryPolicy,
} from "../../gateway/policy";
import { createDatasourceManager } from "../../manager";
import type { DatasourceManager } from "../../manager";

/* ------------------------------------------------------------------ *
 * 公共夹具：真实方言执行器 + 编排执行器（manager.ensureExecutor 同构接线）
 * ------------------------------------------------------------------ */

/** 引擎 SQL 日志：直接在方言客户端对象上打桩（保持对象身份——duckdb/pg 的
 * WeakMap 连接反查依赖它，不可包一层新对象） */
function instrumentClient(client: DbDialectClient, log: string[]): DbDialectClient {
  const orig = client.query.bind(client);
  client.query = async (sql: string, params?: unknown[]) => {
    log.push(sql);
    return orig(sql, params);
  };
  return client;
}

interface ConformanceProfile {
  /** 异步可挂起长查询 SQL（取消/超时维度用）；null = 同步执行面（sqlite） */
  longRunningSql: string | null;
  /** 长查询在引擎 SQL 日志中的唯一标记（waitFor 在飞判定） */
  longRunningMarker: string | null;
  /** abort 后方言执行 promise 是否 settle（驱动取消路径真实存在） */
  driverSettlesOnAbort: boolean;
  /** 引擎级写语句（绕过编排词法的只读硬约束证据） */
  writeSql: string;
  /** 行数探测 SQL（写拒绝后数据零变更） */
  countSql: string;
}

interface ConformanceHarness {
  sourceId: string;
  dbType: DbDialectType;
  client: DbDialectClient;
  dialectExecutor: DialectQueryExecutor;
  executor: ReadOnlyQueryExecutor;
  cache: QueryCacheManager<unknown>;
  telemetryEvent: ReturnType<typeof vi.fn>;
  telemetryWarn: ReturnType<typeof vi.fn>;
  engineSqlLog: string[];
  profile: ConformanceProfile;
  dispose(): Promise<void>;
}

async function buildHarness(
  sourceId: string,
  dbType: DbDialectType,
  dialect: (typeof import("./dialect"))["DIALECTS"][keyof typeof import("./dialect")["DIALECTS"]] | typeof duckdbDialect,
  connectionString: string,
  profile: ConformanceProfile
): Promise<ConformanceHarness> {
  const engineSqlLog: string[] = [];
  const client = instrumentClient(await dialect.connect(connectionString), engineSqlLog);
  const cache = new QueryCacheManager<unknown>();
  const telemetryEvent = vi.fn();
  const telemetryWarn = vi.fn();

  const manager = {
    get: () => ({
      id: sourceId,
      name: sourceId,
      kind: "db",
      dbType,
      enabled: true,
      tools: [],
      connectionString,
    }),
    getDialectClient: () => ({ client, dbType }),
  } as unknown as DatasourceManager;

  // 与 manager.ensureExecutor（manager.ts:455-479）同构的接线：
  // 方言执行器按 source 绑定闭包 → 编排执行器持共享缓存与遥测
  const dialectExecutor = createDialectQueryExecutor(async () => ({ dialect, client }));
  const executor = createReadOnlyQueryExecutor({
    manager,
    cache,
    dialect: dialectExecutor,
    telemetry: { warn: telemetryWarn, event: telemetryEvent },
  });

  return {
    sourceId,
    dbType,
    client,
    dialectExecutor,
    executor,
    cache,
    telemetryEvent,
    telemetryWarn,
    engineSqlLog,
    profile,
    dispose: async () => {
      await client.close();
    },
  };
}

/* ------------------------------------------------------------------ *
 * 种子数据：50 行 orders（status 三值循环），五方言 fixture 各自建表灌数
 * ------------------------------------------------------------------ */

const SEED_ROWS = 50;
const ORDER_STATUSES = ["paid", "shipped", "refunded"] as const;

function seedValues(): string {
  return Array.from(
    { length: SEED_ROWS },
    (_, i) => `(${i + 1}, '${ORDER_STATUSES[i % 3]}', ${(i + 1) * 1.5})`
  ).join(",");
}

/* sqlite：读写 DatabaseSync 建 fixture，方言 readOnly:true 接入 */
async function setupSqlite(): Promise<ConformanceHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-sqlite-"));
  const dbFile = path.join(dir, "orders.db");
  const db = new DatabaseSync(dbFile);
  db.exec(
    `CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, amount REAL);
     INSERT INTO orders (id, status, amount) VALUES ${seedValues()}`
  );
  db.close();
  const harness = await buildHarness("conf_sqlite", "sqlite", sqliteDialect, dbFile, {
    longRunningSql: null, // node:sqlite 同步执行面：无「在飞」窗口（Q2.3 实测见矩阵 8）
    longRunningMarker: null,
    driverSettlesOnAbort: false,
    writeSql: "INSERT INTO orders (id, status, amount) VALUES (999, 'x', 1)",
    countSql: "SELECT COUNT(*) AS n FROM orders",
  });
  return {
    ...harness,
    dispose: async () => {
      await harness.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/* duckdb：读写实例建 fixture 后关闭，方言 access_mode=READ_ONLY 接入 */
async function setupDuckdb(): Promise<ConformanceHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-duckdb-"));
  const dbPath = path.join(dir, "orders.duckdb");
  const instance = await DuckDBInstance.create(dbPath);
  const conn = await instance.connect();
  await conn.run(
    `CREATE TABLE orders (id INTEGER, status VARCHAR, amount DOUBLE);
     INSERT INTO orders (id, status, amount) VALUES ${seedValues()}`
  );
  conn.closeSync();
  instance.closeSync();
  const harness = await buildHarness("conf_duckdb", "duckdb", duckdbDialect, dbPath, {
    longRunningSql: "SELECT sum(x) AS s FROM range(3000000000) t(x)",
    longRunningMarker: "range(3000000000)",
    driverSettlesOnAbort: true,
    writeSql: "INSERT INTO orders (id, status, amount) VALUES (999, 'x', 1)",
    countSql: "SELECT COUNT(*) AS n FROM orders",
  });
  return {
    ...harness,
    dispose: async () => {
      await harness.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/* postgres（门控）：pg Pool 直连建表灌数，方言 BEGIN READ ONLY 接入 */
async function setupPostgres(): Promise<ConformanceHarness> {
  const url = process.env.TEST_PG_URL as string;
  const admin = new Pool({ connectionString: url, max: 1 });
  const table = `gk_conf_orders_${Date.now()}`;
  await admin.query(
    `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, status TEXT, amount DOUBLE PRECISION)`
  );
  await admin.query(
    `INSERT INTO ${table} (id, status, amount) VALUES ${seedValues()}`
  );
  const harness = await buildHarness("conf_pg", "postgres", postgresDialect, url, {
    longRunningSql: "SELECT COUNT(*) FROM generate_series(1, 200000000)",
    longRunningMarker: "generate_series",
    driverSettlesOnAbort: true,
    writeSql: `INSERT INTO ${table} (id, status, amount) VALUES (999, 'x', 1)`,
    countSql: `SELECT COUNT(*) AS n FROM ${table}`,
  });
  return {
    ...harness,
    dispose: async () => {
      await harness.dispose();
      await admin.query(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
      await admin.end();
    },
  };
}

/* clickhouse（门控）：@clickhouse/client 直连建表灌数，方言 readonly=1 接入 */
async function setupClickhouse(): Promise<ConformanceHarness> {
  const url = process.env.TEST_CLICKHOUSE_URL as string;
  const admin = createChClient({ url });
  const table = `gk_conf_orders_${Date.now()}`;
  await admin.command({
    query: `CREATE TABLE ${table} (id UInt32, status String, amount Float64) ENGINE = MergeTree ORDER BY id`,
  });
  await admin.insert({
    table,
    format: "JSONEachRow",
    values: Array.from({ length: SEED_ROWS }, (_, i) => ({
      id: i + 1,
      status: ORDER_STATUSES[i % 3],
      amount: (i + 1) * 1.5,
    })),
  });
  const harness = await buildHarness("conf_ch", "clickhouse", clickhouseDialect, url, {
    longRunningSql: "SELECT count() FROM numbers(1000000000)",
    longRunningMarker: "numbers(",
    driverSettlesOnAbort: true,
    writeSql: `INSERT INTO ${table} VALUES (999, 'x', 1)`,
    countSql: `SELECT count() AS n FROM ${table}`,
  });
  return {
    ...harness,
    dispose: async () => {
      await harness.dispose();
      await admin
        .command({ query: `DROP TABLE IF EXISTS ${table}` })
        .catch(() => {});
      await admin.close();
    },
  };
}

/* mysql（门控）：mysql2 直连建表灌数，方言 READ ONLY 事务接入 */
async function setupMysql(): Promise<ConformanceHarness> {
  const url = process.env.TEST_MYSQL_URL as string;
  const admin = await mysql.createConnection(url);
  const table = `gk_conf_orders_${Date.now()}`;
  await admin.query(
    `CREATE TABLE ${table} (id INT PRIMARY KEY, status VARCHAR(32), amount DOUBLE)`
  );
  await admin.query(
    `INSERT INTO ${table} (id, status, amount) VALUES ${seedValues()}`
  );
  const harness = await buildHarness("conf_mysql", "mysql", mysqlDialect, url, {
    longRunningSql: "SELECT SLEEP(3) AS s",
    longRunningMarker: "SLEEP",
    driverSettlesOnAbort: false, // engine-timeout-only：无驱动取消路径（登记表）
    writeSql: `INSERT INTO ${table} (id, status, amount) VALUES (999, 'x', 1)`,
    countSql: `SELECT COUNT(*) AS n FROM ${table}`,
  });
  return {
    ...harness,
    dispose: async () => {
      await harness.dispose();
      await admin.query(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
      await admin.end();
    },
  };
}

/* ------------------------------------------------------------------ *
 * 矩阵装配：CI 自动跑 sqlite/duckdb；PG/CH/MySQL 门控（发布前容器矩阵）
 * ------------------------------------------------------------------ */

interface MatrixEntry {
  key: DbDialectType;
  /** 门控 env 变量名；undefined = CI 自动跑（无门控）。env 未设/为空 → 整组跳过 */
  gateEnv?: string;
  setup(): Promise<ConformanceHarness>;
}

const MATRIX: MatrixEntry[] = [
  { key: "sqlite", setup: setupSqlite },
  { key: "duckdb", setup: setupDuckdb },
  { key: "postgres", gateEnv: "TEST_PG_URL", setup: setupPostgres },
  { key: "clickhouse", gateEnv: "TEST_CLICKHOUSE_URL", setup: setupClickhouse },
  { key: "mysql", gateEnv: "TEST_MYSQL_URL", setup: setupMysql },
];

/** 统一断言矩阵体：对每个方言逐字执行同一套断言（conformance 形态） */
function runConformanceMatrix(entry: MatrixEntry): void {
  let h: ConformanceHarness;
  const agentQuery = () => defaultPolicyFor("agent-query");

  beforeEach(async () => {
    h = await entry.setup();
  }, 20_000);
  afterEach(async () => {
    if (h) await h.dispose();
  }, 20_000);

  it("矩阵 1 · 写拒绝（引擎只读）：绕过编排词法直达引擎仍被拒，数据零变更", async () => {
    const before = await h.dialectExecutor.execute({
      dbType: h.dbType,
      sql: h.profile.countSql,
      rowLimit: null,
    });
    const n0 = Number(before.rows[0]?.n);
    expect(n0).toBe(SEED_ROWS);

    // 方言执行器不再词法断言（F2.3 exactly-once：词法唯一归属编排层），
    // 写语句直达引擎——引擎级只读（readOnly 打开模式/READ ONLY 事务/readonly=1）是最后防线
    await expect(
      h.dialectExecutor.execute({
        dbType: h.dbType,
        sql: h.profile.writeSql,
        rowLimit: null,
      })
    ).rejects.toThrow();

    const after = await h.dialectExecutor.execute({
      dbType: h.dbType,
      sql: h.profile.countSql,
      rowLimit: null,
    });
    expect(Number(after.rows[0]?.n)).toBe(n0);
    // 引擎确实收到了写语句（不是被上层静默吞掉）
    expect(
      h.engineSqlLog.some((s) => /^\s*(insert|update|delete|create|drop)\b/i.test(s))
    ).toBe(true);
  }, 20_000);

  it("矩阵 2 · 编排层词法恰好一次：写语句/多语句拒绝且引擎零调用，尾分号归一放行", async () => {
    await expect(
      h.executor.execute(
        { sourceId: h.sourceId, sql: "DELETE FROM orders" },
        agentQuery()
      )
    ).rejects.toThrow(/安全限制/);
    await expect(
      h.executor.execute(
        { sourceId: h.sourceId, sql: "SELECT 1; SELECT 2" },
        agentQuery()
      )
    ).rejects.toThrow(/多个分号/);

    // 单个尾分号属归一语义（剥掉后放行），不是多语句
    const rep = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT 1 AS one;" },
      agentQuery()
    );
    expect(rep.rowCount).toBe(1);

    expect(
      h.engineSqlLog.some((s) => /delete\s+from|;\s*select\s+2/i.test(s))
    ).toBe(false);
    // 尾分号被剥掉后才到引擎（agent-query 默认行控会追加 LIMIT，前缀匹配排除
    // EXPLAIN 变体行）；归一 + 追加后的最终形态逐字落引擎
    expect(
      h.engineSqlLog.filter(
        (s) => !/^explain/i.test(s) && s.startsWith("SELECT 1 AS one")
      )
    ).toEqual(["SELECT 1 AS one\nLIMIT 200"]);
  }, 20_000);

  it("矩阵 3 · 行封顶 policy 生效（经 executor，append-if-missing）", async () => {
    // 无 LIMIT → 追加 LIMIT 5，真实引擎返回恰好 5 行
    const capped = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT id FROM orders ORDER BY id" },
      { ...agentQuery(), rowLimit: { semantics: "append-if-missing", maxRows: 5 } }
    );
    expect(capped.rowCount).toBe(5);
    expect(capped.rowLimitApplied).toBe("appended");
    expect(h.engineSqlLog.some((s) => s.endsWith("LIMIT 5"))).toBe(true);

    // 已有（更大的）LIMIT 原样保留，不收紧（append-if-missing 基线语义）
    const kept = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT id FROM orders ORDER BY id LIMIT 10000" },
      { ...agentQuery(), rowLimit: { semantics: "append-if-missing", maxRows: 5 } }
    );
    expect(kept.rowCount).toBe(SEED_ROWS);
    expect(kept.rowLimitApplied).toBe("none");
  }, 20_000);

  it("矩阵 4 · result bytes 上限：超限拒绝且不回写缓存（F2.6 第二层）", async () => {
    await expect(
      h.executor.execute(
        { sourceId: h.sourceId, sql: "SELECT id, status, amount FROM orders" },
        { ...agentQuery(), resultBytes: { maxSerializedResultBytes: 64 } }
      )
    ).rejects.toThrow(/maxSerializedResultBytes/);
    expect(h.telemetryWarn).toHaveBeenCalledWith(
      "executor.result-bytes-exceeded",
      expect.stringContaining("maxSerializedResultBytes")
    );
    // 超限载荷不回写缓存（避免缓存不可返回的载荷）
    expect(h.cache.size()).toBe(0);
  }, 20_000);

  it("矩阵 5 · purpose 默认表生效（sample/distinct/agent-query/schema-profile）", async () => {
    // sample：无 LIMIT 兜底收紧 3（C7）；bypass 不跑 EXPLAIN；缓存写
    const sampleSql = "SELECT id, status FROM orders";
    const sample = await h.executor.execute(
      { sourceId: h.sourceId, sql: sampleSql },
      defaultPolicyFor("sample")
    );
    expect(sample.rowCount).toBe(3);
    expect(sample.rowLimitApplied).toBe("appended");
    expect(h.engineSqlLog.some((s) => /^explain/i.test(s))).toBe(false);
    const sampleAgain = await h.executor.execute(
      { sourceId: h.sourceId, sql: sampleSql },
      defaultPolicyFor("sample")
    );
    expect(sampleAgain.cacheHit).toBe(true);

    // distinct：显式 LIMIT 201 哨兵保留；explain off；skipCache 不写共享实例（Q2.4）
    const distinctSql = "SELECT DISTINCT status FROM orders LIMIT 201";
    const distinct = await h.executor.execute(
      { sourceId: h.sourceId, sql: distinctSql },
      defaultPolicyFor("distinct")
    );
    expect(distinct.rowCount).toBeGreaterThan(0);
    expect(distinct.rowLimitApplied).toBe("none");
    expect(
      h.engineSqlLog.some((s) => /distinct/i.test(s) && !/^explain/i.test(s))
    ).toBe(true);
    expect(h.cache.size()).toBe(1); // distinct skipCache：不新增（sample 条目保留）
    const distinctAgain = await h.executor.execute(
      { sourceId: h.sourceId, sql: distinctSql },
      defaultPolicyFor("distinct")
    );
    expect(distinctAgain.cacheHit).toBe(false); // 直连，不进共享缓存

    // agent-query：EXPLAIN enforce 真实执行（五方言各自变体）；append 200；缓存写
    const agentSql = "SELECT status, COUNT(*) AS n FROM orders GROUP BY status";
    const agent = await h.executor.execute(
      { sourceId: h.sourceId, sql: agentSql },
      defaultPolicyFor("agent-query")
    );
    expect(agent.explainReport?.isValid).toBe(true);
    expect(agent.rowLimitApplied).toBe("appended");
    expect(agent.cacheHit).toBe(false);
    expect(h.cache.size()).toBe(2); // agent-query 默认缓存 on：新增 1 条

    // schema-profile：聚合不包裹（rowLimit null）+ estimate-only + cache off
    const probe = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT COUNT(*) AS n FROM orders" },
      defaultPolicyFor("schema-profile")
    );
    expect(probe.explainReport?.isValid).toBe(true);
    expect(probe.rowCount).toBe(1);
    expect(h.cache.size()).toBe(2); // skipCache：未新增条目
  }, 30_000);

  it("矩阵 6 · 缓存 key 含 policy revision：载荷字段翻 key，仅超时变化共享（F2.4）", async () => {
    const sql = "SELECT id FROM orders ORDER BY id";
    await h.executor.execute(
      { sourceId: h.sourceId, sql },
      { ...agentQuery(), rowLimit: { semantics: "append-if-missing", maxRows: 5 } }
    );
    // rowLimit 变化 → revision 变化 → 不命中旧条目
    await h.executor.execute(
      { sourceId: h.sourceId, sql },
      { ...agentQuery(), rowLimit: { semantics: "append-if-missing", maxRows: 10 } }
    );
    expect(h.cache.size()).toBe(2);
    const again5 = await h.executor.execute(
      { sourceId: h.sourceId, sql },
      { ...agentQuery(), rowLimit: { semantics: "append-if-missing", maxRows: 5 } }
    );
    expect(again5.cacheHit).toBe(true);

    // 仅 statementTimeoutMs 变化不翻 key（revision 只含 rowLimit/driverFetchLimit）
    const timeoutOnly = await h.executor.execute(
      { sourceId: h.sourceId, sql },
      {
        ...agentQuery(),
        rowLimit: { semantics: "append-if-missing", maxRows: 5 },
        statementTimeoutMs: 1234,
      }
    );
    expect(timeoutOnly.cacheHit).toBe(true);

    // 键形状直证：driverFetchLimit 参与 revision、SQL 哈希不变
    const k1 = computeExecutorCacheKey(
      h.sourceId,
      sql,
      undefined,
      resolveQueryPolicy({
        ...agentQuery(),
        resultBytes: { driverFetchLimit: { maxRows: 10 } },
      }).policy
    );
    const k2 = computeExecutorCacheKey(
      h.sourceId,
      sql,
      undefined,
      resolveQueryPolicy({
        ...agentQuery(),
        resultBytes: { driverFetchLimit: { maxRows: 20 } },
      }).policy
    );
    expect(k1.sqlHash).toBe(k2.sqlHash);
    expect(k1.paramsHash).not.toBe(k2.paramsHash);
  }, 20_000);

  it("矩阵 7 · 取消 signal 一等语义：入口即断 + 驱动机制实测 + 登记表逐字一致（F2.9）", async () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES[h.dbType];

    // (a) 入口已 abort：立即取消，方言零调用（引擎日志为空）
    const preAborted = new AbortController();
    preAborted.abort();
    const entry = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT 1 AS one", signal: preAborted.signal },
      agentQuery()
    );
    expect(entry.canceled).toBe(true);
    expect(h.engineSqlLog).toHaveLength(0);

    // (b) 方言层机制实测：signal 是否真正传导到引擎。
    // 注意须「在飞」中止——实测（TASK-111 探针）：启动前 interrupt 为 no-op，
    // 只有查询运行中的 interrupt 才会立即中止（duckdb Interrupted!）。
    if (h.profile.driverSettlesOnAbort) {
      const c2 = new AbortController();
      const pending = h.dialectExecutor.execute({
        dbType: h.dbType,
        sql: h.profile.longRunningSql as string,
        rowLimit: null,
        signal: c2.signal,
      });
      await vi.waitFor(() =>
        expect(
          h.engineSqlLog.some((s) => s.includes(h.profile.longRunningMarker as string))
        ).toBe(true)
      );
      await new Promise((r) => setTimeout(r, 200)); // 引擎确已进入执行
      c2.abort();
      await expect(pending).rejects.toThrow();
      // Q2.5 证据：取消后同一连接仍可复用（interrupt 只中止当前查询）
      const probe = await h.dialectExecutor.execute({
        dbType: h.dbType,
        sql: "SELECT 1 AS one",
        rowLimit: null,
      });
      expect(probe.rowCount).toBe(1);
    } else {
      // 无驱动取消路径的方言（mechanism none / engine-timeout-only）：
      // signal 不达引擎——短查询照常返回（进程侧 watchdog 是唯一兜底）
      const ignored = new AbortController();
      ignored.abort();
      const res = await h.dialectExecutor.execute({
        dbType: h.dbType,
        sql: "SELECT 1 AS one",
        rowLimit: null,
        signal: ignored.signal,
      });
      expect(res.rowCount).toBe(1);
    }

    // (c) 登记表一致性：cancel 遥测 mechanism/connectionAfterCancel 与登记表逐字一致
    if (h.profile.longRunningSql) {
      const c4 = new AbortController();
      const pending = h.executor.execute(
        { sourceId: h.sourceId, sql: h.profile.longRunningSql, signal: c4.signal },
        { ...agentQuery(), statementTimeoutMs: 30_000 }
      );
      await vi.waitFor(() =>
        expect(
          h.engineSqlLog.some((s) => s.includes(h.profile.longRunningMarker as string))
        ).toBe(true)
      );
      await new Promise((r) => setTimeout(r, 150)); // 确保引擎已在飞
      c4.abort();
      const rep = await pending;
      expect(rep.canceled).toBe(true);
      expect(h.telemetryEvent).toHaveBeenCalledWith(
        "executor.cancel",
        expect.objectContaining({
          phase: "during-execution",
          mechanism: caps.cancel.mechanism,
          connectionAfterCancel: caps.cancel.connectionAfterCancel,
        })
      );
    } else {
      expect(h.telemetryEvent).toHaveBeenCalledWith(
        "executor.cancel",
        expect.objectContaining({
          phase: "before-execution",
          mechanism: caps.cancel.mechanism,
          connectionAfterCancel: caps.cancel.connectionAfterCancel,
        })
      );
    }
  }, 40_000);

  it("矩阵 8 · 超时防线真实引擎收口（异步：竞速生效；sqlite：同步盲区实证 Q2.3）", async () => {
    if (h.profile.longRunningSql) {
      const t0 = Date.now();
      // watchdog（编排层）或引擎级超时（方言层）竞速获胜——任一防线收口即合格
      await expect(
        h.executor.execute(
          { sourceId: h.sourceId, sql: h.profile.longRunningSql },
          { ...agentQuery(), statementTimeoutMs: 200 }
        )
      ).rejects.toThrow(/兜底超时|安全限制|interrupt|cancel/i);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } else {
      // sqlite 实测结论（Q2.3）：node:sqlite 同步执行面阻塞事件循环，
      // watchdog Promise.race 的定时器无法在语句运行期间触发——查询耗时
      // 超过 statementTimeoutMs 仍成功完成。watchdog 只能约束未决 async，
      // 长查询防线缺失为已测量事实（矩阵文档回填 Q2.3）。
      const heavy =
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000000) " +
        "SELECT count(*) AS n FROM c";
      const rep = await h.executor.execute(
        { sourceId: h.sourceId, sql: heavy },
        { ...agentQuery(), statementTimeoutMs: 30 }
      );
      expect(rep.rowCount).toBe(1);
      expect(rep.durationMs).toBeGreaterThanOrEqual(30);
      expect(rep.degraded?.engineTimeout).toContain("零超时");
    }
  }, 40_000);

  it("矩阵 9 · telemetry report 字段完整性（executor.execute 键集 + report 形状）", async () => {
    const rep: QueryExecutionReport = await h.executor.execute(
      { sourceId: h.sourceId, sql: "SELECT id FROM orders ORDER BY id LIMIT 4" },
      agentQuery()
    );
    // report 形状（rowsReturned ↔ rowCount / duration / cacheHit / cancelled ↔ canceled）
    expect(rep.rows).toHaveLength(4);
    expect(rep.rowCount).toBe(4);
    expect(rep.cacheHit).toBe(false);
    expect(rep.canceled).toBe(false);
    expect(typeof rep.durationMs).toBe("number");
    expect(rep.durationMs).toBeGreaterThanOrEqual(0);
    expect(rep.rowLimitApplied).toBe("none");

    // 遥测事件键集（冻结词汇；矩阵文档记录与任务卡命名的对照）
    const evt = h.telemetryEvent.mock.calls.find(
      (c) => c[0] === "executor.execute"
    )?.[1] as Record<string, unknown>;
    expect(evt).toBeDefined();
    expect(Object.keys(evt).sort()).toEqual(
      [
        "cacheHit",
        "canceled",
        "dbType",
        "degradedKeys",
        "durationMs",
        "explainMode",
        "policyOverrides",
        "purpose",
        "rowLimitApplied",
        "sourceId",
      ].sort()
    );
    expect(evt).toMatchObject({
      purpose: "agent-query",
      sourceId: h.sourceId,
      dbType: h.dbType,
      cacheHit: false,
      canceled: false,
    });
  }, 20_000);
}

for (const entry of MATRIX) {
  // CI 自动跑（无 gateEnv）；env 已设且非空才激活（发布前容器矩阵）
  const shouldRun =
    entry.gateEnv === undefined || Boolean(process.env[entry.gateEnv]);
  const d = describe.skipIf(!shouldRun);
  d(
    `方言 conformance 矩阵 · ${entry.key}` +
      (shouldRun ? "" : `（门控未触发：${entry.gateEnv} 未设置，发布前容器矩阵执行）`),
    () => {
      runConformanceMatrix(entry);
    }
  );
}

/* ------------------------------------------------------------------ *
 * 登记表快照一致性（RFC §3.6 / DIALECT_EXECUTION_CAPABILITIES）
 * ------------------------------------------------------------------ */

describe("登记表快照一致性（RFC §3.6 / F2.9）", () => {
  it("五方言登记齐全；Q2.1 定案前 supportsEnforceRowWrap 一律 false", () => {
    expect(Object.keys(DIALECT_EXECUTION_CAPABILITIES).sort()).toEqual([
      "clickhouse",
      "duckdb",
      "mysql",
      "postgres",
      "sqlite",
    ]);
    for (const [dbType, caps] of Object.entries(DIALECT_EXECUTION_CAPABILITIES)) {
      expect(caps.supportsEnforceRowWrap).toBe(false);
      expect(["discard", "reset", "reuse"]).toContain(
        caps.cancel.connectionAfterCancel
      );
      // 结构冻结：cancel/explain/statementTimeout 三面齐全
      expect(typeof caps.cancel.supportsAbort).toBe("boolean");
      expect(caps.cancel.mechanism.length).toBeGreaterThan(0);
      expect(typeof caps.explain.supported).toBe("boolean");
      expect(typeof caps.statementTimeout.supported).toBe("boolean");
      expect((["postgres", "mysql", "sqlite", "clickhouse", "duckdb"] as string[]).includes(dbType)).toBe(true);
    }
  });

  it("sqlite：零超时登记 + watchdog 同步盲区注记（TASK-111 实测回填）", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.sqlite;
    expect(caps.cancel.supportsAbort).toBe(false);
    expect(caps.cancel.mechanism).toBe("none");
    expect(caps.statementTimeout.supported).toBe(false);
    // 矩阵 8 的实测证据固化：watchdog 无法抢占 node:sqlite 同步执行面
    expect(caps.statementTimeout.note).toContain("同步执行面");
  });

  it("mysql：pinning/MariaDB 失配保留「待真实驱动验证」注记（TEST_MYSQL_URL 未触发时不得漂移）", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.mysql;
    expect(caps.cancel.supportsAbort).toBe(false);
    expect(caps.cancel.mechanism).toBe("engine-timeout-only");
    expect(caps.statementTimeout.note).toContain("待真实驱动验证");
    expect(caps.statementTimeout.note).toContain("max_statement_time");
  });
});

/* ------------------------------------------------------------------ *
 * 缓存污染与失效边界（F2.7 / manager 配置写面单 owner）
 * 真实 manager 接线（configPath 隔离 tmpdir）+ 真实 sqlite/duckdb 引擎
 * ------------------------------------------------------------------ */

describe("缓存污染与失效边界（F2.7 修复验证）", () => {
  it("upsert 改连接串后旧缓存不得命中（真实 sqlite 双库切换）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-mgr-upsert-"));
    try {
      const fileA = path.join(dir, "a.db");
      const fileB = path.join(dir, "b.db");
      for (const [file, rows] of [
        [fileA, 50],
        [fileB, 7],
      ] as const) {
        const db = new DatabaseSync(file);
        db.exec(`CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT)`);
        db.exec(
          `INSERT INTO orders (id, status) VALUES ${Array.from(
            { length: rows },
            (_, i) => `(${i + 1}, 'v')`
          ).join(",")}`
        );
        db.close();
      }

      const manager = createDatasourceManager({
        configPath: path.join(dir, "config.json"),
        filesDir: path.join(dir, "files"),
        schemaCardsDir: path.join(dir, "cards"),
      });
      manager.upsert({
        id: "conf_db",
        name: "Conformance DB",
        kind: "db",
        dbType: "sqlite",
        enabled: true,
        connectionString: `sqlite:${fileA}`,
      });

      const sql = "SELECT COUNT(*) AS n FROM orders";
      const r1 = await manager.executeWithPurpose("conf_db", "agent-query", { sql });
      expect(r1.cacheHit).toBe(false);
      expect(Number(r1.rows[0]?.n)).toBe(50);
      const r2 = await manager.executeWithPurpose("conf_db", "agent-query", { sql });
      expect(r2.cacheHit).toBe(true);

      // F2.7 核心：同 id 改连接串（配置写面）→ 失效单 owner 清空该 sourceId 缓存
      manager.upsert({
        id: "conf_db",
        name: "Conformance DB",
        kind: "db",
        dbType: "sqlite",
        enabled: true,
        connectionString: `sqlite:${fileB}`,
      });
      expect(manager.getQueryCache?.()?.size()).toBe(0);
      const r3 = await manager.executeWithPurpose("conf_db", "agent-query", { sql });
      expect(r3.cacheHit).toBe(false);
      expect(Number(r3.rows[0]?.n)).toBe(7);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("delete 后 sourceId 前缀缓存清空，再执行报未就绪", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-mgr-delete-"));
    try {
      const dbFile = path.join(dir, "a.db");
      const db = new DatabaseSync(dbFile);
      db.exec(
        `CREATE TABLE orders (id INTEGER PRIMARY KEY);
         INSERT INTO orders (id) VALUES (1),(2),(3)`
      );
      db.close();

      const manager = createDatasourceManager({
        configPath: path.join(dir, "config.json"),
        filesDir: path.join(dir, "files"),
        schemaCardsDir: path.join(dir, "cards"),
      });
      manager.upsert({
        id: "conf_del",
        name: "Del DB",
        kind: "db",
        dbType: "sqlite",
        enabled: true,
        connectionString: `sqlite:${dbFile}`,
      });
      const sql = "SELECT COUNT(*) AS n FROM orders";
      await manager.executeWithPurpose("conf_del", "agent-query", { sql });
      expect(manager.getQueryCache?.()?.size()).toBeGreaterThan(0);

      manager.delete("conf_del");
      expect(manager.getQueryCache?.()?.size()).toBe(0);
      await expect(
        manager.executeWithPurpose("conf_del", "agent-query", { sql })
      ).rejects.toThrow(/未就绪/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("ingestFiles 重灌同表后旧缓存不得命中（真实 duckdb 文件源数据版本切换）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-mgr-ingest-"));
    try {
      const manager = createDatasourceManager({
        configPath: path.join(dir, "config.json"),
        filesDir: path.join(dir, "files"),
        schemaCardsDir: path.join(dir, "cards"),
      });
      manager.upsert({ id: "conf_csv", name: "Conformance CSV", kind: "file", enabled: true });
      await manager.ingestFiles("conf_csv", [
        {
          name: "gkconf.csv",
          data: Buffer.from("id,status\n1,paid\n2,shipped\n3,refunded\n", "utf8"),
        },
      ]);
      const sql = "SELECT COUNT(*) AS n FROM gkconf";
      const r1 = await manager.executeWithPurpose("conf_csv", "agent-query", { sql });
      expect(r1.cacheHit).toBe(false);
      expect(Number(r1.rows[0]?.n)).toBe(3);
      const r2 = await manager.executeWithPurpose("conf_csv", "agent-query", { sql });
      expect(r2.cacheHit).toBe(true);

      // 数据版本推进（同文件名重灌）→ 旧缓存失效，新版本可查
      await manager.ingestFiles("conf_csv", [
        {
          name: "gkconf.csv",
          data: Buffer.from(
            "id,status\n1,paid\n2,shipped\n3,refunded\n4,paid\n5,shipped\n",
            "utf8"
          ),
        },
      ]);
      const r3 = await manager.executeWithPurpose("conf_csv", "agent-query", { sql });
      expect(r3.cacheHit).toBe(false);
      expect(Number(r3.rows[0]?.n)).toBe(5);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 40_000);
});
