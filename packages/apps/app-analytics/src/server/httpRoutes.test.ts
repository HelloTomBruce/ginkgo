// @vitest-environment node
// 移植自宿主 /api/dashboards/** 路由测试（Phase 5：REST 面接缝化后，协议与
// 状态码映射断言随编排实现迁入包内，经 AppHttpHandler 直接驱动）。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AppHttpHandler } from "@ginkgolab/app-sdk";
import type { DatasourceManager, DynamicSourceConfig } from "@ginkgolab/datasources";
import { buildAnalyticsHttpHandlers } from "./httpRoutes";
import { dashboardStore, type DashboardRecord } from "./dashboardStore";

/** 接缝 mock：REST 面只验证协议/状态码/载荷形态，落盘行为由存储层单测覆盖 */
vi.mock("./dashboardStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dashboardStore")>();
  return {
    ...actual,
    dashboardStore: {
      list: vi.fn(),
      upsert: vi.fn(),
      get: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
  };
});

vi.mock("./methodologyLoader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./methodologyLoader")>();
  return {
    ...actual,
    buildMethodologyOverview: vi.fn(() => ({
      cards: [
        { id: "m_funnel", name: "获客漏斗复盘", presetQuery: "按渠道复盘获客成本与转化漏斗" },
      ],
    })),
  };
});

const RECORD: DashboardRecord = {
  id: "dash_ab12cd34",
  title: "Bug 收敛漏斗",
  dsl: "root = Root([funnel])",
  prompt: "本迭代 Bug 收敛情况",
  sourceNames: ["GitLab"],
  origin: { sessionId: "s1", messageId: "m1" },
  createdAt: 100,
  updatedAt: 200,
};

const storeMock = <K extends keyof typeof dashboardStore>(key: K) =>
  vi.mocked(dashboardStore[key] as unknown as ReturnType<typeof vi.fn>);

/** 构造 handlers：refreshArtifact 由测试注入（复刻工厂注入位） */
function makeHandlers(options: {
  datasources?: Partial<DatasourceManager>;
  refreshArtifact?: (input: { artifactId: string }) => Promise<
    | { ok: true; payload: string; stale?: string[] }
    | { ok: false; reason: string; error?: string }
  >;
}): AppHttpHandler[] {
  return buildAnalyticsHttpHandlers({
    datasources: {
      get: vi.fn(() => undefined),
      connect: vi.fn(),
      ...(options.datasources ?? {}),
    } as unknown as DatasourceManager,
    refreshArtifact:
      options.refreshArtifact ??
      (async () => ({ ok: false, reason: "unsupported", error: "未注入刷新引擎" })),
  });
}

function call(
  handlers: AppHttpHandler[],
  method: string,
  pattern: string,
  body?: unknown,
  query = ""
): Promise<Response> {
  const handler = handlers.find((h) => h.method === method && h.pattern === pattern);
  if (!handler) throw new Error(`handler 未声明: ${method} ${pattern}`);
  const raw = new Request(`http://localhost:3006/api/apps/analytics/${pattern}${query}`, {
    method,
    ...(body !== undefined
      ? {
          body: typeof body === "string" ? body : JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : {}),
  });
  const params = Object.fromEntries(
    handler.pattern.split("/").filter(Boolean).map((seg) => (seg.startsWith(":") ? [seg.slice(1), "dash_ab12cd34"] : [])).filter(Boolean)
  );
  return Promise.resolve(handler.handler({ raw, params }));
}

beforeEach(() => {
  vi.mocked(dashboardStore.get).mockResolvedValue(RECORD);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET dashboards（REST 面）", () => {
  it("返回摘要列表（不含 dsl）", async () => {
    const handlers = makeHandlers({});
    storeMock("list").mockResolvedValueOnce([{ id: RECORD.id, title: RECORD.title, updatedAt: 200 }]);
    const res = await call(handlers, "GET", "dashboards");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dashboards[0].id).toBe("dash_ab12cd34");
    expect(Object.keys(body.dashboards[0])).not.toContain("dsl");
  });

  it("methodology 查看入口 → 200 卡集（fixture 注入）", async () => {
    const handlers = makeHandlers({});
    const res = await call(handlers, "GET", "methodology");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cards[0].id).toBe("m_funnel");
  });
});

