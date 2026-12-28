import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSchemaCard,
  clearProfileDepthChannels,
  collectSchemaCard,
  collectTableProfile,
  renderCardForPrompt,
  isLocalProfileSource,
  normalizeProfileDepth,
  peekEffectiveProfileDepth,
  peekPrimedProfileDepth,
  primeProfileDepth,
  resolveProfileDepthForSource,
  setEffectiveProfileDepth,
  takeEffectiveProfileDepth,
  takeExplicitProfileDepth,
  CARD_MAX_TABLES,
  CARD_RENDER_BUDGET_BYTES,
  PROFILE_BOUNDED_ROW_PROBE_ROWS,
  PROFILE_DEEP_MAX_TABLE_ROWS,
  PROFILE_MAX_QUERIES_PER_CARD,
  SCHEMA_CARD_SCHEMA_VERSION,
  type RawTableProfile,
  type SchemaCard,
  type SchemaProfileDepth,
  type SchemaProbe,
  TableProfileSkipped,
} from "./card";
import { createSchemaCardLifecycle } from "./cardLifecycle";
import { readSchemaCard, writeSchemaCard } from "./store";

/**
 * TASK-127：Schema Card 三档画像与统计口径元数据。
 *
 * 覆盖：分档判定（D4 口径）/ 口径元数据断言（sampled approximate 标注）/
 * 旧卡兼容读取 / coverage 记录（含单表失败 skip）/ 预算降级 / prompt 注记 /
 * 档位穿线通道（lifecycle 接线）。真实引擎集成见 profileDepth.conformance.test.ts。
 */

const QUOTE = (n: string) => `"${n}"`;

/** 通用假探针：SQL 日志 + 可编程响应 */
function makeProbe(handlers: {
  tables?: { table: string }[];
  describe?: (table: string) => { column: string; type: string }[];
  query?: (sql: string) => Record<string, unknown>[];
}): { probe: SchemaProbe; sqlLog: string[] } {
  const sqlLog: string[] = [];
  return {
    sqlLog,
    probe: {
      listTables: async () => handlers.tables ?? [{ table: "orders" }],
      describeTable: async (t) =>
        handlers.describe?.(t) ?? [
          { column: "status", type: "text" },
          { column: "amount", type: "numeric" },
        ],
      query: async (sql) => {
        sqlLog.push(sql);
        return handlers.query?.(sql) ?? [];
      },
    },
  };
}

beforeEach(() => {
  // 档位通道为模块级状态：每个用例前清空，防跨用例泄漏
  clearProfileDepthChannels();
});

afterEach(() => {
  clearProfileDepthChannels();
});

// ------------------------------------------------------------------
// 分档判定（D4：按 datasource kind 与连接配置判定远端/本地）
// ------------------------------------------------------------------

describe("resolveProfileDepthForSource（D4 分档判定）", () => {
  it("file 源（本地 DuckDB）与嵌入式 sqlite 默认 bounded-sample，保留积极画像", () => {
    expect(resolveProfileDepthForSource({ kind: "file" })).toBe("bounded-sample");
    expect(resolveProfileDepthForSource({ kind: "db", dbType: "sqlite" })).toBe(
      "bounded-sample"
    );
  });

  it("远端 db 源默认 bounded-sample（D4 用户决策字面：默认有界采样；lead 修正记录见 card.ts）", () => {
    expect(resolveProfileDepthForSource({ kind: "db", dbType: "postgres" })).toBe("bounded-sample");
    expect(resolveProfileDepthForSource({ kind: "db", dbType: "mysql" })).toBe("bounded-sample");
    expect(resolveProfileDepthForSource({ kind: "db", dbType: "clickhouse" })).toBe("bounded-sample");
  });

  it("显式档位永远优先（deep 须显式触发）", () => {
    expect(
      resolveProfileDepthForSource({ kind: "db", dbType: "postgres" }, "deep")
    ).toBe("deep");
    expect(resolveProfileDepthForSource({ kind: "file" }, "metadata")).toBe("metadata");
  });

  it("isLocalProfileSource：file / dbType=duckdb / dbType=sqlite 视为本地", () => {
    expect(isLocalProfileSource({ kind: "file" })).toBe(true);
    expect(isLocalProfileSource({ kind: "db", dbType: "duckdb" })).toBe(true);
    expect(isLocalProfileSource({ kind: "db", dbType: "sqlite" })).toBe(true);
    expect(isLocalProfileSource({ kind: "db", dbType: "postgres" })).toBe(false);
  });

  it("normalizeProfileDepth：合法三值透传，非法返回 null", () => {
    expect(normalizeProfileDepth("deep")).toBe("deep");
    expect(normalizeProfileDepth("metadata")).toBe("metadata");
    expect(normalizeProfileDepth("bounded-sample")).toBe("bounded-sample");
    expect(normalizeProfileDepth("exact")).toBeNull();
    expect(normalizeProfileDepth(undefined)).toBeNull();
    expect(normalizeProfileDepth(42)).toBeNull();
  });
});

