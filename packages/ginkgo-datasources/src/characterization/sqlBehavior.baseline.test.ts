/**
 * SQL 行为 characterization 基线测试（Phase 0 / T0.2 建；TASK-109 迁移后更新）。
 *
 * ⚠️ 本文件只锁基线，勿当作目标语义。基线随迁移有意变化时逐组改写并标注裁决。
 *
 * 锁定对象：
 * - assertReadOnlySql / enforceRowLimit / guardReadOnlySql：词法与行封顶原语
 *   行为不变（唯一归属**编排层**——F2.3 exactly-once，方言层已不再调用）；
 *   仅无 LIMIT 追加 200 / 已有大 LIMIT 不收紧的现状语义保持
 * - executeSqlWithGuards：缓存命中短路 / EXPLAIN 降级 fail-open / 语法拦截 /
 *   预算熔断 / bypassExplain 直通 / 回写缓存
 * - QueryGateway.executeQuery（TASK-109 迁移裁决，lead 2026-12-25）：原锁
 *   「共享管线 + raw callTool 直发」双段链；现按冻结契约 F2.1/F2.4/F2.5
 *   改锁新链委托契约——executeQuery 委托 manager.executeWithPurpose
 *   （purpose=gateway-query）、历史策略字段不透传、缓存单实例。
 *   旧双段链语义由 git 历史与本注释承载，不再回归。
 * - QueryGateway.describeTableResource：样本 SQL 固定 `SELECT * FROM <t> LIMIT 3`
 *   语义平移至统一执行器 purpose=sample。
 *
 * mock 方式参照 gateway/queryGateway.test.ts 与 gateway/explainGuard.test.ts 的既有模式。
 */
import { describe, it, expect, vi } from "vitest";
import {
  assertReadOnlySql,
  enforceRowLimit,
  guardReadOnlySql,
} from "../connectors/db/sqlGuard";
import { executeSqlWithGuards } from "../gateway/queryPipeline";
import { QueryCacheManager, computeQueryHashKey } from "../gateway/queryCache";
import type { DbDialectClient } from "../connectors/db/sqlGuard";
import { QueryGateway } from "../gateway/queryGateway";
import type { DatasourceManager } from "../manager";

// ---------- assertReadOnlySql 词法只读断言 ----------

describe("characterization: assertReadOnlySql 当前基线", () => {
  it("允许 SELECT 与 WITH 开头的只读查询", () => {
    expect(() => assertReadOnlySql("SELECT 1")).not.toThrow();
    expect(() =>
      assertReadOnlySql("  SELECT id FROM users WHERE name = 'x'  ")
    ).not.toThrow();
    expect(() =>
      assertReadOnlySql("WITH t AS (SELECT 1) SELECT * FROM t")
    ).not.toThrow();
  });

  it("拒绝非 SELECT/WITH 开头的写语句（含白空格前缀）", () => {
    expect(() => assertReadOnlySql("DELETE FROM users")).toThrow(/安全限制/);
    expect(() => assertReadOnlySql("UPDATE users SET id = 1")).toThrow(
      /安全限制/
    );
    expect(() => assertReadOnlySql("INSERT INTO users VALUES (1)")).toThrow(
      /安全限制/
    );
    expect(() => assertReadOnlySql("DROP TABLE users")).toThrow(/安全限制/);
    expect(() => assertReadOnlySql("CREATE TABLE t (id int)")).toThrow(
      /安全限制/
    );
    expect(() => assertReadOnlySql("TRUNCATE users")).toThrow(/安全限制/);
    expect(() => assertReadOnlySql("ALTER TABLE users ADD c int")).toThrow(
      /安全限制/
    );
    // 白名单外但非危险词（如 SHOW/PRAGMA/EXPLAIN）同样被「仅允许 SELECT/WITH」拦下
    expect(() => assertReadOnlySql("SHOW TABLES")).toThrow(/仅允许执行只读/);
  });

  it("拒绝多语句分号（含尾随分号后的第二条语句；单个尾分号会被剥掉）", () => {
    expect(() => assertReadOnlySql("SELECT 1; SELECT 2")).toThrow(/多个分号/);
    expect(() => assertReadOnlySql("SELECT 1; DROP TABLE users")).toThrow(
      /多个分号/
    );
    // 单个尾分号是当前允许的（cleanSql.replace(/;+$/, "")）
    expect(() => assertReadOnlySql("SELECT 1;")).not.toThrow();
  });

  it("拒绝 FOR UPDATE / FOR SHARE 行级锁子句", () => {
    // 基线事实：FOR UPDATE 先被通用危险词 update 命中（报 [UPDATE]），
    // 专用的多词 FOR UPDATE 检测实际只在 FOR SHARE 上触达
    expect(() =>
      assertReadOnlySql("SELECT * FROM users WHERE id = 1 FOR UPDATE")
    ).toThrow(/禁止的 SQL 指令 \[UPDATE\]/);
    expect(() =>
      assertReadOnlySql("SELECT * FROM users FOR UPDATE")
    ).toThrow(/禁止的 SQL 指令 \[UPDATE\]/);
    expect(() =>
      assertReadOnlySql("SELECT * FROM users FOR SHARE")
    ).toThrow(/FOR UPDATE\/SHARE/);
  });

  it("拒绝 SELECT ... INTO 与括号内嵌写操作（WITH x AS (DELETE ...) 形态）", () => {
    expect(() =>
      assertReadOnlySql("SELECT * INTO new_users FROM users")
    ).toThrow(/INTO/);
    expect(() =>
      assertReadOnlySql("WITH x AS (DELETE FROM users RETURNING *) SELECT * FROM x")
    ).toThrow(/DELETE/);
  });

  it("拒绝高危函数（pg_sleep / dblink / set_config 等）", () => {
    expect(() =>
      assertReadOnlySql("SELECT pg_sleep(10)")
    ).toThrow(/PG_SLEEP/);
    expect(() =>
      assertReadOnlySql("SELECT dblink('dbname=x')")
    ).toThrow(/DBLINK/);
  });
});