describe("POST dashboards（REST 面）", () => {
  it("收藏成功 → 201 + 摘要（不含 dsl）", async () => {
    const handlers = makeHandlers({});
    storeMock("upsert").mockResolvedValueOnce({ ok: true, record: RECORD });
    const res = await call(handlers, "POST", "dashboards", { dsl: RECORD.dsl, prompt: RECORD.prompt });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.dashboard.id).toBe("dash_ab12cd34");
    expect(Object.keys(body.dashboard)).not.toContain("dsl");
    expect(storeMock("upsert")).toHaveBeenCalledWith({ dsl: RECORD.dsl, prompt: RECORD.prompt });
  });

  it("dsl 缺失 → 400 + errors", async () => {
    const handlers = makeHandlers({});
    storeMock("upsert").mockResolvedValueOnce({ ok: false, status: 400, errors: ["dsl 不能为空"] });
    const res = await call(handlers, "POST", "dashboards", { prompt: "p" });
    expect(res.status).toBe(400);
    expect((await res.json()).errors).toContain("dsl 不能为空");
  });

  it("dsl 超限 → 413", async () => {
    const handlers = makeHandlers({});
    storeMock("upsert").mockResolvedValueOnce({ ok: false, status: 413, errors: ["dsl 超过 2097152 字符上限（2MB）"] });
    const res = await call(handlers, "POST", "dashboards", { dsl: "x" });
    expect(res.status).toBe(413);
  });

  it("非 JSON 请求体 → 400（原样透传给存储层校验）", async () => {
    const handlers = makeHandlers({});
    storeMock("upsert").mockResolvedValueOnce({ ok: false, status: 400, errors: ["请求体必须是 JSON 对象"] });
    const res = await call(handlers, "POST", "dashboards", "not-json");
    expect(res.status).toBe(400);
  });
});

describe("dashboards/:id（REST 面）", () => {
  it("GET 存在 → 200 完整记录（含 dsl）", async () => {
    const handlers = makeHandlers({});
    const res = await call(handlers, "GET", "dashboards/:id");
    expect(res.status).toBe(200);
    expect((await res.json()).dashboard.dsl).toBe("root = Root([funnel])");
  });

  it("GET 不存在 → 404", async () => {
    const handlers = makeHandlers({});
    storeMock("get").mockResolvedValueOnce(null);
    const res = await call(handlers, "GET", "dashboards/:id");
    expect(res.status).toBe(404);
  });

  it("PUT 重命名 → 200 摘要", async () => {
    const handlers = makeHandlers({});
    storeMock("update").mockResolvedValueOnce({
      ok: true,
      record: { ...RECORD, title: "新名字", updatedAt: 300 },
    });
    const res = await call(handlers, "PUT", "dashboards/:id", { title: "新名字" });
    expect(res.status).toBe(200);
    expect((await res.json()).dashboard.title).toBe("新名字");
    expect(storeMock("update")).toHaveBeenCalledWith("dash_ab12cd34", { title: "新名字" });
  });

  it("PUT 不存在 → 404；无字段 → 400；超限 → 413", async () => {
    const handlers = makeHandlers({});
    storeMock("update").mockResolvedValueOnce({ ok: false, status: 404, errors: ["x"] });
    expect((await call(handlers, "PUT", "dashboards/:id", { title: "x" })).status).toBe(404);
    storeMock("update").mockResolvedValueOnce({ ok: false, status: 400, errors: ["无可更新字段"] });
    expect((await call(handlers, "PUT", "dashboards/:id", {})).status).toBe(400);
    storeMock("update").mockResolvedValueOnce({ ok: false, status: 413, errors: ["dsl 超限"] });
    expect((await call(handlers, "PUT", "dashboards/:id", { dsl: "x" })).status).toBe(413);
  });

  it("DELETE 成功 → 204；不存在 → 404", async () => {
    const handlers = makeHandlers({});
    storeMock("remove").mockResolvedValueOnce(true);
    const res = await call(handlers, "DELETE", "dashboards/:id");
    expect(res.status).toBe(204);
    storeMock("remove").mockResolvedValueOnce(false);
    expect((await call(handlers, "DELETE", "dashboards/:id")).status).toBe(404);
  });
});

