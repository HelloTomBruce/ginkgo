import { describe, it, expect, vi, afterEach } from "vitest";
import {
  composeDatasourceTools,
  type ComposeDatasourcesManager,
  type ComposedDatasourceTool,
} from "./compose";
import type { DatasourceToolBinding } from "../manager";
import type { DatasourceSelection } from "@ginkgolab/app-sdk";
import { resolveSessionSources } from "./resolveSessionSources";

/**
 * TASK-104 组合面测试。F1.3 冻结纪律：
 * - activeSources/diagnostics/resolution 与 resolver 同源（同一产物透出）；
 * - 工具复用 manager.tools 既有绑定（命名 `${sourceId}_${name}`），组合器零 SQL 合成；
 * - fail-soft：单源失败不 throw，诊断进 composition.diagnostics；
 * - queryPolicy 仅透传登记，不消费。
 */

interface StubSource {
  id: string;
  name: string;
  kind: "db" | "file";
  enabled: boolean;
  dbType?: string;
  tools?: DatasourceToolBinding[];
  getThrows?: boolean;
  toolsThrows?: boolean;
}

const DB_SOURCE_TOOLS = ["execute_sql", "list_tables", "describe_table"];

function binding(
  name: string,
  overrides: Partial<DatasourceToolBinding> = {}
): DatasourceToolBinding {
  return {
    name,
    originalName: name.split("_").slice(1).join("_") || name,
    description: undefined,
    inputSchema: { type: "object" },
    mutating: false,
    call: async () => ({ ok: true }),
    ...overrides,
  };
}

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
    async tools() {
      return [];
    },
  };
}

/** 带 per-source tools 产物的桩（覆盖 get/tools 路由） */
function routingManager(sources: StubSource[]): ComposeDatasourcesManager {
  const base = stubManager(sources);
  return {
    ...base,
    get(id: string) {
      const s = sources.find((x) => x.id === id);
      if (!s || s.getThrows) return undefined;
      return { id: s.id, name: s.name, kind: s.kind } as never;
    },
    async tools(conf: { id: string }) {
      const s = sources.find((x) => x.id === conf.id);
      if (!s) return [];
      if (s.toolsThrows) throw new Error(`绑定失败: ${conf.id}`);
      return s.tools ?? [];
    },
  };
}

const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

afterEach(() => {
  warnSpy.mockClear();
});

