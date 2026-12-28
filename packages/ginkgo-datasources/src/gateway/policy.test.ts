import { describe, it, expect } from "vitest";
import {
  MODEL_QUERY_ARG_KEYS,
  PURPOSE_DEFAULT_POLICIES,
  DIALECT_EXECUTION_CAPABILITIES,
  QueryPolicyError,
  defaultPolicyFor,
  dialectCapabilities,
  policyCacheRevision,
  resolveQueryPolicy,
  type QueryPolicy,
} from "./policy";

/** 构造显式 policy 输入（缺省字段交由 purpose 默认表回填） */
function policyOf(partial: Partial<QueryPolicy> & { purpose: QueryPolicy["purpose"] }): QueryPolicy {
  return { readOnly: true, ...partial } as QueryPolicy;
}

describe("QueryPurpose 默认 policy 表（RFC §3.7 初值）", () => {
  it("五 purpose 齐全且每条 readOnly 字面量 true（F2.2）", () => {
    expect(Object.keys(PURPOSE_DEFAULT_POLICIES).sort()).toEqual(
      ["agent-query", "distinct", "gateway-query", "sample", "schema-profile"].sort()
    );
    for (const p of Object.values(PURPOSE_DEFAULT_POLICIES)) {
      expect(p.readOnly).toBe(true);
    }
  });

  it("agent-query：append-if-missing 200 / enforce / 缓存 on / 字节两层启用", () => {
    const p = PURPOSE_DEFAULT_POLICIES["agent-query"];
    expect(p.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 200 });
    expect(p.explain?.mode).toBe("enforce");
    expect(p.cache).toEqual({ skipCache: false });
    expect(p.statementTimeoutMs).toBe(5_000);
    expect(p.resultBytes?.driverFetchLimit).toBeDefined();
    expect(p.resultBytes?.maxSerializedResultBytes).toBeDefined();
  });

  it("gateway-query：maxSerializedResultBytes 强制（新增防护）", () => {
    const p = PURPOSE_DEFAULT_POLICIES["gateway-query"];
    expect(p.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 200 });
    expect(p.explain?.mode).toBe("enforce");
    expect(p.resultBytes?.maxSerializedResultBytes).toBeGreaterThan(0);
  });

  it("schema-profile：estimate-only / 缓存 off / 行控不适用聚合（scan budget 代替）", () => {
    const p = PURPOSE_DEFAULT_POLICIES["schema-profile"];
    expect(p.rowLimit).toBeUndefined();
    expect(p.explain?.mode).toBe("estimate-only");
    expect(p.cache?.skipCache).toBe(true);
    expect(p.resultBytes?.maxSerializedResultBytes).toBe(65_536);
  });

  it("sample：显式 LIMIT 3 语义 / bypass 平移 / 缓存 on（C7）", () => {
    const p = PURPOSE_DEFAULT_POLICIES.sample;
    expect(p.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 3 });
    expect(p.explain?.mode).toBe("bypass");
    expect(p.cache?.skipCache).toBe(false);
  });

  it("distinct：LIMIT 201 哨兵 / explain off / 共享缓存 off（专用 TTL 归调用方，Q2.4）", () => {
    const p = PURPOSE_DEFAULT_POLICIES.distinct;
    expect(p.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 201 });
    expect(p.explain).toBeUndefined();
    expect(p.cache?.skipCache).toBe(true);
  });

  it("默认表深冻结，defaultPolicyFor 返回独立副本", () => {
    expect(Object.isFrozen(PURPOSE_DEFAULT_POLICIES)).toBe(true);
    expect(Object.isFrozen(PURPOSE_DEFAULT_POLICIES["agent-query"].rowLimit)).toBe(true);
    const copy = defaultPolicyFor("agent-query");
    expect(copy).toEqual(PURPOSE_DEFAULT_POLICIES["agent-query"]);
    expect(copy).not.toBe(PURPOSE_DEFAULT_POLICIES["agent-query"]);
    expect(Object.isFrozen(copy)).toBe(true);
  });
});