describe("POST dashboards/:id/refresh（REST 面）", () => {
  it("刷新成功（无 stale）→ 200 + 摘要 + 落盘携带新 dsl 与 dataUpdatedAt", async () => {
    const handlers = makeHandlers({
      refreshArtifact: async () => ({ ok: true, payload: "root = Root([chart]) // 新数据", stale: [] }),
    });
    storeMock("update").mockResolvedValueOnce({
      ok: true,
      record: { ...RECORD, dsl: "root = Root([chart]) // 新数据" },
    });
    const res = await call(handlers, "POST", "dashboards/:id/refresh");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stale).toEqual([]);
    const updateArgs = storeMock("update").mock.calls[0][1] as { dsl: string; dataUpdatedAt?: number };
    expect(updateArgs.dsl).toContain("新数据");
    expect(typeof updateArgs.dataUpdatedAt).toBe("number");
  });

  it("部分 stale → 200 + stale 列表，不更新 dataUpdatedAt", async () => {
    const handlers = makeHandlers({
      refreshArtifact: async () => ({ ok: true, payload: "new dsl", stale: ["chart"] }),
    });
    storeMock("update").mockResolvedValueOnce({ ok: true, record: { ...RECORD, dsl: "new dsl" } });
    const res = await call(handlers, "POST", "dashboards/:id/refresh");
    expect(res.status).toBe(200);
    expect((await res.json()).stale).toEqual(["chart"]);
    expect((storeMock("update").mock.calls[0][1] as { dataUpdatedAt?: number }).dataUpdatedAt).toBeUndefined();
  });

  it("404 / readonly 400 / source-unavailable 502 / dsl-invalid 500 语义映射", async () => {
    expect(
      (await call(makeHandlers({ refreshArtifact: async () => ({ ok: false, reason: "not-found", error: "产物不存在: x" }) }), "POST", "dashboards/:id/refresh")).status
    ).toBe(404);
    expect(
      (await call(makeHandlers({ refreshArtifact: async () => ({ ok: false, reason: "readonly", error: "静态快照" }) }), "POST", "dashboards/:id/refresh")).status
    ).toBe(400);
    expect(
      (await call(makeHandlers({ refreshArtifact: async () => ({ ok: false, reason: "source-unavailable", error: "数据源不可用: pg1；建议基于原提问重新分析" }) }), "POST", "dashboards/:id/refresh")).status
    ).toBe(502);
    expect(
      (await call(makeHandlers({ refreshArtifact: async () => ({ ok: false, reason: "dsl-invalid", error: "DSL 解析失败" }) }), "POST", "dashboards/:id/refresh")).status
    ).toBe(500);
    // replay-failed 与 source-unavailable 同一映射（502）——历史测试只覆盖后者，
    // 删掉 `|| reason === "replay-failed"` 也不会红
    expect(
      (await call(makeHandlers({ refreshArtifact: async () => ({ ok: false, reason: "replay-failed", error: "全部查询重放失败；建议重新分析" }) }), "POST", "dashboards/:id/refresh")).status
    ).toBe(502);
  });

  it("看板不存在 → 404 且不触发刷新（先查存储再委托）", async () => {
    const refreshArtifact = vi.fn(async () => ({ ok: true as const, payload: "x" }));
    const handlers = makeHandlers({ refreshArtifact });
    storeMock("get").mockResolvedValueOnce(null);
    const res = await call(handlers, "POST", "dashboards/:id/refresh");
    expect(res.status).toBe(404);
    expect(refreshArtifact).not.toHaveBeenCalled();
  });
});

describe("POST dashboards/:id/save-as-template（REST 面）", () => {
  it("收藏转模板：update kind+meta，200 返回摘要", async () => {
    const handlers = makeHandlers({});
    storeMock("get").mockResolvedValue({ ...RECORD, kind: undefined, templateMeta: undefined });
    storeMock("update").mockResolvedValueOnce({
      ok: true,
      record: { ...RECORD, kind: "template", title: "Bug 收敛漏斗" },
    });
    const res = await call(handlers, "POST", "dashboards/:id/save-as-template", {});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dashboard.kind).toBe("template");
    expect(storeMock("update")).toHaveBeenCalledWith("dash_ab12cd34", {
      kind: "template",
      templateMeta: { abstractPrompt: RECORD.prompt },
    });
  });

  it("看板不存在 → 404；参数非法 → 400", async () => {
    const handlers = makeHandlers({});
    storeMock("get").mockResolvedValueOnce(null);
    expect((await call(handlers, "POST", "dashboards/:id/save-as-template", {})).status).toBe(404);
    storeMock("get").mockResolvedValue(RECORD);
    storeMock("update").mockResolvedValueOnce({ ok: false, status: 400, errors: ["非法"] });
    expect((await call(handlers, "POST", "dashboards/:id/save-as-template", {})).status).toBe(400);
  });
});