// ---------- enforceRowLimit 行数封顶 ----------

describe("characterization: enforceRowLimit 当前基线", () => {
  it("无 LIMIT 时在末尾追加 \\nLIMIT 200", () => {
    expect(enforceRowLimit("SELECT * FROM users")).toBe(
      "SELECT * FROM users\nLIMIT 200"
    );
  });

  it("已有 LIMIT 不收紧（LIMIT 10000 保持原样——现状固化，非目标语义）", () => {
    expect(enforceRowLimit("SELECT * FROM users LIMIT 10000")).toBe(
      "SELECT * FROM users LIMIT 10000"
    );
    expect(enforceRowLimit("select * from users limit 999999")).toBe(
      "select * from users limit 999999"
    );
  });

  it("LIMIT 出现在字符串字面量或注释中不算数：仍会追加封顶", () => {
    // 字面量里的 limit 被剥离后再检测 → 原文无结构 LIMIT → 追加
    expect(enforceRowLimit("SELECT 'please limit me' AS msg FROM t")).toBe(
      "SELECT 'please limit me' AS msg FROM t\nLIMIT 200"
    );
    // 行注释里的 limit 被剥离 → 追加 LIMIT 时前置换行防吞注释
    const withComment = enforceRowLimit("SELECT 1 -- no limit here");
    expect(withComment).toBe("SELECT 1 -- no limit here\nLIMIT 200");
  });

  it("自定义 maxRows 参数生效（第二参透传）", () => {
    expect(enforceRowLimit("SELECT 1", 500)).toBe("SELECT 1\nLIMIT 500");
  });
});

// ---------- guardReadOnlySql 组合守卫 ----------

describe("characterization: guardReadOnlySql 当前基线", () => {
  it("trim + 去尾分号 + 追加 LIMIT 200 的组合形态", () => {
    // 基线事实：去尾分号发生在 trim 之后，分号前的空格被保留
    expect(guardReadOnlySql("  select * from t ; ")).toBe(
      "select * from t \nLIMIT 200"
    );
  });

  it("写语句在封顶前先被词法断言拦截", () => {
    expect(() => guardReadOnlySql("DELETE FROM t")).toThrow(/安全限制/);
  });
});

// ---------- executeSqlWithGuards 守卫管线 ----------

function makeClient(query: DbDialectClient["query"]): DbDialectClient {
  return { query, close: vi.fn() };
}

