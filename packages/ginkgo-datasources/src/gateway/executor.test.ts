import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ReadOnlyQueryExecutor 编排层单测。
 * 方言执行层以 mock 承载（真实方言实现接入归 TASK-109）；
 * 本文件断言双层 exactly-once（F2.3）：词法/EXPLAIN/缓存只发生一次，
 * 且策略面（F2.5）、字节三层（F2.6）、取消一等语义（F2.9）按冻结契约工作。
 */

// 词法断言计数 spy：包装既有实现（行为零变化），验证「编排层恰好一次」
vi.mock("../connectors/db/sqlGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../connectors/db/sqlGuard")>();
  return { ...actual, assertReadOnlySql: vi.fn(actual.assertReadOnlySql) };
});

import { assertReadOnlySql } from "../connectors/db/sqlGuard";
import type { DatasourceManager } from "../manager";
import { QueryCacheManager } from "./queryCache";
import {
  computeExecutorCacheKey,
  createReadOnlyQueryExecutor,
  type DialectExecutionRequest,
  type DialectExecutionResult,
  type ExecutorDeps,
  type QueryRequest,
} from "./executor";
import { QueryPolicyError, resolveQueryPolicy, type QueryPolicy } from "./policy";

const assertSpy = vi.mocked(assertReadOnlySql);

interface Fixture {
  executor: ReturnType<typeof createReadOnlyQueryExecutor>;
  cache: QueryCacheManager<unknown>;
  dialectExecute: ReturnType<typeof vi.fn>;
  dialectRequests: DialectExecutionRequest[];
  explainQuery: ReturnType<typeof vi.fn>;
  telemetryWarn: ReturnType<typeof vi.fn>;
  telemetryEvent: ReturnType<typeof vi.fn>;
  setDialectImpl(
    impl: (req: DialectExecutionRequest) => Promise<DialectExecutionResult>
  ): void;
}

interface FixtureOptions {
  conf?: Record<string, unknown>;
  /** null = manager 无方言客户端（EXPLAIN 降级路径）；缺省 = 提供可用的 EXPLAIN 客户端 */
  dialectClient?: { client: { query: ReturnType<typeof vi.fn> }; dbType: string } | null;
  explainDbType?: string;
}

function setup(opts: FixtureOptions = {}): Fixture {
  const telemetryWarn = vi.fn();
  const telemetryEvent = vi.fn();
  const telemetry = { warn: telemetryWarn, event: telemetryEvent };
  const cache = new QueryCacheManager<unknown>();

  const explainQuery = vi.fn(async () => ({ rows: [], rowCount: 0 }));
  const manager = {
    get: vi.fn(() => opts.conf ?? {
      id: "pg_main",
      name: "PG Main",
      kind: "db",
      dbType: "postgres",
      enabled: true,
      tools: [],
      connectionString: "postgresql://localhost/main",
    }),
    getDialectClient: vi.fn(() =>
      opts.dialectClient === null
        ? undefined
        : { client: { query: explainQuery }, dbType: opts.explainDbType ?? "postgres" }
    ),
  } as unknown as DatasourceManager;

  const dialectRequests: DialectExecutionRequest[] = [];
  let impl: (req: DialectExecutionRequest) => Promise<DialectExecutionResult> = async () => ({
    rows: [{ id: 1 }],
    rowCount: 1,
    rowLimitApplied: "none",
  });
  const dialectExecute = vi.fn((req: DialectExecutionRequest) => {
    dialectRequests.push(req);
    return impl(req);
  });

  const deps: ExecutorDeps = { manager, cache, dialect: { execute: dialectExecute }, telemetry };
  return {
    executor: createReadOnlyQueryExecutor(deps),
    cache,
    dialectExecute,
    dialectRequests,
    explainQuery,
    telemetryWarn,
    telemetryEvent,
    setDialectImpl: (fn) => {
      impl = fn;
    },
  };
}

const agentPolicy = { readOnly: true, purpose: "agent-query" } as const;

beforeEach(() => {
  assertSpy.mockClear();
});

