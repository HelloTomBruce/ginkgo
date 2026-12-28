import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { clearProfileDepthChannels, collectSchemaCard, primeProfileDepth, type SchemaProbe } from "./card";
import { duckdbDialect } from "../connectors/db/duckdbDialect";
import { createDatasourceManager } from "../manager";
import { createDatasourceHttpHandlers } from "../http/datasourcesHttp";
import type { FileSourceConfig } from "../config";

/**
 * TASK-127 三档画像 · 真实引擎 conformance（沿 dialectConformance 模式）：
 * - 裸探针直连真实 DuckDB（信息清单 + 采样/聚合 SQL 真实执行）；
 * - manager 文件源全链路（真实 DuckDB 引擎 + 生产探针路径）；
 * - HTTP 层 profileDepth 参数全栈穿线（L2 工厂 + 202 后台串行链）。
 */

// ------------------------------------------------------------------
// 夹具一：真实 DuckDB 文件库 + 裸探针（information_schema 直查）
// ------------------------------------------------------------------

describe("collectSchemaCard: 真实 DuckDB 引擎（裸探针 conformance）", () => {
  let dir: string;
  let dbPath: string;
  let client: Awaited<ReturnType<typeof duckdbDialect.connect>>;
  let sqlLog: string[];

  const probe: SchemaProbe = {
    listTables: async () => {
      const res = await client.query(
        `SELECT table_name AS "table" FROM information_schema.tables WHERE table_schema = 'main'`
      );
      return res.rows.map((r) => ({ table: String(r.table) }));
    },
    describeTable: async (t) => {
      const res = await client.query(
        `SELECT column_name AS "column", data_type AS "type" FROM information_schema.columns WHERE table_schema = 'main' AND table_name = '${t}' ORDER BY ordinal_position`
      );
      return res.rows.map((r) => ({ column: String(r.column), type: String(r.type) }));
    },
    query: async (sql) => {
      sqlLog.push(sql);
      return (await client.query(sql)).rows;
    },
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-conf-"));
    dbPath = path.join(dir, "conf.duckdb");
    const instance = await DuckDBInstance.create(dbPath);
    const conn: DuckDBConnection = await instance.connect();
    await conn.run(
      `CREATE TABLE orders AS
       SELECT i AS id,
              CASE WHEN i % 3 = 0 THEN 'paid' WHEN i % 3 = 1 THEN 'shipped' ELSE 'pending' END AS status,
              i * 1.5 AS amount
       FROM generate_series(1, 300) t(i);
       CREATE TABLE tiny AS SELECT * FROM (VALUES ('a', 1), ('b', 2), ('a', 3)) v(k, n);
       CREATE TABLE big AS SELECT i AS id FROM generate_series(1, 5000) t(i);`
    );
    conn.closeSync();
    instance.closeSync();
    client = await duckdbDialect.connect(dbPath);
    sqlLog = [];
  });

  afterEach(async () => {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
    clearProfileDepthChannels();
  });

  it("metadata 档：真实引擎零聚合（无 query 调用），列型来自 information_schema", async () => {
    const card = await collectSchemaCard({
      sourceId: "conf",
      probe,
      quoteIdent: (n) => `"${n}"`,
      profileDepth: "metadata",
    });
    expect(sqlLog).toHaveLength(0);
    expect(card.tables.find((t) => t.name === "orders")?.columns.map((c) => c.name)).toEqual([
      "id",
      "status",
      "amount",
    ]);
    expect(card.profileCoverage?.every((c) => c.status === "skipped")).toBe(true);
    expect(card.tables.every((t) => t.columns.every((c) => c.method === "metadata"))).toBe(true);
  });

  it("bounded-sample 档（TABLESAMPLE 真实执行）：采样统计 + sampled 口径", async () => {
    const card = await collectSchemaCard({
      sourceId: "conf",
      probe,
      quoteIdent: (n) => `"${n}"`,
      profileDepth: "bounded-sample",
      sample: { rows: 100, mode: "tablesample" },
    });
    // USING SAMPLE 真实下发引擎
    expect(sqlLog.some((s) => s.includes("USING SAMPLE 100 ROWS"))).toBe(true);
    expect(card.profileMode).toBe("bounded-sample");
    const orders = card.tables.find((t) => t.name === "orders")!;
    expect(orders.columns.find((c) => c.name === "status")?.method).toBe("sampled");
    expect(orders.columns.find((c) => c.name === "status")?.cardinality).toBeDefined();
    expect(orders.columns.find((c) => c.name === "status")?.topValues?.length).toBeGreaterThan(0);
    // tiny 表 3 行 ≤ 哨兵上限 → 精确行数
    expect(card.tables.find((t) => t.name === "tiny")?.rowCount).toBe(3);
    expect(card.sampledRows).toBeGreaterThan(0);
    expect(card.profileCoverage?.find((c) => c.table === "orders")?.status).toBe("sampled");
  });

  it("bounded-sample 档（LIMIT 形态）：大表不冒充精确行数", async () => {
    const card = await collectSchemaCard({
      sourceId: "conf",
      probe,
      quoteIdent: (n) => `"${n}"`,
      profileDepth: "bounded-sample",
    });
    // orders(300 行)/tiny(3 行) ≤ 哨兵上限 1000 → 精确；big(5000 行) > 上限 → rowCount 缺省
    expect(card.tables.find((t) => t.name === "orders")?.rowCount).toBe(300);
    expect(card.tables.find((t) => t.name === "big")?.rowCount).toBeUndefined();
    expect(card.tables.find((t) => t.name === "big")?.columns[0].method).toBe("sampled");
  });

  it("deep 档（显式）：真实精确聚合 exact 口径；超预算表降级 skipped 不硬跑", async () => {
    const card = await collectSchemaCard({
      sourceId: "conf",
      probe,
      quoteIdent: (n) => `"${n}"`,
      profileDepth: "deep",
      maxTableRows: 1000, // big(5000 行) 超预算
    });
    const orders = card.tables.find((t) => t.name === "orders")!;
    expect(card.profileMode).toBe("deep");
    expect(orders.rowCount).toBe(300);
    expect(orders.rowCountMethod).toBe("exact");
    expect(orders.columns.find((c) => c.name === "status")?.cardinality).toBe(3);
    expect(orders.columns.find((c) => c.name === "status")?.method).toBe("exact");
    expect(orders.columns.find((c) => c.name === "amount")?.min).toBe("1.5");

    // big 超预算降级：无对 big 的 COUNT(DISTINCT) 聚合查询，coverage skipped
    const bigAgg = sqlLog.find((s) => s.includes('"big"') && s.includes("COUNT(DISTINCT"));
    expect(bigAgg).toBeUndefined();
    const bigCov = card.profileCoverage!.find((c) => c.table === "big");
    expect(bigCov?.status).toBe("skipped");
    expect(bigCov?.reason).toContain("超预算");
    expect(card.tables.some((t) => t.name === "big")).toBe(false);
  });
});

