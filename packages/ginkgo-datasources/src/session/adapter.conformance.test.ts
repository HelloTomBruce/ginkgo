import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MODEL_QUERY_ARG_KEYS } from "../gateway/policy";
import {
  composeDatasourceTools,
  type ComposeDatasourcesManager,
  type ComposedDatasourceTool,
} from "./compose";
import { resolveSessionSources } from "./resolveSessionSources";
import type { DatasourceSelection, DatasourceSourceSummary } from "@ginkgolab/app-sdk";
import { createDatasourceManager, type DatasourceToolBinding } from "../manager";
import { DIALECTS, type DbDialectClient } from "../connectors/db/dialect";
import { createDbToolsConnection } from "../connectors/db/dbTools";

/**
 * TASK-106 · 数据源接入 conformance（RFC T0.6 §2 契约一 F1.1–F1.7 + §3.5/F2.5 模型面同源）。
 *
 * 与 compose.test.ts / resolveSessionSources.test.ts（单元级）互补：本文件模拟
 * 「应用作者接入数据源」的**完整接入流**——manager（临时目录真 manager 或镜像
 * manager 绑定语义的 stub）→ `composeDatasourceTools`（./session 唯一组合出口）
 * → 对组合产物逐项断言契约冻结点，端到端验证「宣称 = 装配」：
 *
 * - 工具面：`${sourceId}_${name}` 命名约定；execute_sql inputSchema 白名单仅
 *   {sql, params}——**直接比对 gateway/policy 的 MODEL_QUERY_ARG_KEYS**（F2.5
 *   同源：schema 事实来源是真实 dbTools 定义产物，非手写副本）；
 * - 同源断言（F1.3）：composition.activeSources / diagnostics / resolution 与
 *   resolveSessionSources 同参产物逐字段一致；
 * - permissions 同源（F1.5 门禁词汇）：每个组合工具 descriptor.permissions ===
 *   "datasources.read"；
 * - 失败诊断（F1.2 延伸）：单源绑定失败 fail-soft、诊断结构化（id/code/message）、
 *   永不 throw；
 * - 三态选择（F1.1）：undefined / [] / 非空在组合面的端到端行为（含未知/停用
 *   id 诊断透传），三态可区分、禁止 truthy 合并。
 */

/** RFC §2.2 DatasourceToolsComposition 冻结四字段 + 组合器唯一允许的增量（queryPolicy 透传登记位） */
const COMPOSITION_ALLOWED_KEYS = new Set([
  "tools",
  "activeSources",
  "diagnostics",
  "resolution",
  "queryPolicy",
]);

/** F2.5/C2：策略键永不进模型 schema（白名单之外的一切，含这三个历史策略键） */
const POLICY_KEYS_NEVER_IN_MODEL_SCHEMA = ["skipCache", "bypassExplain", "cacheTtlMs"] as const;

/** 与 manager.ts DB_SOURCE_TOOLS 同源的镜像（真实摘要携带的原文工具名清单） */
const DB_SOURCE_TOOLS = ["execute_sql", "list_tables", "describe_table"];

// 沉默 fail-soft 遥测与 resolveActive 的 unknown/disabled console.warn（被断言行为本身，不进测试输出）
const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

afterEach(() => {
  warnSpy.mockClear();
});

// ─────────────────────────────────────────────────────────────────────────
// 桩与产物构造
// ─────────────────────────────────────────────────────────────────────────

function fakeDialectClient(): DbDialectClient {
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    close: async () => {},
  };
}

/**
 * 复刻 manager.tools 的绑定映射（name/originalName/description/inputSchema/call，
 * manager.ts tools() 逐字镜像），工具定义来源是**真实 dbTools 产物**
 * （createDbToolsConnection().listTools()——execute_sql schema 即 F2.5 白名单的
 * 唯一事实实现，装配期键集漂移即抛错）。不触达真实连接（listTools 纯定义面）。
 */
async function managerStyleBindings(
  sourceId: string,
  dbType: keyof typeof DIALECTS
): Promise<DatasourceToolBinding[]> {
  const conn = createDbToolsConnection(DIALECTS[dbType], fakeDialectClient(), sourceId);
  const raw = await conn.listTools();
  return raw.map((t) => ({
    name: `${sourceId}_${t.name}`,
    originalName: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    mutating: false,
    call: async () => ({ rows: [], rowCount: 0 }),
  }));
}