describe("编排层 exactly-once（F2.3 双层职责表）", () => {
  it("#1 词法只读断言在编排层恰好发生一次，方言层收到的是断言后的 SQL", async () => {
    const f = setup();
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "  SELECT id FROM users  " },
      agentPolicy
    );
    expect(report.rowCount).toBe(1);
    expect(assertSpy).toHaveBeenCalledTimes(1);
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
    // 方言层收到 trim 后的 SQL（归一后的执行载荷）
    expect(f.dialectRequests[0].sql).toBe("SELECT id FROM users");
  });

  it("#1 FOR UPDATE 报错归属修正（T0.2 §4.7），方言层不被调用", async () => {
    const f = setup();
    await expect(
      f.executor.execute(
        { sourceId: "pg_main", sql: "SELECT id FROM users FOR UPDATE" },
        agentPolicy
      )
    ).rejects.toThrow(/\[FOR UPDATE\/SHARE\]/);
    expect(f.dialectExecute).not.toHaveBeenCalled();
  });

  it("#4 EXPLAIN 预检恰好一次，且真实执行不经 dialectClient.query（不双跑）", async () => {
    const f = setup();
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    expect(f.explainQuery).toHaveBeenCalledTimes(1);
    expect(String(f.explainQuery.mock.calls[0][0])).toMatch(
      /^EXPLAIN \(FORMAT JSON\)/
    );
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
    expect(report.explainReport).toBeDefined();
    expect(report.explainReport?.isValid).toBe(true);
  });

  it("#4 EXPLAIN 判定 SQL 本身非法（enforce）→ 拦截，方言层不执行", async () => {
    const f = setup();
    f.explainQuery.mockRejectedValueOnce(
      new Error('relation "missing_table" does not exist')
    );
    await expect(
      f.executor.execute(
        { sourceId: "pg_main", sql: "SELECT * FROM missing_table" },
        agentPolicy
      )
    ).rejects.toThrow(/预检失败/);
    expect(f.dialectExecute).not.toHaveBeenCalled();
  });

  it("#4 EXPLAIN 基础设施异常 → fail-open 放行 + degraded.explain 可观测 + warn 遥测（C5/F2.8）", async () => {
    const f = setup();
    f.explainQuery.mockRejectedValueOnce(new Error("connection refused"));
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    expect(report.degraded?.explain).toBeTruthy();
    expect(f.telemetryWarn).toHaveBeenCalledWith(
      "executor.explain-degraded",
      expect.stringContaining("EXPLAIN")
    );
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
  });

  it("#4 estimate-only（schema-profile）：超预算仅 advisory，永不拦截", async () => {
    const f = setup({ explainDbType: "clickhouse" });
    f.explainQuery.mockResolvedValueOnce({
      rows: [{ estimate: "rows: 99999999" }],
      rowCount: 1,
    });
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT COUNT(*) FROM events" },
      { readOnly: true, purpose: "schema-profile" }
    );
    expect(report.explainReport?.exceedsBudget).toBe(true);
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
    expect(report.rowCount).toBe(1);
  });

  it("bypass（sample 默认）完全跳过 EXPLAIN", async () => {
    const f = setup();
    await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT * FROM users LIMIT 3" },
      { readOnly: true, purpose: "sample" }
    );
    expect(f.explainQuery).not.toHaveBeenCalled();
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
  });

  it("#3 缓存查/写恰好一次：命中后不再执行方言、不再跑 EXPLAIN（F2.4）", async () => {
    const f = setup();
    const first = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    expect(first.cacheHit).toBe(false);

    const second = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    expect(second.cacheHit).toBe(true);
    expect(second.cachedAt).toBeDefined();
    expect(second.rowCount).toBe(1);
    expect(f.dialectExecute).toHaveBeenCalledTimes(1);
    expect(f.explainQuery).toHaveBeenCalledTimes(1);
    expect(f.cache.size()).toBe(1);
  });

  it("#3 skipCache 策略每次直连且不写缓存", async () => {
    const f = setup();
    const policy: QueryPolicy = {
      readOnly: true,
      purpose: "agent-query",
      cache: { skipCache: true },
    };
    await f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, policy);
    await f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, policy);
    expect(f.dialectExecute).toHaveBeenCalledTimes(2);
    expect(f.cache.size()).toBe(0);
  });

  it("#3 policy revision 进缓存 key：rowLimit 不同则不共享条目（F2.4）", async () => {
    const f = setup();
    await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      { readOnly: true, purpose: "agent-query", rowLimit: { semantics: "append-if-missing", maxRows: 100 } }
    );
    expect(f.dialectExecute).toHaveBeenCalledTimes(2);
    expect(f.cache.size()).toBe(2);
  });

  it("方言层错误原样透传（不吞错、不降级）", async () => {
    const f = setup();
    f.setDialectImpl(async () => {
      throw new Error("boom from dialect");
    });
    await expect(
      f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, agentPolicy)
    ).rejects.toThrow("boom from dialect");
  });
});