// ------------------------------------------------------------------
// 夹具二：manager 文件源全链路（生产探针路径 + HTTP 层）
// ------------------------------------------------------------------

const SOURCE: FileSourceConfig = { id: "csv1", name: "销售表", kind: "file", enabled: true };
const CSV = Buffer.from("city,amount\n北京,100\n上海,250\n北京,80\n广州,90\n", "utf-8");

describe("三档画像: manager + HTTP 全栈（真实 DuckDB 文件源）", () => {
  let rootDir: string;
  let configPath: string;
  let filesDir: string;
  let schemaCardsDir: string;
  let manager: ReturnType<typeof createDatasourceManager>;

  async function waitFor(cond: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!(await cond())) {
      if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  beforeEach(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-mgr-"));
    configPath = path.join(rootDir, "datasources.json");
    filesDir = path.join(rootDir, "files");
    schemaCardsDir = path.join(rootDir, "schema-cards");
    fs.writeFileSync(configPath, JSON.stringify({ sources: [SOURCE] }), "utf-8");
    manager = createDatasourceManager({ configPath, filesDir, schemaCardsDir });
    await manager.ingestFiles("csv1", [{ name: "sales.csv", data: CSV }]);
  });

  afterEach(async () => {
    await manager.close("csv1").catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    clearProfileDepthChannels("csv1");
  });

  it("默认档：本地文件源 → bounded-sample（积极画像保留 + sampled 口径）", async () => {
    await manager.tools(SOURCE);
    await waitFor(async () => (await manager.getSchemaCard("csv1")) !== null);
    const got = await manager.getSchemaCard("csv1");
    expect(got!.card.profileMode).toBe("bounded-sample");
    const city = got!.card.tables[0].columns.find((c) => c.name === "city");
    expect(city?.method).toBe("sampled");
    expect(city?.cardinality).toBe(3); // 北京/上海/广州
    // 小表（4 行 ≤ 哨兵上限）保留精确行数
    expect(got!.card.tables[0].rowCount).toBe(4);
    expect(got!.card.tables[0].rowCountMethod).toBe("exact");
    expect(got!.card.sampledRows).toBeGreaterThan(0);
    expect(got!.card.schemaVersion).toBe(2);
  });

  it("显式 deep：primed 通道 + refresh → 全量精确聚合 exact 口径", async () => {
    primeProfileDepth("csv1", "deep");
    await manager.refreshSchemaCard("csv1");
    const got = await manager.getSchemaCard("csv1");
    expect(got!.card.profileMode).toBe("deep");
    const city = got!.card.tables[0].columns.find((c) => c.name === "city");
    expect(city?.method).toBe("exact");
    expect(city?.cardinality).toBe(3);
    expect(got!.card.tables[0].rowCount).toBe(4);
  });

  it("HTTP 层：POST refresh body.profileDepth 全栈穿线（202 → 后台建卡生效）", async () => {
    const http = createDatasourceHttpHandlers({ datasources: manager });
    const res = await http.handleDatasources(
      "POST",
      "/csv1/schema-card/refresh",
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({ profileDepth: "deep" }),
        headers: { "content-type": "application/json" },
      })
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { accepted: boolean; profileDepth: string };
    expect(body.accepted).toBe(true);
    expect(body.profileDepth).toBe("deep"); // 显式档回显
    await waitFor(async () => {
      const got = await manager.getSchemaCard("csv1");
      return got !== null && got.card.profileMode === "deep";
    });
    const got = await manager.getSchemaCard("csv1");
    expect(got!.card.tables[0].columns.find((c) => c.name === "city")?.method).toBe("exact");
  });

  it("HTTP 层：非法 profileDepth → 400；缺省 body → 按源默认档回显", async () => {
    const http = createDatasourceHttpHandlers({ datasources: manager });
    const bad = await http.handleDatasources(
      "POST",
      "/csv1/schema-card/refresh",
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({ profileDepth: "full-scan" }),
        headers: { "content-type": "application/json" },
      })
    );
    expect(bad.status).toBe(400);

    const def = await http.handleDatasources(
      "POST",
      "/csv1/schema-card/refresh",
      new Request("http://localhost", { method: "POST" })
    );
    expect(def.status).toBe(202);
    const body = (await def.json()) as { profileDepth: string };
    expect(body.profileDepth).toBe("bounded-sample"); // 本地文件源默认档
  });

  it("HTTP 层 GET schema-card 透出 profileMode 与 coverage", async () => {
    const http = createDatasourceHttpHandlers({ datasources: manager });
    await manager.refreshSchemaCard("csv1");
    const res = await http.handleDatasources(
      "GET",
      "/csv1/schema-card",
      new Request("http://localhost")
    );
    const body = (await res.json()) as {
      profileMode: string;
      coverage: { table: string; status: string }[];
      card: { profileCoverage?: { table: string; status: string }[] };
    };
    expect(body.profileMode).toBe("bounded-sample");
    expect(body.coverage).toEqual([{ table: "sales", status: "sampled" }]);
    expect(body.card.profileCoverage).toEqual([{ table: "sales", status: "sampled" }]);
  });
});