interface StubSource {
  id: string;
  name: string;
  kind: "db" | "file";
  enabled: boolean;
  dbType?: string;
  /** get(id) 返回 undefined（组合面 fail-soft 的 get 失败分支） */
  getThrows?: boolean;
  /** tools(conf) 抛错（组合面 fail-soft 的绑定失败分支） */
  toolsThrows?: boolean;
}

/**
 * 逐字镜像真实 manager 语义的 stub（resolveActive/list 语义与 manager.ts 一致），
 * 绑定面经 managerStyleBindings 产出真实 dbTools 定义——组合器看到的绑定形状
 * 与真 manager 产物同构。
 */
function stubManager(sources: StubSource[]): ComposeDatasourcesManager {
  const enabled = sources.filter((s) => s.enabled);
  return {
    resolveActive(ids?: string[]) {
      const enabledMap = new Map(
        enabled.map((s) => [
          s.id,
          {
            id: s.id,
            name: s.name,
            kind: s.kind,
            dbType: s.kind === "db" ? s.dbType : undefined,
            tools: DB_SOURCE_TOOLS,
          },
        ])
      );
      if (ids === undefined) return [...enabledMap.values()];
      return ids.flatMap((id) => {
        const hit = enabledMap.get(id);
        return hit ? [hit] : [];
      });
    },
    list() {
      return sources.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        enabled: s.enabled,
        dbType: s.kind === "db" ? s.dbType : undefined,
      }));
    },
    get(id: string) {
      const s = sources.find((x) => x.id === id);
      if (!s || s.getThrows) return undefined;
      return { id: s.id, name: s.name, kind: s.kind } as never;
    },
    async tools(conf: { id: string }) {
      const s = sources.find((x) => x.id === conf.id);
      if (!s) return [];
      if (s.toolsThrows) throw new Error(`绑定失败: ${conf.id}`);
      return managerStyleBindings(s.id, (s.dbType ?? "postgres") as keyof typeof DIALECTS);
    },
  };
}

/** F1.3 同源：composition 与 resolveSessionSources 同参产物逐字段一致（诊断允许追加、禁止改写/丢失） */
function expectSameOrigin(
  manager: ComposeDatasourcesManager,
  selection: DatasourceSelection,
  composed: { activeSources: DatasourceSourceSummary[]; diagnostics: unknown[]; resolution: string }
) {
  const direct = resolveSessionSources(manager, selection);
  expect(composed.activeSources, "activeSources 必须与 resolver 同参产物逐字段一致").toEqual(
    direct.activeSources
  );
  expect(composed.resolution, "resolution 必须与 resolver 同参 mode 一致").toBe(direct.mode);
  // 选择期诊断逐字段透传（组合器只允许**追加**绑定失败诊断）
  expect(
    composed.diagnostics.slice(0, direct.diagnostics.length),
    "选择期诊断必须逐字段透传（不得改写/丢失）"
  ).toEqual(direct.diagnostics);
  return direct;
}