// ------------------------------------------------------------------
// metadata 档：零聚合 + 目录保全
// ------------------------------------------------------------------

describe("collectSchemaCard: metadata 档", () => {
  it("零聚合查询（只 listTables + describeTable），列型保留，口径=metadata", async () => {
    const { probe, sqlLog } = makeProbe({
      tables: [
        { table: "orders" },
        { table: "users" },
        { table: "events_big" },
      ],
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });

    // 零聚合：query() 一次都不发生（listTables/describeTable 走探针专有方法）
    expect(sqlLog).toHaveLength(0);

    // 列型（information_schema 级）保留
    expect(card.profileMode).toBe("metadata");
    expect(card.tables).toHaveLength(3);
    expect(card.tables[0].columns.map((c) => c.name)).toEqual(["status", "amount"]);
    for (const t of card.tables) {
      expect(t.rowCount).toBeUndefined();
      for (const c of t.columns) {
        expect(c.method).toBe("metadata");
        expect(c.cardinality).toBeUndefined();
        expect(c.topValues).toBeUndefined();
      }
    }
  });

  it("目录保全：allTables 全表目录任何档位都产出 + coverage 记录 skipped 原因", async () => {
    const tables = Array.from({ length: 60 }, (_, i) => ({ table: `t${i}` }));
    const { probe } = makeProbe({ tables });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });

    expect(card.allTables).toHaveLength(60);
    expect(card.tables).toHaveLength(CARD_MAX_TABLES);
    expect(card.profileCoverage).toBeDefined();
    for (const entry of card.profileCoverage!) {
      expect(entry.status).toBe("skipped");
      expect(entry.reason).toContain("metadata");
    }
  });

  it("元数据齐备：limits/sourceFingerprint/schemaVersion/sample 档才标 sampledRows", async () => {
    const { probe } = makeProbe({});
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });
    expect(card.schemaVersion).toBe(SCHEMA_CARD_SCHEMA_VERSION);
    expect(card.limits).toEqual({
      maxTables: CARD_MAX_TABLES,
      maxColumns: 20,
      maxSampleRows: 1000,
      maxQueriesPerCard: PROFILE_MAX_QUERIES_PER_CARD,
      maxTableRowsForExactCount: PROFILE_DEEP_MAX_TABLE_ROWS,
      wallClockBudgetMs: 30_000,
    });
    expect(card.sourceFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(card.sampledRows).toBeUndefined();
    expect(card.profileCoverage).toHaveLength(1);
  });
});

// ------------------------------------------------------------------
// bounded-sample 档：有界采样 + approximate 口径标注
// ------------------------------------------------------------------