describe("POST dashboards/preview-query（REST 面，真实物化链路 + 内存信封 mock）", () => {
  const PG_SOURCE: DynamicSourceConfig = {
    id: "pg1",
    name: "主库",
    kind: "db",
    dbType: "postgres",
    connectionString: "postgres://localhost/t",
    enabled: true,
  };

  const mcpRows = (rows: Record<string, unknown>[]) => ({
    content: [{ type: "text", text: JSON.stringify({ rowCount: rows.length, rows }) }],
  });

  function makeRealDatasources() {
    const callTool = vi.fn();
    const manager = {
      get: (id: string) => (id === "pg1" ? PG_SOURCE : undefined),
      connect: vi.fn(async () => ({ callTool })),
    } as unknown as DatasourceManager;
    callTool.mockImplementation(async (_name: string, args: Record<string, unknown>) => {
      if (args.table_name) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { column: "province", type: "text" },
                { column: "capacity", type: "numeric" },
              ]),
            },
          ],
        };
      }
      return mcpRows([{ province: "江苏", capacity: 42 }]);
    });
    return { manager, callTool };
  }

  const validSpec = {
    dims: [{ field: "province" }],
    meas: [{ field: "capacity", agg: "sum" }],
    chartType: "bar",
    sourceId: "pg1",
    filters: [{ field: "province", op: "eq", value: "江苏" }],
  };

  it("合法声明 → 200 rows（筛选值随 spec 物化）", async () => {
    const { manager, callTool } = makeRealDatasources();
    const handlers = makeHandlers({ datasources: manager });
    const res = await call(handlers, "POST", "dashboards/preview-query", {
      sourceId: "pg1",
      table: "power_stats",
      spec: validSpec,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).rows).toEqual([{ province: "江苏", capacity: 42 }]);
    const exec = callTool.mock.calls.find(([n]) => n === "execute_sql");
    expect(String(exec?.[1].sql)).toContain("WHERE province = ?");
  });

  it("spec 非法 / 表名不合法 / 缺 sourceId → 400", async () => {
    const { manager } = makeRealDatasources();
    const handlers = makeHandlers({ datasources: manager });
    expect((await call(handlers, "POST", "dashboards/preview-query", { sourceId: "pg1", table: "t", spec: { dims: [] } })).status).toBe(400);
    expect((await call(handlers, "POST", "dashboards/preview-query", { sourceId: "pg1", table: "t; DROP", spec: validSpec })).status).toBe(400);
    expect((await call(handlers, "POST", "dashboards/preview-query", { table: "t", spec: validSpec })).status).toBe(400);
  });

  it("源不存在 → 404", async () => {
    const { manager } = makeRealDatasources();
    const handlers = makeHandlers({ datasources: manager });
    expect((await call(handlers, "POST", "dashboards/preview-query", { sourceId: "nope", table: "t", spec: validSpec })).status).toBe(404);
  });

  it("声明字段在结果集缺失 → 400 且回传 missing 清单", async () => {
    const { manager, callTool } = makeRealDatasources();
    const handlers = makeHandlers({ datasources: manager });
    // describe_table 只回 "other" 列 → 声明的 province/capacity 均属幻觉字段
    callTool.mockImplementation(async (name: string) => {
      if (name === "describe_table") {
        return {
          content: [
            { type: "text", text: JSON.stringify([{ column: "other", type: "text" }]) },
          ],
        };
      }
      return mcpRows([{ other: 1 }]);
    });
    const res = await call(handlers, "POST", "dashboards/preview-query", {
      sourceId: "pg1",
      table: "power_stats",
      spec: validSpec,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.missing).toContain("province");
  });

  it("物化执行失败 → 502（源侧错误不冒泡成 500）", async () => {
    const { manager, callTool } = makeRealDatasources();
    const handlers = makeHandlers({ datasources: manager });
    // describe_table 正常返回列，SELECT 阶段抛错 → 走 default(502) 分支
    callTool.mockImplementation(async (name: string) => {
      if (name === "describe_table") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { column: "province", type: "text" },
                { column: "capacity", type: "numeric" },
              ]),
            },
          ],
        };
      }
      throw new Error('relation "power_stats" does not exist');
    });
    const res = await call(handlers, "POST", "dashboards/preview-query", {
      sourceId: "pg1",
      table: "power_stats",
      spec: validSpec,
    });
    expect(res.status).toBe(502);
  });
});