/** 宣称 = 装配：prompt 消费面 sourceId 集合与实际装配工具 sourceId 集合一致 */
function expectClaimEqualsAssembly(
  composed: Awaited<ReturnType<typeof composeDatasourceTools>>
) {
  const assembledIds = new Set(
    Object.values(composed.tools).map((t) => (t as ComposedDatasourceTool).sourceId)
  );
  expect(
    assembledIds,
    "实际装配工具的 sourceId 集合必须与 activeSources（prompt 宣称源）集合一致"
  ).toEqual(new Set(composed.activeSources.map((s) => s.id)));
  // 逐源：摘要宣称的原文工具名 ⇔ 装配键集合双向一致
  for (const s of composed.activeSources) {
    const declared = new Set((s.tools ?? []).map((n) => `${s.id}_${n}`));
    const assembled = new Set(
      Object.entries(composed.tools)
        .filter(([, t]) => (t as ComposedDatasourceTool).sourceId === s.id)
        .map(([k]) => k)
    );
    expect(assembled, `源 ${s.id} 的宣称工具集与装配键集不一致`).toEqual(declared);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 场景 A · 真 manager 端到端（临时目录配置 + 真实 DuckDB 文件源，零 mock）
// ─────────────────────────────────────────────────────────────────────────

describe("接入 conformance · 真 manager 端到端（临时目录 + 真实 DuckDB 文件源）", () => {
  let rootDir: string;
  let realManager: ReturnType<typeof createDatasourceManager>;
  let manager: ComposeDatasourcesManager;
  const CSV = Buffer.from("zone,orders\nalpha,7\nbeta,35\n", "utf-8");

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-conformance-"));
    const configPath = path.join(rootDir, "datasources.json");
    // db 源刻意只放停用项（诊断分型输入）；启用面只有 csv1 文件源（DuckDB 进程内，零网络）
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sources: [
          {
            id: "db-off",
            name: "归档库",
            kind: "db",
            dbType: "postgres",
            connectionString: "postgres://archive.invalid:5432/archivedb",
            enabled: false,
          },
          { id: "csv1", name: "销售表", kind: "file", enabled: true },
        ],
      }),
      "utf-8"
    );
    // 结构兼容断言（编译期，Q1.2）：真实 DatasourceManager 满足组合器窄接口
    realManager = createDatasourceManager({
      configPath,
      filesDir: path.join(rootDir, "files"),
    });
    manager = realManager;
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  async function ingestSample() {
    const manifest = await realManager.ingestFiles("csv1", [
      { name: "zone_stats.csv", data: CSV },
    ]);
    expect(manifest.tables.map((t) => t.table)).toEqual(["zone_stats"]);
  }

  it("工具面：命名约定 + execute_sql 模型面白名单 = MODEL_QUERY_ARG_KEYS（F2.5 同源）+ descriptor 词汇", async () => {
    await ingestSample();
    const c = await composeDatasourceTools({
      manager,
      selection: undefined,
      appId: "app-x",
      sessionId: "s-1",
    });

    expect(Object.keys(c.tools).sort()).toEqual([
      "csv1_describe_table",
      "csv1_execute_sql",
      "csv1_list_tables",
    ]);

    for (const [key, tool] of Object.entries(c.tools)) {
      const t = tool as ComposedDatasourceTool;
      // `${sourceId}_${name}` 命名约定
      expect(key).toBe(`${t.sourceId}_${t.originalName}`);
      expect(t.sourceId).toBe("csv1");
      expect(typeof t.call).toBe("function");
      // descriptor 词汇（RFC §4.2 / F3.1 在本包的装配时取值）
      expect(t.permissions).toBe("datasources.read");
      expect(t.mutating).toBe(false);
      expect(t.timeoutClass).toBe("standard");
      expect(t.hasOwnTimeout).toBe(false);
    }

    // F2.5 同源：execute_sql inputSchema 白名单键集逐字等于 policy.MODEL_QUERY_ARG_KEYS
    const exec = c.tools["csv1_execute_sql"] as ComposedDatasourceTool;
    const schema = exec.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    const propKeys = Object.keys(schema.properties ?? {});
    expect(propKeys.sort()).toEqual([...MODEL_QUERY_ARG_KEYS].sort());
    expect(schema.required).toEqual(["sql"]);
    // 负向：历史策略键永不进模型 schema（C2）
    for (const policyKey of POLICY_KEYS_NEVER_IN_MODEL_SCHEMA) {
      expect(propKeys, `策略键 ${policyKey} 不得进模型 schema（F2.5/C2）`).not.toContain(
        policyKey
      );
    }
  });

  it("组合工具可真实执行：call → 统一执行器 → DuckDB 返回行（接入流闭环，非纯元数据面）", async () => {
    await ingestSample();
    const c = await composeDatasourceTools({ manager, selection: ["csv1"] });
    const exec = c.tools["csv1_execute_sql"] as ComposedDatasourceTool;
    const out = (await exec.call({
      sql: "SELECT sum(orders) AS total FROM zone_stats",
    })) as { rows?: Record<string, unknown>[]; rowCount?: number };
    expect(out.rows).toEqual([{ total: 42 }]);
    expect(out.rowCount).toBe(1);
  });

  it("三态选择端到端（F1.1）：undefined / [] / 非空可区分，未知·停用 id 诊断结构化透传", async () => {
    await ingestSample();

    // 三态一：undefined → 应用默认（全部启用源），mode=app-default
    const byDefault = await composeDatasourceTools({ manager, selection: undefined });
    expect(byDefault.resolution).toBe("app-default");
    expect(Object.keys(byDefault.tools).sort()).toEqual([
      "csv1_describe_table",
      "csv1_execute_sql",
      "csv1_list_tables",
    ]);
    expect(byDefault.diagnostics).toEqual([]);

    // 三态二：[] → 用户显式无源（mode=explicit-none，不与 undefined 合并）
    const explicitNone = await composeDatasourceTools({ manager, selection: [] });
    expect(explicitNone.resolution).toBe("explicit-none");
    expect(explicitNone.tools).toEqual({});
    expect(explicitNone.activeSources).toEqual([]);
    expect(explicitNone.diagnostics).toEqual([]);

    // 三态可区分（禁止 truthy 合并）
    expect(byDefault.resolution).not.toBe(explicitNone.resolution);
    expect(byDefault.activeSources).not.toEqual(explicitNone.activeSources);

    // 三态三：非空 → 仅有效选中源装配；未知/停用 id 结构化诊断（F1.2），永不 throw
    const filtered = await composeDatasourceTools({
      manager,
      selection: ["ghost-x", "csv1", "db-off"],
    });
    expect(filtered.resolution).toBe("filtered");
    expect(Object.keys(filtered.tools).sort()).toEqual([
      "csv1_describe_table",
      "csv1_execute_sql",
      "csv1_list_tables",
    ]);
    expect(filtered.diagnostics.map((d) => [d.id, d.code])).toEqual([
      ["ghost-x", "unknown-source"],
      ["db-off", "disabled-source"],
    ]);
    for (const d of filtered.diagnostics) {
      expect(typeof d.message).toBe("string");
      expect(d.message.length).toBeGreaterThan(0);
      expect(d.message).toContain(d.id);
    }
  });

  it("同源断言（F1.3）：三种 selection 下 composition 与 resolveSessionSources 同参产物逐字段一致", async () => {
    await ingestSample();
    for (const selection of [undefined, [], ["ghost-x", "csv1", "db-off"]] as DatasourceSelection[]) {
      const c = await composeDatasourceTools({ manager, selection });
      const direct = expectSameOrigin(manager, selection, c);
      // 健康路径：组合器不得追加任何额外诊断
      expect(c.diagnostics, "健康路径不得追加绑定诊断").toHaveLength(direct.diagnostics.length);
    }
  });

  it("组合面窄形状（F1.3）：产物键集冻结，零 manager 写面/实例泄露", async () => {
    await ingestSample();
    const c = await composeDatasourceTools({ manager, selection: undefined });
    const unexpected = Object.keys(c).filter((k) => !COMPOSITION_ALLOWED_KEYS.has(k));
    expect(
      unexpected,
      `组合面出现冻结形状之外的键（F1.3 窄接口被破坏）：${unexpected.join(", ")}`
    ).toEqual([]);
    // 「不暴露 DatasourceManager 任何写面」的最直接形态：manager 本体不得出现在产物上
    expect(Object.keys(c)).not.toContain("manager");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 场景 B · stub manager（绑定面诊断分型 / 宣称=装配缺口观测）
// ─────────────────────────────────────────────────────────────────────────

describe("接入 conformance · stub manager（fail-soft 分型与宣称=装配缺口观测）", () => {
  it("多源接入：命名约定 + 宣称=装配（sourceId 集合一致）+ permissions 同源（F1.5 词汇）", async () => {
    const manager = stubManager([
      { id: "db-a", name: "订单库", kind: "db", enabled: true, dbType: "postgres" },
      { id: "db-b", name: "用户库", kind: "db", enabled: true, dbType: "mysql" },
    ]);
    const c = await composeDatasourceTools({ manager, selection: undefined });

    const toolList = Object.values(c.tools) as ComposedDatasourceTool[];
    expect(toolList).toHaveLength(6);
    // `${sourceId}_${name}` 命名约定
    for (const [key, tool] of Object.entries(c.tools)) {
      const t = tool as ComposedDatasourceTool;
      expect(key).toBe(`${t.sourceId}_${t.originalName}`);
    }
    // 宣称 = 装配：prompt 消费面（activeSources）与实际装配工具 sourceId 集合一致
    expectClaimEqualsAssembly(c);
    // permissions 同源：每个组合工具 descriptor.permissions === "datasources.read"（F1.5 门禁词汇一致）
    for (const t of toolList) {
      expect(t.permissions).toBe("datasources.read");
    }
  });

  it("多源同源断言（F1.3）：undefined selection 下与 resolver 同参产物逐字段一致", async () => {
    const manager = stubManager([
      { id: "db-a", name: "订单库", kind: "db", enabled: true, dbType: "postgres" },
      { id: "file-c", name: "知识库文件", kind: "file", enabled: true },
    ]);
    const c = await composeDatasourceTools({ manager, selection: undefined });
    const direct = expectSameOrigin(manager, undefined, c);
    expect(c.diagnostics).toHaveLength(direct.diagnostics.length);
    expect(c.resolution).toBe("app-default");
  });

  it("单源绑定失败 → fail-soft 永不 throw：结构化诊断（id/code/message），其余源照常，缺口可观测", async () => {
    const manager = stubManager([
      { id: "db-ok", name: "正常库", kind: "db", enabled: true, dbType: "postgres" },
      { id: "db-bad", name: "坏库", kind: "db", enabled: true, dbType: "mysql", toolsThrows: true },
    ]);
    // 永不 throw：await 正常 resolve 即为证明（reject 会使本测试失败）
    const c = await composeDatasourceTools({
      manager,
      selection: undefined,
      appId: "app-x",
      sessionId: "s-9",
    });

    // 其余源照常组合
    expect(Object.keys(c.tools).sort()).toEqual([
      "db-ok_describe_table",
      "db-ok_execute_sql",
      "db-ok_list_tables",
    ]);
    // 结构化诊断：id/code/message 三件套齐全，code 落在冻结枚举内
    expect(c.diagnostics).toHaveLength(1);
    const d = c.diagnostics[0];
    expect(d.id).toBe("db-bad");
    expect(["unknown-source", "disabled-source"]).toContain(d.code);
    expect(typeof d.message).toBe("string");
    expect(d.message.length).toBeGreaterThan(0);
    expect(d.message).toContain("db-bad");

    // 同源前缀：选择期诊断（空）逐字段保留
    const direct = expectSameOrigin(manager, undefined, c);
    expect(c.diagnostics.slice(0, direct.diagnostics.length)).toEqual(direct.diagnostics);

    // 宣称-装配缺口可观测：缺口源集合 = activeSources − 装配 sourceId 集合 = 诊断 id 集合
    const claimed = new Set(c.activeSources.map((s) => s.id));
    const assembled = new Set(
      Object.values(c.tools).map((t) => (t as ComposedDatasourceTool).sourceId)
    );
    const gap = [...claimed].filter((id) => !assembled.has(id));
    expect(gap).toEqual(c.diagnostics.map((x) => x.id));
  });

  it("单源 get 失败（get→undefined）→ fail-soft 结构化诊断，不阻断其余源", async () => {
    const manager = stubManager([
      { id: "db-x", name: "X", kind: "db", enabled: true, dbType: "postgres", getThrows: true },
      { id: "db-y", name: "Y", kind: "db", enabled: true, dbType: "postgres" },
    ]);
    const c = await composeDatasourceTools({ manager, selection: undefined });
    expect(Object.keys(c.tools).sort()).toEqual([
      "db-y_describe_table",
      "db-y_execute_sql",
      "db-y_list_tables",
    ]);
    expect(c.diagnostics).toHaveLength(1);
    expect(c.diagnostics[0].id).toBe("db-x");
    expect(c.diagnostics[0].message).toContain("db-x");
  });

  it("全部源绑定失败 → tools 空 + 逐源诊断 + mode 保持，仍正常返回（不 throw）", async () => {
    const manager = stubManager([
      { id: "db-1", name: "一", kind: "db", enabled: true, dbType: "postgres", toolsThrows: true },
      { id: "db-2", name: "二", kind: "db", enabled: true, dbType: "postgres", toolsThrows: true },
    ]);
    const c = await composeDatasourceTools({ manager, selection: undefined });
    expect(c.tools).toEqual({});
    expect(c.diagnostics.map((d) => d.id)).toEqual(["db-1", "db-2"]);
    expect(c.resolution).toBe("app-default");
    // 同源仍成立：解析面产物不受绑定失败影响
    expectSameOrigin(manager, undefined, c);
  });
});