describe("collectSchemaCard: bounded-sample 档", () => {
  it("采样聚合（LIMIT 包裹）+ 口径 sampled + sampledRows 回传", async () => {
    const { probe, sqlLog } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 5 }]; // 行数哨兵
        if (sql.includes("COUNT(DISTINCT")) {
          return [{ rowCount: 5, card_0: 3, card_1: 5, min_1: 1, max_1: 99 }];
        }
        return [{ v: "paid", c: 3 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "bounded-sample",
    });

    // 采样 SQL 形态：聚合与 topValues 都包裹 LIMIT 子查询
    const sampleAgg = sqlLog.find((s) => s.includes("COUNT(DISTINCT"));
    expect(sampleAgg).toContain("LIMIT 1000");
    expect(sampleAgg).toContain("__sample");

    const t = card.tables[0];
    expect(card.profileMode).toBe("bounded-sample");
    expect(t.rowCount).toBe(5); // 哨兵：小表精确行数
    expect(t.rowCountMethod).toBe("exact");
    expect(t.columns[0].method).toBe("sampled");
    expect(t.columns[0].cardinality).toBe(3);
    expect(t.columns[0].topValues).toEqual(["paid"]);
    expect(card.sampledRows).toBe(5);
  });

  it("TABLESAMPLE 策略（duckdb 形态）按 sample.mode 注入", async () => {
    const { probe, sqlLog } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 5000 }];
        return [{ rowCount: 1000, card_0: 40 }];
      },
    });
    await collectSchemaCard({
      sourceId: "duck",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "bounded-sample",
      sample: { mode: "tablesample", rows: 800 },
    });
    expect(sqlLog.some((s) => s.includes("USING SAMPLE 800 ROWS"))).toBe(true);
  });

  it("大表（哨兵超上限）：rowCount 缺省不冒充实数，采样统计照常", async () => {
    const { probe, sqlLog } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 1001 }]; // 超哨兵上限
        if (sql.includes("COUNT(DISTINCT")) return [{ rowCount: 1000, card_0: 2 }];
        return [{ v: "a", c: 600 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "bounded-sample",
    });
    expect(card.tables[0].rowCount).toBeUndefined();
    expect(card.tables[0].rowCountMethod).toBeUndefined();
    expect(card.tables[0].columns[0].cardinality).toBe(2);
    expect(card.tables[0].columns[0].method).toBe("sampled");
    // 哨兵上限 = 默认 1000
    expect(sqlLog[0]).toContain("LIMIT 1001");
    expect(PROFILE_BOUNDED_ROW_PROBE_ROWS).toBe(1000);
  });

  it("coverage：成功采样表记 sampled", async () => {
    const { probe } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 10 }];
        return [{ rowCount: 10, card_0: 1 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "bounded-sample",
    });
    expect(card.profileCoverage).toEqual([{ table: "orders", status: "sampled" }]);
  });
});

// ------------------------------------------------------------------
// deep 档：显式触发 + 哨兵预算降级 + exact 口径
// ------------------------------------------------------------------

describe("collectSchemaCard: deep 档", () => {
  it("全量聚合 + exact 口径 + 行数哨兵先行", async () => {
    const { probe, sqlLog } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 500 }];
        if (sql.includes("COUNT(DISTINCT")) {
          return [{ rowCount: 500, card_0: 2, card_1: 400, min_1: 1, max_1: 9 }];
        }
        return [{ v: "paid", c: 300 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "deep",
    });
    expect(card.profileMode).toBe("deep");
    expect(card.tables[0].rowCount).toBe(500);
    expect(card.tables[0].rowCountMethod).toBe("exact");
    expect(card.tables[0].columns[0].method).toBe("exact");
    // 哨兵是第一条查询，且不做全表聚合包裹
    expect(sqlLog[0]).toContain("COUNT(*) AS \"n\"");
    expect(card.sampledRows).toBeUndefined();
    expect(card.profileCoverage?.[0]).toEqual({ table: "orders", status: "profiled" });
  });

  it("阈值降级：哨兵超预算的表 skipped + 原因，不硬跑聚合（无 COUNT(DISTINCT) 查询）", async () => {
    const { probe, sqlLog } = makeProbe({
      tables: [{ table: "huge" }, { table: "tiny" }],
      describe: (t) =>
        t === "huge"
          ? [{ column: "v", type: "text" }]
          : [{ column: "c", type: "int" }],
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) {
          return sql.includes("huge") ? [{ n: 999_999_999 }] : [{ n: 1 }];
        }
        return [{ rowCount: 1, card_0: 1 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "deep",
      maxTableRows: 1000,
    });

    // huge：哨兵实测 999,999,999 > 1000 → skipped + 原因；聚合查询从未发出
    const hugeCov = card.profileCoverage!.find((c) => c.table === "huge");
    expect(hugeCov?.status).toBe("skipped");
    expect(hugeCov?.reason).toContain("超预算");
    const hugeAgg = sqlLog.find((s) => s.includes('"huge"') && s.includes("COUNT(DISTINCT"));
    expect(hugeAgg).toBeUndefined();
    expect(card.tables.some((t) => t.name === "huge")).toBe(false);

    // tiny：预算内正常 profiled
    expect(card.profileCoverage!.find((c) => c.table === "tiny")?.status).toBe("profiled");
    expect(card.tables.some((t) => t.name === "tiny")).toBe(true);
    expect(new TableProfileSkipped("x").name).toBe("TableProfileSkipped");
  });

  it("哨兵结果不可解析 → fail-open 继续采集（预算门禁失效不阻断）", async () => {
    const { probe } = makeProbe({
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ unexpected: true }];
        return [{ rowCount: 7, card_0: 1 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "pg1",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "deep",
    });
    expect(card.profileCoverage?.[0]?.status).toBe("profiled");
    expect(card.tables[0].rowCount).toBe(7);
  });

  it("collectTableProfile 低层原语：不传 depth 保持 legacy 形态（无哨兵、无口径标注）", async () => {
    const { probe, sqlLog } = makeProbe({
      query: () => [{ rowCount: 9, card_0: 1, min_0: 0, max_0: 3 }],
    });
    const profile = await collectTableProfile(probe, "orders", { quoteIdent: QUOTE });
    expect(profile.method).toBeUndefined();
    expect(profile.rowCountMethod).toBeUndefined();
    expect(profile.rowCount).toBe(9);
    expect(sqlLog.every((s) => !s.includes("COUNT(*) AS \"n\""))).toBe(true);
  });
});