describe("policy 校验与遥测单点（#11）", () => {
  it("readOnly 非 true 在 executor 入口即拒（策略面唯一入口校验）", async () => {
    const f = setup();
    await expect(
      f.executor.execute(
        { sourceId: "pg_main", sql: "SELECT 1" },
        { readOnly: false as true, purpose: "agent-query" }
      )
    ).rejects.toThrowError(QueryPolicyError);
    expect(f.dialectExecute).not.toHaveBeenCalled();
    expect(f.cache.size()).toBe(0);
  });

  it("bypass 越权（agent-query）被拒（§3.5 purpose 授权）", async () => {
    const f = setup();
    await expect(
      f.executor.execute(
        { sourceId: "pg_main", sql: "SELECT 1" },
        { readOnly: true, purpose: "agent-query", explain: { mode: "bypass" } }
      )
    ).rejects.toThrowError(QueryPolicyError);
    expect(f.dialectExecute).not.toHaveBeenCalled();
  });

  it("trusted policy override 发遥测事件（§3.5）", async () => {
    const f = setup();
    await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT 1" },
      { readOnly: true, purpose: "agent-query", cache: { skipCache: false, ttlMs: 1_000 } }
    );
    expect(f.telemetryEvent).toHaveBeenCalledWith(
      "executor.policy-override",
      expect.objectContaining({ purpose: "agent-query", overrides: expect.arrayContaining(["cache.ttlMs"]) })
    );
  });

  it("source 未就绪/未启用 → 拒绝 + warn 遥测", async () => {
    const f = setup({
      conf: { id: "pg_main", kind: "db", dbType: "postgres", enabled: false },
    });
    await expect(
      f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, agentPolicy)
    ).rejects.toThrow(/未就绪或未启用/);
    expect(f.telemetryWarn).toHaveBeenCalledWith(
      "executor.source-not-ready",
      expect.stringContaining("pg_main")
    );
    expect(f.dialectExecute).not.toHaveBeenCalled();
  });

  it("执行结果遥测单点发射（purpose/cacheHit/rowLimitApplied/explainMode）", async () => {
    const f = setup();
    await f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, agentPolicy);
    expect(f.telemetryEvent).toHaveBeenCalledWith(
      "executor.execute",
      expect.objectContaining({
        purpose: "agent-query",
        sourceId: "pg_main",
        dbType: "postgres",
        cacheHit: false,
        canceled: false,
        rowLimitApplied: "none",
        explainMode: "enforce",
      })
    );
  });
});

describe("结果字节三层（F2.6）与行控决策下传（§3.3 #2/#8）", () => {
  it("driverFetchLimit/rowLimit/statementTimeout 决策下传方言层接口", async () => {
    const f = setup();
    await f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, agentPolicy);
    expect(f.dialectRequests[0]).toMatchObject({
      dbType: "postgres",
      rowLimit: { semantics: "append-if-missing", maxRows: 200 },
      driverFetchLimit: { maxRows: 10_000 },
      statementTimeoutMs: 5_000,
    });
  });

  it("schema-profile 行控不适用聚合：rowLimit=null 下传（Q2.1 关联）", async () => {
    const f = setup();
    await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT COUNT(*) FROM events" },
      { readOnly: true, purpose: "schema-profile" }
    );
    expect(f.dialectRequests[0].rowLimit).toBeNull();
  });

  it("maxSerializedResultBytes 超限强制拒绝，超限载荷不回写缓存", async () => {
    const f = setup();
    f.setDialectImpl(async () => ({
      rows: [{ blob: "x".repeat(2_000_000) }],
      rowCount: 1,
      rowLimitApplied: "none",
    }));
    await expect(
      f.executor.execute({ sourceId: "pg_main", sql: "SELECT 1" }, agentPolicy)
    ).rejects.toThrow(/maxSerializedResultBytes/);
    expect(f.telemetryWarn).toHaveBeenCalledWith(
      "executor.result-bytes-exceeded",
      expect.stringContaining("maxSerializedResultBytes")
    );
    expect(f.cache.size()).toBe(0);
  });

  it("缓存命中路径同样强制序列化上限（执行器永不返回超限载荷）", async () => {
    const f = setup();
    const sql = "SELECT id FROM users";
    await f.executor.execute({ sourceId: "pg_main", sql }, agentPolicy);
    // 手动向同一 revision key 塞入超限载荷（模拟历史条目）
    const { policy } = resolveQueryPolicy(agentPolicy);
    const key = computeExecutorCacheKey("pg_main", sql, undefined, policy);
    f.cache.set(key, { rows: [{ blob: "x".repeat(2_000_000) }], rowCount: 1 });
    await expect(
      f.executor.execute({ sourceId: "pg_main", sql }, agentPolicy)
    ).rejects.toThrow(/maxSerializedResultBytes/);
  });

  it("方言层回报 rowLimitApplied 透传进 report", async () => {
    const f = setup();
    f.setDialectImpl(async () => ({
      rows: [{ id: 1 }],
      rowCount: 1,
      rowLimitApplied: "appended",
    }));
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT id FROM users" },
      agentPolicy
    );
    expect(report.rowLimitApplied).toBe("appended");
  });
});