describe("POST dashboards/from-template（REST 面）", () => {
  it("模板重绑定 → 201 返回模板副本摘要", async () => {
    const TEMPLATE_RECORD = {
      id: "dash_tmpl0001",
      title: "容量模板",
      kind: "template",
      templateMeta: { abstractPrompt: "各省容量分布报表" },
      dsl: 'root = Root([chart])\nchart = SpecChart("各省容量", {"dims":[{"field":"province"}],"meas":[{"field":"capacity","agg":"sum"}],"chartType":"bar","sourceId":"pg1"}, "power_stats", [{"province":"广东","capacity":1}])',
      queries: [
        { id: "q_00af5f39", sourceId: "pg1", kind: "sql" as const, payload: "SELECT province, capacity FROM power_stats" },
      ],
      bindings: { chart: "q_00af5f39" },
      createdAt: 1,
      updatedAt: 2,
    };
    const manager = {
      get: vi.fn(() => ({ id: "duck1", name: "DuckDB", kind: "file", enabled: true })),
      connect: vi.fn(),
    } as unknown as DatasourceManager;
    const handlers = makeHandlers({ datasources: manager });
    storeMock("get").mockResolvedValue(TEMPLATE_RECORD);
    storeMock("upsert").mockResolvedValue({
      ok: true,
      record: { ...TEMPLATE_RECORD, id: "dash_copy0001", sourceId: "duck1" },
      status: 201,
    });

    const res = await call(handlers, "POST", "dashboards/from-template", {
      templateId: "dash_tmpl0001",
      targetSourceId: "duck1",
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.dashboard.title).toContain("容量模板");

    // 断言**真实换源语义**（历史教训：只断言 mock 自带的标题，把 retargetTemplate
    // 整体删掉依然全绿）：落盘草稿必须
    //   ① queries.sourceId 换到目标源；② DSL 内 SpecChart.sourceId 换源；
    //   ③ 标题注记「（模板副本）」；④ kind 归位 favorite 且模板元信息清空。
    const upsertArgs = storeMock("upsert").mock.calls[0][0] as {
      title?: string;
      kind?: string;
      templateMeta?: unknown;
      queries?: Array<{ sourceId?: string }>;
      dsl?: string;
    };
    expect(upsertArgs.title).toContain("（模板副本）");
    expect(upsertArgs.kind).toBe("favorite");
    expect(upsertArgs.templateMeta).toBeUndefined();
    expect(upsertArgs.queries?.[0]?.sourceId).toBe("duck1");
    expect(upsertArgs.dsl).not.toContain("pg1");
    expect(upsertArgs.dsl).toContain("duck1");
  });

  it("模板不存在 → 404；目标源不可用 → 404", async () => {
    const manager = {
      get: vi.fn(() => ({ id: "duck1", name: "DuckDB", kind: "file", enabled: true })),
      connect: vi.fn(),
    } as unknown as DatasourceManager;
    const handlers = makeHandlers({ datasources: manager });
    storeMock("get").mockResolvedValueOnce(null);
    expect(
      (await call(handlers, "POST", "dashboards/from-template", {
        templateId: "dash_missing",
        targetSourceId: "duck1",
      })).status
    ).toBe(404);

    storeMock("get").mockResolvedValueOnce({
      id: "dash_tmpl0001",
      title: "容量模板",
      kind: "template",
      templateMeta: { abstractPrompt: "各省容量分布报表" },
      dsl: "root = Root([chart])",
      queries: [],
      bindings: {},
      createdAt: 1,
      updatedAt: 2,
    });
    const disabledManager = {
      get: vi.fn(() => ({ id: "duck1", name: "DuckDB", kind: "file", enabled: false })),
      connect: vi.fn(),
    } as unknown as DatasourceManager;
    expect(
      (await call(makeHandlers({ datasources: disabledManager }), "POST", "dashboards/from-template", {
        templateId: "dash_tmpl0001",
        targetSourceId: "duck1",
      })).status
    ).toBe(404);
  });

  it("缺 templateId → 400", async () => {
    const handlers = makeHandlers({});
    const res = await call(handlers, "POST", "dashboards/from-template", {});
    expect(res.status).toBe(400);
  });
});