// ------------------------------------------------------------------
// 档位解析通道与回退
// ------------------------------------------------------------------

describe("collectSchemaCard: 档位解析通道", () => {
  it("显式档（HTTP 注入）：refresh 路径取走显式档 → 生效档被采集器一次性消费", async () => {
    const { probe } = makeProbe({
      query: () => [{ rowCount: 1, card_0: 1 }],
    });
    primeProfileDepth("chan1", "deep");
    // 模拟 lifecycle.refresh 路径：取走显式档 → 写生效档
    const explicit = takeExplicitProfileDepth("chan1");
    expect(explicit).toBe("deep");
    setEffectiveProfileDepth("chan1", explicit!);
    expect(peekEffectiveProfileDepth("chan1")).toBe("deep");
    const card = await collectSchemaCard({
      sourceId: "chan1",
      probe,
      quoteIdent: QUOTE,
    });
    expect(card.profileMode).toBe("deep");
    expect(peekEffectiveProfileDepth("chan1")).toBeUndefined(); // 采集器已消费
    expect(peekPrimedProfileDepth("chan1")).toBeUndefined(); // refresh 路径已取走
  });

  it("自动重建只写默认档：显式档不被自动构建抢占（撞车时序）", async () => {
    const { probe } = makeProbe({});
    // 显式档已注入但未被 refresh 消费（refresh 排在自动重建之后）
    primeProfileDepth("chan2", "deep");
    // 自动重建路径：只写默认档
    setEffectiveProfileDepth("chan2", "metadata");
    const autoCard = await collectSchemaCard({
      sourceId: "chan2",
      probe,
      quoteIdent: QUOTE,
    });
    expect(autoCard.profileMode).toBe("metadata");
    // 显式档存活，随后的手动重建仍能取到
    expect(peekPrimedProfileDepth("chan2")).toBe("deep");
  });

  it("无显式无通道 → deep 兼容回退（发布面 API 兼容）", async () => {
    const { probe } = makeProbe({
      query: () => [{ rowCount: 1, card_0: 1 }],
    });
    const card = await collectSchemaCard({
      sourceId: "chan3",
      probe,
      quoteIdent: QUOTE,
    });
    expect(card.profileMode).toBe("deep");
  });

  it("显式参数优先于通道", async () => {
    const { probe } = makeProbe({});
    primeProfileDepth("chan4", "bounded-sample");
    const card = await collectSchemaCard({
      sourceId: "chan4",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });
    expect(card.profileMode).toBe("metadata");
    // 显式参数优先时不消费通道（留给真正的构建路径）
    expect(peekPrimedProfileDepth("chan4")).toBe("bounded-sample");
  });
});

// ------------------------------------------------------------------
// 简单预算计数（D4：不建通用任务平台）
// ------------------------------------------------------------------