describe("取消 signal 一等语义（F2.9）", () => {
  it("入口已 abort：立即取消，方言层零调用，遥测记录 before-execution", async () => {
    const f = setup();
    const controller = new AbortController();
    controller.abort();
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT 1", signal: controller.signal },
      agentPolicy
    );
    expect(report.canceled).toBe(true);
    expect(report.rows).toEqual([]);
    expect(f.dialectExecute).not.toHaveBeenCalled();
    expect(f.telemetryEvent).toHaveBeenCalledWith(
      "executor.cancel",
      expect.objectContaining({ phase: "before-execution" })
    );
  });

  it("执行中 abort：signal 传导方言层，连接处置按登记表裁决（clickhouse http-abort/reuse）", async () => {
    const f = setup({
      conf: { id: "ch_main", name: "CH", kind: "db", dbType: "clickhouse", enabled: true, tools: [], connectionString: "" },
      dialectClient: null,
    });
    f.setDialectImpl(() => new Promise(() => {})); // 在飞永不返回
    const controller = new AbortController();
    const pending = f.executor.execute(
      { sourceId: "ch_main", sql: "SELECT 1", signal: controller.signal },
      { readOnly: true, purpose: "gateway-query" }
    );
    await vi.waitFor(() => expect(f.dialectExecute).toHaveBeenCalledTimes(1));
    expect(f.dialectRequests[0].signal).toBe(controller.signal);
    controller.abort();
    const report = await pending;
    expect(report.canceled).toBe(true);
    expect(f.telemetryEvent).toHaveBeenCalledWith(
      "executor.cancel",
      expect.objectContaining({
        phase: "during-execution",
        mechanism: "http-abort",
        connectionAfterCancel: "reuse",
      })
    );
  });

  it("正常完成 report.canceled=false（取消位显式）", async () => {
    const f = setup();
    const report = await f.executor.execute(
      { sourceId: "pg_main", sql: "SELECT 1" },
      agentPolicy
    );
    expect(report.canceled).toBe(false);
  });
});

describe("进程侧兜底 watchdog（§3.3 #6 编排层独占）", () => {
  it("超过 statementTimeoutMs → 拒绝并 warn 遥测（引擎变量名差异无关）", async () => {
    const f = setup();
    f.setDialectImpl(() => new Promise(() => {})); // 模拟无引擎超时的方言挂死
    await expect(
      f.executor.execute(
        { sourceId: "pg_main", sql: "SELECT 1" },
        { readOnly: true, purpose: "agent-query", statementTimeoutMs: 30 }
      )
    ).rejects.toThrow(/兜底超时/);
    expect(f.telemetryWarn).toHaveBeenCalledWith(
      "executor.watchdog-timeout",
      expect.stringContaining("30ms")
    );
  });

  it("引擎级超时不支持的方言（sqlite）→ degraded.engineTimeout 注记（F2.8）", async () => {
    const f = setup({
      conf: { id: "lite", name: "Lite", kind: "db", dbType: "sqlite", enabled: true, tools: [], connectionString: "" },
      dialectClient: null,
    });
    const report = await f.executor.execute(
      { sourceId: "lite", sql: "SELECT 1" },
      { readOnly: true, purpose: "sample" }
    );
    expect(report.degraded?.engineTimeout).toContain("零超时");
  });

  it("未知方言（无能力登记）→ degraded.engineTimeout 注记，watchdog 兜底", async () => {
    const f = setup({
      conf: { id: "odd", name: "Odd", kind: "db", dbType: "oracle", enabled: true, tools: [], connectionString: "" },
      dialectClient: null,
    });
    const report = await f.executor.execute(
      { sourceId: "odd", sql: "SELECT 1" },
      { readOnly: true, purpose: "sample" }
    );
    expect(report.degraded?.engineTimeout).toContain("未知方言");
  });
});

describe("模型面白名单（F2.5/C2）", () => {
  it("req 上混入策略键（skipCache 等）不被读取——策略只能来自 policy 对象", async () => {
    const f = setup();
    const poisoned = {
      sourceId: "pg_main",
      sql: "SELECT id FROM users",
      skipCache: true,
      bypassExplain: true,
      cacheTtlMs: 1,
    } as unknown as QueryRequest;
    const first = await f.executor.execute(poisoned, agentPolicy);
    const second = await f.executor.execute(poisoned, agentPolicy);
    // 策略键被无视：默认 policy 缓存 on → 第二次命中；EXPLAIN（enforce）未 bypass
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(f.explainQuery).toHaveBeenCalledTimes(1);
  });

  it("QueryRequest 键形状 = 模型白名单 {sql,params} + 传输字段（类型约束运行时投影）", () => {
    const req: QueryRequest = { sourceId: "pg_main", sql: "SELECT 1", params: [1] };
    expect(Object.keys(req).every((k) =>
      (["sourceId", "sql", "params", "signal"] as const).includes(k as "sourceId")
    )).toBe(true);
  });
});