describe("resolveQueryPolicy 解析与校验", () => {
  it("缺省字段按 purpose 默认表回填", () => {
    const { policy, overrides } = resolveQueryPolicy(policyOf({ purpose: "agent-query" }));
    expect(policy.rowLimit).toEqual({ semantics: "append-if-missing", maxRows: 200 });
    expect(policy.explain?.mode).toBe("enforce");
    expect(policy.cache?.skipCache).toBe(false);
    expect(overrides).toEqual([]);
  });

  it("显式声明覆盖默认并记录 override 路径（§3.5 遥测输入）", () => {
    const { policy, overrides } = resolveQueryPolicy(
      policyOf({ purpose: "agent-query", cache: { skipCache: false, ttlMs: 1_000 } })
    );
    expect(policy.cache?.ttlMs).toBe(1_000);
    expect(overrides).toContain("cache.ttlMs");
  });

  it("显式声明等于默认值不记 override", () => {
    const { overrides } = resolveQueryPolicy(
      policyOf({ purpose: "agent-query", rowLimit: { semantics: "append-if-missing", maxRows: 200 } })
    );
    expect(overrides).toEqual([]);
  });

  it("readOnly 非 true 拒绝（运行时守卫，防 as 绕过）", () => {
    expect(() =>
      resolveQueryPolicy({ readOnly: false as true, purpose: "agent-query" })
    ).toThrowError(QueryPolicyError);
    try {
      resolveQueryPolicy({ readOnly: false as true, purpose: "agent-query" });
    } catch (err) {
      expect((err as QueryPolicyError).code).toBe("policy-invalid");
    }
  });

  it("未知 purpose 拒绝（冻结五值之外禁止字符串旁路）", () => {
    expect(() =>
      resolveQueryPolicy(policyOf({ purpose: "adhoc" as QueryPolicy["purpose"] }))
    ).toThrowError(/QueryPurpose/);
  });

  it("非法数值拒绝（maxRows/超时/字节上限）", () => {
    expect(() =>
      resolveQueryPolicy(policyOf({ purpose: "agent-query", rowLimit: { semantics: "append-if-missing", maxRows: 0 } }))
    ).toThrowError(QueryPolicyError);
    expect(() =>
      resolveQueryPolicy(policyOf({ purpose: "agent-query", statementTimeoutMs: -1 }))
    ).toThrowError(QueryPolicyError);
    expect(() =>
      resolveQueryPolicy(
        policyOf({ purpose: "agent-query", resultBytes: { maxSerializedResultBytes: 0 } })
      )
    ).toThrowError(QueryPolicyError);
  });

  it("bypass 按 purpose 授权：agent-query/gateway-query 越权拒绝（§3.5）", () => {
    for (const purpose of ["agent-query", "gateway-query", "distinct"] as const) {
      try {
        resolveQueryPolicy(policyOf({ purpose, explain: { mode: "bypass" } }));
        throw new Error(`purpose=${purpose} 的 bypass 不应被授权`);
      } catch (err) {
        expect(err).toBeInstanceOf(QueryPolicyError);
        expect((err as QueryPolicyError).code).toBe("bypass-not-authorized");
      }
    }
  });

  it("bypass 对 sample/schema-profile 授权（默认值不记 override）", () => {
    const sample = resolveQueryPolicy(policyOf({ purpose: "sample", explain: { mode: "bypass" } }));
    expect(sample.policy.explain?.mode).toBe("bypass");
    expect(sample.overrides).toEqual([]);
    const probe = resolveQueryPolicy(
      policyOf({ purpose: "schema-profile", explain: { mode: "bypass" } })
    );
    expect(probe.policy.explain?.mode).toBe("bypass");
    expect(probe.overrides).toContain("explain.mode");
  });
});

describe("policyCacheRevision（F2.4 key 新增维度）", () => {
  it("同 policy revision 稳定", () => {
    const a = policyCacheRevision(defaultPolicyFor("agent-query"));
    const b = policyCacheRevision(defaultPolicyFor("agent-query"));
    expect(a).toBe(b);
  });

  it("rowLimit / driverFetchLimit 变化 → revision 变化（旧 key 自然失效）", () => {
    const base = defaultPolicyFor("agent-query");
    const rowChanged = resolveQueryPolicy(
      policyOf({ purpose: "agent-query", rowLimit: { semantics: "append-if-missing", maxRows: 100 } })
    ).policy;
    const fetchChanged = resolveQueryPolicy(
      policyOf({
        purpose: "agent-query",
        resultBytes: { driverFetchLimit: { maxRows: 20_000 } },
      })
    ).policy;
    expect(policyCacheRevision(rowChanged)).not.toBe(policyCacheRevision(base));
    expect(policyCacheRevision(fetchChanged)).not.toBe(policyCacheRevision(base));
  });

  it("仅时效/门禁字段变化（ttl/timeout/explain/skipCache）不翻动 revision", () => {
    const base = policyCacheRevision(defaultPolicyFor("agent-query"));
    expect(
      policyCacheRevision(
        resolveQueryPolicy(policyOf({ purpose: "agent-query", statementTimeoutMs: 9_000 })).policy
      )
    ).toBe(base);
    expect(
      policyCacheRevision(
        resolveQueryPolicy(policyOf({ purpose: "agent-query", cache: { skipCache: false, ttlMs: 1 } })).policy
      )
    ).toBe(base);
    expect(
      policyCacheRevision(
        resolveQueryPolicy(policyOf({ purpose: "agent-query", explain: { mode: "enforce", maxScanRowsBudget: 1 } }))
          .policy
      )
    ).toBe(base);
  });
});