describe("collectSchemaCard: 预算计数", () => {
  it("查询数预算：超限后剩余表降级 skipped + 原因", async () => {
    const tables = [{ table: "a" }, { table: "b" }, { table: "c" }];
    const { probe, sqlLog } = makeProbe({
      tables,
      describe: () => [{ column: "x", type: "int" }, { column: "y", type: "int" }],
      query: (sql) => {
        if (sql.includes("COUNT(*) AS \"n\"")) return [{ n: 1 }];
        return [{ rowCount: 1, card_0: 1, card_1: 1 }];
      },
    });
    const card = await collectSchemaCard({
      sourceId: "budget",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "deep",
      maxQueriesPerCard: 6, // 每表恰好 4 条（哨兵+聚合+2 topValues）：a、b 预算内，c 被门禁挡下
    });
    const statuses = Object.fromEntries(
      card.profileCoverage!.map((c) => [c.table, c.status])
    );
    expect(statuses).toEqual({ a: "profiled", b: "profiled", c: "skipped" });
    expect(card.tables).toHaveLength(2);
    const skipped = card.profileCoverage!.filter((c) => c.status === "skipped");
    for (const s of skipped) expect(s.reason).toContain("查询数预算用尽");
    // 门禁按表前置：被挡下的表一条查询都没发（topValues 的 AS "c" 别名与表名同形，按 FROM 判定）
    expect(sqlLog.every((s) => !s.includes('FROM "c"'))).toBe(true);
    expect(sqlLog.length).toBe(8); // 2 表 × 4 条
  });

  it("wall-clock 预算：已过 deadline 的剩余表全部 skipped（目录保全）", async () => {
    const tables = [{ table: "a" }, { table: "b" }];
    const { probe } = makeProbe({ tables });
    const card = await collectSchemaCard({
      sourceId: "clock",
      probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
      wallClockBudgetMs: -1, // 已超时
    });
    expect(card.profileCoverage).toHaveLength(2);
    for (const c of card.profileCoverage!) {
      expect(c.status).toBe("skipped");
      expect(c.reason).toContain("wall-clock");
    }
    expect(card.allTables).toEqual(["a", "b"]);
    expect(card.tables).toHaveLength(0);
  });
});

// ------------------------------------------------------------------
// 单表失败 coverage
// ------------------------------------------------------------------

describe("collectSchemaCard: 单表失败", () => {
  it("describe/聚合异常 → coverage failed + 原因，其余表保留", async () => {
    const warnSpy = (() => {
      const spy = console.warn;
      console.warn = () => {};
      return () => {
        console.warn = spy;
      };
    })();
    try {
      const { probe } = makeProbe({
        tables: [{ table: "broken" }, { table: "ok" }],
        describe: (t) => {
          if (t === "broken") throw new Error("describe failed");
          return [{ column: "c", type: "int" }];
        },
        query: () => [{ rowCount: 2, card_0: 1 }],
      });
      const card = await collectSchemaCard({
        sourceId: "pg1",
        probe,
        quoteIdent: QUOTE,
        profileDepth: "deep",
      });
      const cov = Object.fromEntries(
        card.profileCoverage!.map((c) => [c.table, c])
      );
      expect(cov.broken.status).toBe("failed");
      expect(cov.broken.reason).toContain("describe failed");
      expect(cov.ok.status).toBe("profiled");
      expect(card.tables).toHaveLength(1);
    } finally {
      warnSpy();
    }
  });
});

// ------------------------------------------------------------------
// 口径元数据构建（buildSchemaCard 纯装配）
// ------------------------------------------------------------------

describe("buildSchemaCard: 口径装配", () => {
  it("RawTableProfile.method 下沉到列；rowCountMethod 随行数；元数据随卡盖章", () => {
    const profile: RawTableProfile = {
      name: "orders",
      rowCount: 100,
      rowCountMethod: "exact",
      method: "sampled",
      sampledRows: 100,
      columns: [{ column: "status", type: "text" }],
      cardinalities: { status: 3 },
      topValues: { status: ["a"] },
    };
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [profile],
      profileMode: "bounded-sample",
      sampledRows: 100,
      profileCoverage: [{ table: "orders", status: "sampled" }],
      sourceFingerprint: "abc123",
    });
    expect(card.schemaVersion).toBe(SCHEMA_CARD_SCHEMA_VERSION);
    expect(card.profileMode).toBe("bounded-sample");
    expect(card.sampledRows).toBe(100);
    expect(card.sourceFingerprint).toBe("abc123");
    expect(card.tables[0].columns[0].method).toBe("sampled");
    expect(card.tables[0].rowCountMethod).toBe("exact");
  });

  it("legacy 构造（无 profileMode/method）不产出口径字段（旧口径）", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [{ name: "t", rowCount: 1, columns: [{ column: "c", type: "int" }] }],
    });
    expect(card.profileMode).toBeUndefined();
    expect(card.tables[0].columns[0].method).toBeUndefined();
    expect(card.tables[0].rowCountMethod).toBeUndefined();
  });
});

