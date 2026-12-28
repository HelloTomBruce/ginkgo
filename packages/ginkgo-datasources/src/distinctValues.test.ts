// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import {
  getDistinctValues,
  clearDistinctCache,
  DISTINCT_VALUES_CAP,
  DISTINCT_TTL_MS,
  type DistinctGateway,
} from "./distinctValues";
import type { DynamicSourceConfig } from "./config";
import type { QueryPurpose } from "./gateway/policy";

/**
 * distinct 拉取单元测试：TTL 缓存命中/过期、200 封顶哨兵、参数白名单、
 * 非 db 源 unsupported、未启用源拒绝。
 *
 * TASK-110 迁移（F2.1 链 4）：SQL 执行面为统一执行器入口
 * executeWithPurpose（purpose=distinct 由本模块显式声明）——mock 直接以
 * executeWithPurpose 承载，并断言 purpose 声明与 SQL 形态。
 */

const PG: DynamicSourceConfig = {
  id: "pg1",
  name: "主库",
  kind: "db",
  dbType: "postgres",
  connectionString: "postgres://localhost/t",
  enabled: true,
};

const HTTP_SRC: DynamicSourceConfig = {
  id: "gl1",
  name: "GitLab",
  kind: "file",
  enabled: true,
};

type ExecFn = (
  sourceId: string,
  purpose: QueryPurpose,
  req: { sql: string }
) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;

interface Captured {
  sourceId: string;
  purpose: QueryPurpose;
  sql: string;
}

function makeGateway(
  execute: ExecFn,
  sources: DynamicSourceConfig[] = [PG, HTTP_SRC]
) {
  const captured: Captured[] = [];
  const gateway: DistinctGateway & {
    execCount: () => number;
    captured: Captured[];
  } = {
    get: (id) => sources.find((s) => s.id === id),
    executeWithPurpose: async (sourceId, purpose, req) => {
      captured.push({ sourceId, purpose, sql: req.sql });
      return execute(sourceId, purpose, req);
    },
    execCount: () => captured.length,
    captured,
  };
  return gateway;
}

const channelValues = [
  { channel: "TikTok Ads" },
  { channel: "Google Ads" },
  { channel: "线下展会" },
];

beforeEach(() => clearDistinctCache());

describe("getDistinctValues", () => {
  it("db 源：经统一执行器（purpose=distinct）拉取去重值（排序 SQL + LIMIT 201）", async () => {
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }));
    const v = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v).toMatchObject({ ok: true, values: ["TikTok Ads", "Google Ads", "线下展会"], truncated: false, cached: false });
    const cap = gw.captured[0];
    expect(cap.purpose).toBe("distinct");
    expect(cap.sourceId).toBe("pg1");
    expect(cap.sql).toContain("SELECT DISTINCT channel AS channel FROM deals");
    expect(cap.sql).toContain(`LIMIT ${DISTINCT_VALUES_CAP + 1}`);
    expect(cap.sql).toContain("ORDER BY channel");
  });

  it("TTL 缓存命中：第二次调用不触达执行器（cached=true）", async () => {
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }));
    await getDistinctValues(gw, "pg1", "channel", "deals");
    const v2 = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v2).toMatchObject({ ok: true, cached: true });
    expect(gw.execCount()).toBe(1);
  });

  it("TTL 过期（ttlMs=0）→ 重新拉取", async () => {
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }));
    await getDistinctValues(gw, "pg1", "channel", "deals");
    const v2 = await getDistinctValues(gw, "pg1", "channel", "deals", { ttlMs: 0 });
    expect(v2).toMatchObject({ ok: true, cached: false });
    expect(gw.execCount()).toBe(2);
  });

  it("默认 TTL 常量为 5 分钟", () => {
    expect(DISTINCT_TTL_MS).toBe(5 * 60 * 1000);
  });

  it("超 200 条 → truncated 哨兵，只返回前 200", async () => {
    const many = Array.from({ length: DISTINCT_VALUES_CAP + 30 }, (_, i) => ({
      channel: `v${i}`,
    }));
    const gw = makeGateway(async () => ({ rows: many, rowCount: many.length }));
    const v = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v.ok && v.values).toHaveLength(DISTINCT_VALUES_CAP);
    expect(v.ok && v.truncated).toBe(true);
  });

  it("参数形态不合法 → invalid-params（不触达源）", async () => {
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }));
    const cases = [
      getDistinctValues(gw, "Bad Source", "channel", "deals"),
      getDistinctValues(gw, "pg1", "1field", "deals"),
      getDistinctValues(gw, "pg1", "channel", "t; DROP"),
    ];
    for (const p of cases) {
      expect((await p).ok).toBe(false);
    }
    expect(gw.execCount()).toBe(0);
  });

  it("非 db 源 → unsupported（不触达执行器）", async () => {
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }), [HTTP_SRC]);
    const v = await getDistinctValues(gw, "gl1", "state", "issues");
    expect(v).toMatchObject({ ok: false, reason: "unsupported" });
    expect(gw.execCount()).toBe(0);
  });

  it("源停用 → source-unavailable", async () => {
    const disabled = { ...PG, enabled: false };
    const gw = makeGateway(async () => ({
      rows: channelValues,
      rowCount: channelValues.length,
    }), [disabled]);
    const v = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v).toMatchObject({ ok: false, reason: "source-unavailable" });
  });

  it("执行器失败（含连接建立失败）→ query-failed（带 detail）", async () => {
    const gw = makeGateway(async () => {
      throw new Error("ECONNREFUSED");
    });
    const v = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v).toMatchObject({ ok: false, reason: "query-failed" });
    expect(v.ok === false && v.detail).toContain("ECONNREFUSED");
  });

  it("执行器结果不含行数组 → query-failed", async () => {
    const gw = makeGateway(async () => ({
      rows: undefined as unknown as Record<string, unknown>[],
      rowCount: 0,
    }));
    const v = await getDistinctValues(gw, "pg1", "channel", "deals");
    expect(v).toMatchObject({ ok: false, reason: "query-failed", detail: "结果不含行数组" });
  });
});