describe("composeDatasourceTools 组合面（F1.3）", () => {
  it("多源组合：复用既有绑定命名并附 descriptor 元数据", async () => {
    const manager = routingManager([
      {
        id: "db-a",
        name: "订单库",
        kind: "db",
        enabled: true,
        dbType: "postgres",
        tools: [binding("db-a_execute_sql"), binding("db-a_list_tables")],
      },
      {
        id: "db-b",
        name: "用户库",
        kind: "db",
        enabled: true,
        dbType: "mysql",
        tools: [binding("db-b_execute_sql", { mutating: true })],
      },
    ]);
    const r = await composeDatasourceTools({ manager, selection: undefined });

    expect(Object.keys(r.tools).sort()).toEqual([
      "db-a_execute_sql",
      "db-a_list_tables",
      "db-b_execute_sql",
    ]);
    const a = r.tools["db-a_execute_sql"] as ComposedDatasourceTool;
    expect(a.sourceId).toBe("db-a");
    expect(a.permissions).toBe("datasources.read");
    expect(a.mutating).toBe(false);
    expect(a.timeoutClass).toBe("standard");
    expect(a.hasOwnTimeout).toBe(false);
    // binding 其余字段原样保留
    expect(a.originalName).toBe("execute_sql");
    expect(typeof a.call).toBe("function");
    // mutating 声明保留（binding 显式 true 不被覆盖）
    const b = r.tools["db-b_execute_sql"] as ComposedDatasourceTool;
    expect(b.mutating).toBe(true);
    // 同源：resolution/activeSources 与 resolver 产物一致
    expect(r.resolution).toBe("app-default");
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a", "db-b"]);
    expect(r.diagnostics).toEqual([]);
  });

  it("单源 tools() 抛错 → fail-soft：诊断含该源，其余源照常组合，永不 throw", async () => {
    const manager = routingManager([
      {
        id: "db-ok",
        name: "正常库",
        kind: "db",
        enabled: true,
        tools: [binding("db-ok_execute_sql")],
      },
      {
        id: "db-bad",
        name: "坏库",
        kind: "db",
        enabled: true,
        toolsThrows: true,
      },
    ]);
    const r = await composeDatasourceTools({
      manager,
      selection: undefined,
      appId: "general",
      sessionId: "s1",
    });
    expect(Object.keys(r.tools)).toEqual(["db-ok_execute_sql"]);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0].id).toBe("db-bad");
    expect(r.diagnostics[0].code).toBe("unknown-source");
    expect(r.diagnostics[0].message).toContain("db-bad");
    // fail-soft 遥测明细携带归属
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("db-bad")
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("appId=general")
    );
  });

  it("get 取回 undefined → fail-soft 诊断，不阻断其余源", async () => {
    const manager = routingManager([
      { id: "db-x", name: "X", kind: "db", enabled: true, getThrows: true },
      {
        id: "db-y",
        name: "Y",
        kind: "db",
        enabled: true,
        tools: [binding("db-y_execute_sql")],
      },
    ]);
    const r = await composeDatasourceTools({ manager, selection: undefined });
    expect(Object.keys(r.tools)).toEqual(["db-y_execute_sql"]);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0].id).toBe("db-x");
    expect(warnSpy).toHaveBeenCalled();
  });

  it("全部源失败 → tools 为空 + 逐源诊断，仍正常返回（不 throw）", async () => {
    const manager = routingManager([
      { id: "db-1", name: "一", kind: "db", enabled: true, toolsThrows: true },
      { id: "db-2", name: "二", kind: "db", enabled: true, toolsThrows: true },
    ]);
    const r = await composeDatasourceTools({ manager, selection: undefined });
    expect(r.tools).toEqual({});
    expect(r.diagnostics).toHaveLength(2);
    expect(r.resolution).toBe("app-default");
  });

  it("selection 三态与 resolver 集成：[] 显式无源 / 非空过滤 + 未知 id 诊断透传", async () => {
    const manager = routingManager([
      {
        id: "db-a",
        name: "A",
        kind: "db",
        enabled: true,
        tools: [binding("db-a_execute_sql")],
      },
      { id: "ghost", name: "幽灵", kind: "db", enabled: false },
    ]);
    const none = await composeDatasourceTools({
      manager,
      selection: [] as DatasourceSelection,
    });
    expect(none.resolution).toBe("explicit-none");
    expect(none.tools).toEqual({});
    expect(none.activeSources).toEqual([]);

    const filtered = await composeDatasourceTools({
      manager,
      selection: ["db-a", "ghost"] as DatasourceSelection,
    });
    expect(filtered.resolution).toBe("filtered");
    expect(Object.keys(filtered.tools)).toEqual(["db-a_execute_sql"]);
    // resolver 诊断（未知/停用 id）透传进组合诊断
    expect(filtered.diagnostics.some((d) => d.id === "ghost")).toBe(true);
  });

  it("queryPolicy 仅透传登记：传入挂载、缺省不挂载", async () => {
    const manager = routingManager([]);
    const policy = {
      purpose: "agent-query",
      readOnly: true,
    } as never;
    const withPolicy = await composeDatasourceTools({
      manager,
      selection: undefined,
      queryPolicy: policy,
    });
    expect(withPolicy.queryPolicy).toBe(policy);
    const withoutPolicy = await composeDatasourceTools({
      manager,
      selection: undefined,
    });
    expect("queryPolicy" in withoutPolicy).toBe(false);
  });

  it("与 resolver 同源声明：同 manager+selection 下 activeSources 逐字段一致", async () => {
    const manager = routingManager([
      {
        id: "db-a",
        name: "A",
        kind: "db",
        enabled: true,
        tools: [binding("db-a_execute_sql")],
      },
      { id: "db-off", name: "停用", kind: "db", enabled: false },
    ]);
    const sel = ["db-a", "db-off"] as DatasourceSelection;
    const direct = resolveSessionSources(manager, sel);
    const composed = await composeDatasourceTools({ manager, selection: sel });
    expect(composed.activeSources).toEqual(direct.activeSources);
    expect(composed.resolution).toBe(direct.mode);
    // 选择期诊断（停用 id）原样透传
    expect(composed.diagnostics.some((d) => d.id === "db-off")).toBe(true);
  });
});