// ------------------------------------------------------------------
// prompt render 注记（样本非全量）
// ------------------------------------------------------------------

describe("renderCardForPrompt: 统计口径注记", () => {
  const baseProfiles: RawTableProfile[] = [
    {
      name: "orders",
      rowCount: 100,
      columns: [{ column: "status", type: "text" }],
      cardinalities: { status: 3 },
      topValues: { status: ["paid", "shipped"] },
    },
  ];

  it("bounded-sample 卡附「样本非全量」注记且仍 ≤2KB", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: baseProfiles,
      profileMode: "bounded-sample",
    });
    const out = renderCardForPrompt(card);
    expect(out).toContain("样本非全量");
    expect(Buffer.byteLength(out, "utf-8")).toBeLessThanOrEqual(CARD_RENDER_BUDGET_BYTES);
  });

  it("metadata 卡附目录级注记；legacy 卡零注记（byte 兼容）", () => {
    const meta = buildSchemaCard({
      sourceId: "s",
      profiles: [{ name: "orders", columns: [{ column: "status", type: "text" }] }],
      profileMode: "metadata",
    });
    expect(renderCardForPrompt(meta)).toContain("目录级画像");

    const legacy: SchemaCard = {
      sourceId: "s",
      generatedAt: 0,
      kind: "db-like",
      tables: [
        { name: "orders", rowCount: 100, columns: [{ name: "status", type: "text" }] },
      ],
      truncated: false,
    };
    const legacyOut = renderCardForPrompt(legacy);
    expect(legacyOut).not.toContain("样本非全量");
    expect(legacyOut).not.toContain("目录级");
    expect(legacyOut).toContain("status text");
  });

  it("注记在 2KB 预算内复检：极端大卡超预算时注记随行截断，预算不破", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      name: `table_${i}_${"x".repeat(60)}`,
      rowCount: i,
      columns: Array.from({ length: 20 }, (_, j) => ({
        column: `col_${j}`,
        type: "numeric",
      })),
      method: "sampled" as const,
      cardinalities: Object.fromEntries(
        Array.from({ length: 20 }, (_, j) => [`col_${j}`, 2])
      ),
      topValues: Object.fromEntries(
        Array.from({ length: 20 }, (_, j) => [`col_${j}`, ["a", "b", "c", "d", "e"]])
      ),
    }));
    const card = buildSchemaCard({
      sourceId: "big",
      profiles: many,
      profileMode: "bounded-sample",
      sampledRows: 1000,
    });
    const out = renderCardForPrompt(card);
    expect(Buffer.byteLength(out, "utf-8")).toBeLessThanOrEqual(CARD_RENDER_BUDGET_BYTES);
    expect(out).toContain("已按预算截断");
  });
});

// ------------------------------------------------------------------
// 旧卡兼容（schemaVersion）
// ------------------------------------------------------------------

describe("旧卡兼容读取（schemaVersion）", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-depth-store-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("v1 旧卡（无 schemaVersion/新字段）可读、按 legacy 口径渲染", async () => {
    const legacyJson = {
      sourceId: "old1",
      generatedAt: 1000,
      kind: "db-like",
      tables: [
        { name: "orders", rowCount: 10, columns: [{ name: "status", type: "text" }] },
      ],
      truncated: false,
    };
    fs.writeFileSync(path.join(dir, "old1.json"), JSON.stringify(legacyJson), "utf-8");
    const card = await readSchemaCard(dir, "old1");
    expect(card).not.toBeNull();
    expect(card!.schemaVersion).toBeUndefined();
    expect(card!.profileMode).toBeUndefined();
    const out = renderCardForPrompt(card!);
    expect(out).toContain("status text");
    expect(out).not.toContain("样本非全量");
  });

  it("更新版本（schemaVersion=99）→ null 触发惰性重建；非法值 → null", async () => {
    for (const v of [99, "2", 1.5]) {
      const json = {
        sourceId: "v",
        generatedAt: 1,
        kind: "db-like",
        tables: [],
        truncated: false,
        schemaVersion: v,
      };
      fs.writeFileSync(path.join(dir, "vx.json"), JSON.stringify(json), "utf-8");
      expect(await readSchemaCard(dir, "vx")).toBeNull();
    }
  });

  it("当前版本卡写读往返字段完整", async () => {
    const card = buildSchemaCard({
      sourceId: "cur",
      profiles: [{ name: "t", columns: [{ column: "c", type: "int" }] }],
      profileMode: "metadata",
    });
    await writeSchemaCard(dir, card);
    const got = await readSchemaCard(dir, "cur");
    expect(got).toEqual(card);
    expect(got!.profileMode).toBe("metadata");
  });
});