describe("DialectExecutionCapabilities 登记表（RFC §3.6 初值 / T0.2 预填）", () => {
  it("五方言齐全且 supportsEnforceRowWrap 一律 false（Q2.1 定案前）", () => {
    expect(Object.keys(DIALECT_EXECUTION_CAPABILITIES).sort()).toEqual(
      ["clickhouse", "duckdb", "mysql", "postgres", "sqlite"].sort()
    );
    for (const caps of Object.values(DIALECT_EXECUTION_CAPABILITIES)) {
      expect(caps.supportsEnforceRowWrap).toBe(false);
    }
  });

  it("postgres：executor 内部 server-cancel / 用户通道未开 / reset", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.postgres;
    expect(caps.cancel).toEqual({
      supportsAbort: true,
      mechanism: "server-cancel",
      userCancelPath: false,
      connectionAfterCancel: "reset",
    });
    expect(caps.statementTimeout.variable).toBe("statement_timeout");
  });

  it("mysql：engine-timeout-only / MariaDB 失配与 pinning 待真实驱动验证登记在 note", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.mysql;
    expect(caps.cancel).toMatchObject({
      supportsAbort: false,
      mechanism: "engine-timeout-only",
      userCancelPath: false,
    });
    expect(caps.statementTimeout.variable).toBe("max_execution_time");
    expect(caps.statementTimeout.note).toContain("max_statement_time");
    expect(caps.statementTimeout.note).toContain("待真实驱动验证");
  });

  it("sqlite：无取消无引擎超时（watchdog 兜底）/ QUERY PLAN 无成本估算", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.sqlite;
    expect(caps.cancel.mechanism).toBe("none");
    expect(caps.cancel.supportsAbort).toBe(false);
    expect(caps.statementTimeout.supported).toBe(false);
    expect(caps.explain).toMatchObject({ variant: "EXPLAIN QUERY PLAN", precision: "none" });
  });

  it("clickhouse：http-abort / 用户可取消 / reuse", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.clickhouse;
    expect(caps.cancel).toEqual({
      supportsAbort: true,
      mechanism: "http-abort",
      userCancelPath: true,
      connectionAfterCancel: "reuse",
    });
  });

  it("duckdb：driver-interrupt / 在飞 interrupt 实测生效且连接可复用（Q2.5 已澄清，TASK-111）", () => {
    const caps = DIALECT_EXECUTION_CAPABILITIES.duckdb;
    expect(caps.cancel).toMatchObject({
      supportsAbort: true,
      mechanism: "driver-interrupt",
      userCancelPath: true,
      connectionAfterCancel: "reuse",
    });
  });

  it("explain.variant 逐字镜像 explainGuard 变体表（双方须同步演化）", () => {
    expect(
      Object.fromEntries(
        Object.entries(DIALECT_EXECUTION_CAPABILITIES).map(
          ([k, v]) => [k, v.explain.variant]
        )
      )
    ).toEqual({
      postgres: "EXPLAIN (FORMAT JSON)",
      mysql: "EXPLAIN FORMAT=JSON",
      sqlite: "EXPLAIN QUERY PLAN",
      clickhouse: "EXPLAIN ESTIMATE",
      duckdb: "EXPLAIN",
    });
  });

  it("未知方言返回 undefined（执行器回落进程侧 watchdog）；duckdb 可查（file 源）", () => {
    expect(dialectCapabilities("oracle")).toBeUndefined();
    expect(dialectCapabilities("duckdb")).toBeDefined();
    expect(dialectCapabilities("postgres")).toBe(
      DIALECT_EXECUTION_CAPABILITIES.postgres
    );
  });
});

describe("模型面白名单（F2.5）", () => {
  it("模型可见 args 仅 {sql, params}", () => {
    expect(MODEL_QUERY_ARG_KEYS).toEqual(["sql", "params"]);
  });
});