describe("characterization: executeSqlWithGuards 当前基线", () => {
  it("缓存命中：不调用 execute，直接返回 cacheHit:true + cachedAt", async () => {
    const cache = new QueryCacheManager<unknown>();
    const payload = { rows: [{ v: 1 }], rowCount: 1 };
    cache.set(computeQueryHashKey("src_a", "SELECT 1"), payload);

    const execute = vi.fn();
    const res = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 1",
      cache,
      execute,
    });

    expect(res.cacheHit).toBe(true);
    expect(res.data).toBe(payload);
    expect(res.cachedAt).toBeTypeOf("number");
    expect(execute).not.toHaveBeenCalled();
    expect(res.explainReport).toBeUndefined();
  });

  it("skipCache:true 时忽略缓存强制执行", async () => {
    const cache = new QueryCacheManager<unknown>();
    cache.set(computeQueryHashKey("src_a", "SELECT 1"), { rows: [], rowCount: 0 });

    const execute = vi.fn().mockResolvedValue({ rows: [{ v: 2 }], rowCount: 1 });
    const res = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 1",
      skipCache: true,
      cache,
      execute,
    });

    expect(res.cacheHit).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(res.data).toEqual({ rows: [{ v: 2 }], rowCount: 1 });
    // 执行结果回写缓存
    expect(cache.size()).toBe(1);
  });

  it("词法断言在一切之前：写 SQL 在缓存/EXPLAIN/execute 之前抛错", async () => {
    const cache = new QueryCacheManager<unknown>();
    const execute = vi.fn();
    await expect(
      executeSqlWithGuards({
        sourceId: "src_a",
        sql: "DROP TABLE users",
        cache,
        execute,
      })
    ).rejects.toThrow(/安全限制/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("EXPLAIN 降级 fail-open：基础设施异常时 isValid:true + degraded:true，放行执行", async () => {
    const query = vi.fn().mockRejectedValue(new Error("Connection refused"));
    const execute = vi.fn().mockResolvedValue({ rows: [{ v: 1 }], rowCount: 1 });
    const res = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 1",
      dialectClient: { client: makeClient(query), dbType: "postgres" },
      cache: new QueryCacheManager<unknown>(),
      execute,
    });

    // EXPLAIN 确实被下发过
    expect(query).toHaveBeenCalledWith(
      "EXPLAIN (FORMAT JSON) SELECT 1",
      undefined
    );
    // 降级放行：execute 照常执行，报告标记 degraded
    expect(res.data).toEqual({ rows: [{ v: 1 }], rowCount: 1 });
    expect(res.explainReport?.isValid).toBe(true);
    expect(res.explainReport?.degraded).toBe(true);
    expect(res.explainReport?.costWarning).toContain("已降级为直接执行");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("EXPLAIN 判定 SQL 本身非法（语法/表列不存在）时拦截执行", async () => {
    const query = vi
      .fn()
      .mockRejectedValue(new Error('relation "nope" does not exist'));
    const execute = vi.fn();
    await expect(
      executeSqlWithGuards({
        sourceId: "src_a",
        sql: "SELECT * FROM nope",
        dialectClient: { client: makeClient(query), dbType: "postgres" },
        cache: new QueryCacheManager<unknown>(),
        execute,
      })
    ).rejects.toThrow(/does not exist/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("EXPLAIN 预估行数超预算时熔断拦截执行", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          "QUERY PLAN": JSON.stringify([
            {
              Plan: {
                "Node Type": "Seq Scan",
                "Relation Name": "big",
                "Plan Rows": 5_000_000,
              },
            },
          ]),
        },
      ],
      rowCount: 1,
    });
    const execute = vi.fn();
    await expect(
      executeSqlWithGuards({
        sourceId: "src_a",
        sql: "SELECT * FROM big",
        dialectClient: { client: makeClient(query), dbType: "postgres" },
        cache: new QueryCacheManager<unknown>(),
        explainOptions: { maxScanRowsBudget: 1_000 },
        execute,
      })
    ).rejects.toThrow(/成本门禁拦截/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("bypassExplain:true 完全跳过 EXPLAIN 预检（dialectClient 不被触达）", async () => {
    const query = vi.fn();
    const execute = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const res = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 1",
      bypassExplain: true,
      dialectClient: { client: makeClient(query), dbType: "postgres" },
      cache: new QueryCacheManager<unknown>(),
      execute,
    });

    expect(query).not.toHaveBeenCalled();
    expect(res.cacheHit).toBe(false);
    expect(res.explainReport).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("未命中缓存执行后回写：第二次同参调用命中缓存", async () => {
    const cache = new QueryCacheManager<unknown>();
    const execute = vi.fn().mockResolvedValue({ rows: [{ v: 9 }], rowCount: 1 });

    const r1 = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 9",
      cache,
      execute,
    });
    expect(r1.cacheHit).toBe(false);

    const r2 = await executeSqlWithGuards({
      sourceId: "src_a",
      sql: "SELECT 9",
      cache,
      execute,
    });
    expect(r2.cacheHit).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

// ---------- QueryGateway.executeQuery ----------

describe("characterization: QueryGateway.executeQuery 基线（TASK-109 迁移后更新）", () => {
  // 迁移裁决记录（lead, 2026-12-25）：本组 4 例原锁「共享管线 + raw callTool
  // 直发」双段链现状；TASK-109 按冻结契约 F2.1（单执行器）/F2.5（策略字段
  // 不透传）/F2.4（缓存单实例）**有意改变**该行为，基线改锁新链委托契约。
  // 旧双段链语义由 git 历史与本注释承载，不再回归。
  function makeMockManager(executeWithPurpose: ReturnType<typeof vi.fn>) {
    const manager = {
      get: vi.fn().mockReturnValue({ id: "pg_main", enabled: true }),
      executeWithPurpose,
      getQueryCache: vi.fn().mockReturnValue({ __tag: "shared-cache" }),
      connect: vi.fn(),
      tools: vi.fn().mockResolvedValue([
        {
          name: "pg_main_describe_table",
          originalName: "describe_table",
          call: vi.fn().mockResolvedValue({
            columns: [
              { column: "id", type: "int" },
              { column: "name", type: "text" },
            ],
          }),
        },
      ]),
      list: vi.fn().mockReturnValue([]),
    } as unknown as DatasourceManager;
    return manager;
  }

  it("executeQuery 委托 manager.executeWithPurpose（purpose=gateway-query，F2.1 链 2）", async () => {
    const executeWithPurpose = vi.fn().mockResolvedValue({
      rows: [{ id: 1 }],
      rowCount: 1,
      cacheHit: false,
      cachedAt: undefined,
      explainReport: undefined,
    });
    const gateway = new QueryGateway(makeMockManager(executeWithPurpose));

    const r1 = await gateway.executeQuery({
      sourceId: "pg_main",
      sql: "SELECT * FROM users",
      params: ["a"],
    });

    expect(r1.rowCount).toBe(1);
    expect(executeWithPurpose).toHaveBeenCalledTimes(1);
    expect(executeWithPurpose).toHaveBeenCalledWith("pg_main", "gateway-query", {
      sql: "SELECT * FROM users",
      params: ["a"],
    });
  });

  it("历史 REST 面策略字段不再生效（F2.5）：skipCache/bypassExplain/cacheTtlMs 不透传执行链", async () => {
    const executeWithPurpose = vi.fn().mockResolvedValue({
      rows: [],
      rowCount: 0,
      cacheHit: false,
    });
    const gateway = new QueryGateway(makeMockManager(executeWithPurpose));

    await gateway.executeQuery({
      sourceId: "pg_main",
      sql: "SELECT 1",
      // 历史字段：F2.5 下被网关剥离，策略唯一来自 purpose 默认 policy
      skipCache: true,
      bypassExplain: true,
      cacheTtlMs: 1,
    } as never);

    const req = executeWithPurpose.mock.calls[0][2] as Record<string, unknown>;
    expect(Object.keys(req).sort()).toEqual(["params", "sql"].sort());
    expect("skipCache" in req).toBe(false);
    expect("bypassExplain" in req).toBe(false);
    expect("cacheTtlMs" in req).toBe(false);
  });

  it("缓存实例单例（F2.4 不变量）：直接构造网关也复用 manager 缓存", async () => {
    const executeWithPurpose = vi.fn().mockResolvedValue({
      rows: [{ id: 1 }],
      rowCount: 1,
      cacheHit: true,
      cachedAt: 1,
    });
    const manager = makeMockManager(executeWithPurpose);
    const gateway = new QueryGateway(manager);

    const r2 = await gateway.executeQuery({
      sourceId: "pg_main",
      sql: "SELECT * FROM users",
    });
    expect(r2.cacheHit).toBe(true);
    // 网关持有的 cache 与 manager 同一实例（invalidate 传播不落空）
    expect(gateway.getCacheManager()).toBe(manager.getQueryCache?.());
  });

  it("describeTableResource 样本行走统一执行器 purpose=sample（F2.1 链 5；显式 LIMIT 3 保留）", async () => {
    // 样本是 describeTableResource 唯一的 executeWithPurpose 调用
    // （describe_table 列信息走工具绑定元数据路径，不经执行器）
    const executeWithPurpose = vi.fn().mockResolvedValue({
      rows: [{ id: 1, name: "a" }],
      rowCount: 1,
      cacheHit: false,
    });
    const manager = makeMockManager(executeWithPurpose);
    const gateway = new QueryGateway(manager);

    const detail = await gateway.describeTableResource("pg_main", "orders");

    expect(detail.sampleRows).toEqual([{ id: 1, name: "a" }]);
    // 样本 SQL 形态固化：SELECT * + LIMIT 3（显式 LIMIT 语义平移）
    expect(executeWithPurpose).toHaveBeenCalledTimes(1);
    expect(executeWithPurpose).toHaveBeenCalledWith(
      "pg_main",
      "sample",
      { sql: "SELECT * FROM orders LIMIT 3" }
    );
  });
});