// ------------------------------------------------------------------
// lifecycle 档位穿线接线
// ------------------------------------------------------------------

describe("cardLifecycle: 档位穿线", () => {
  const FILE_SOURCE = { id: "f1", name: "本地", kind: "file" as const, enabled: true };
  const DB_SOURCE = {
    id: "d1",
    name: "远端",
    kind: "db" as const,
    dbType: "postgres" as const,
    enabled: true,
    connectionString: "postgresql://h/db",
  };

  function makeLifecycle() {
    const depths: (SchemaProfileDepth | undefined)[] = [];
    const lifecycle = createSchemaCardLifecycle({
      cardsDir: fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-depth-")),
      buildCard: async (source) => {
        depths.push(takeEffectiveProfileDepth(source.id));
        return buildSchemaCard({ sourceId: source.id, profiles: [] });
      },
    });
    return { lifecycle, depths };
  }

  it("本地源自动构建注入默认档 bounded-sample", async () => {
    const { lifecycle, depths } = makeLifecycle();
    await lifecycle.refresh(FILE_SOURCE);
    expect(depths).toEqual(["bounded-sample"]);
  });

  it("远端源自动构建注入默认档 bounded-sample（D4 决策字面）", async () => {
    const { lifecycle, depths } = makeLifecycle();
    await lifecycle.refresh(DB_SOURCE);
    expect(depths).toEqual(["bounded-sample"]);
  });

  it("HTTP 显式 deep（primed 通道）→ refresh 消费显式档", async () => {
    const { lifecycle, depths } = makeLifecycle();
    primeProfileDepth("d1", "deep");
    await lifecycle.refresh(DB_SOURCE);
    expect(depths).toEqual(["deep"]);
    expect(peekPrimedProfileDepth("d1")).toBeUndefined();
  });

  it("显式档一次性：refresh 后的自动重建回落默认档（串行链确定性时序）", async () => {
    const { lifecycle, depths } = makeLifecycle();
    primeProfileDepth("f1", "deep");
    await lifecycle.refresh(FILE_SOURCE); // 手动重建：消费显式档 deep
    lifecycle.invalidate(FILE_SOURCE); // 自动重建入队
    await lifecycle.refresh(FILE_SOURCE); // 排在自动重建之后（同一串行链）
    expect(depths).toEqual(["deep", "bounded-sample", "bounded-sample"]);
  });

  it("get 对标脏源注入运行期 stale 标注（卡视图非落盘）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-stale-"));
    const lifecycle = createSchemaCardLifecycle({
      cardsDir: dir,
      buildCard: async () => buildSchemaCard({ sourceId: "f1", profiles: [] }),
    });
    await lifecycle.refresh(FILE_SOURCE);
    lifecycle.markDirty(FILE_SOURCE);
    const got = await lifecycle.get("f1");
    expect(got!.stale).toBe(true);
    expect(got!.card.stale).toBe(true);
    // 落盘内容未被污染
    const disk = await readSchemaCard(dir, "f1");
    expect(disk!.stale).toBeUndefined();
  });
});

// ------------------------------------------------------------------
// 指纹
// ------------------------------------------------------------------

describe("sourceFingerprint", () => {
  it("目录内容变化 → 指纹变化；同目录 → 指纹稳定", async () => {
    const p1 = makeProbe({ tables: [{ table: "a" }, { table: "b" }] });
    const c1 = await collectSchemaCard({
      sourceId: "fp",
      probe: p1.probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });
    const p2 = makeProbe({ tables: [{ table: "a" }, { table: "b" }] });
    const c2 = await collectSchemaCard({
      sourceId: "fp",
      probe: p2.probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });
    const p3 = makeProbe({ tables: [{ table: "a" }, { table: "c" }] });
    const c3 = await collectSchemaCard({
      sourceId: "fp",
      probe: p3.probe,
      quoteIdent: QUOTE,
      profileDepth: "metadata",
    });
    expect(c1.sourceFingerprint).toBe(c2.sourceFingerprint);
    expect(c1.sourceFingerprint).not.toBe(c3.sourceFingerprint);
  });
});
