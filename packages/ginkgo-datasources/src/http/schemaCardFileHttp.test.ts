// @vitest-environment node
// 移植自宿主 schema-card / file 路由测试（Phase 3 路由坍缩为工厂挂载后随编排
// 实现迁入包内）。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { DatasourceManager } from "../manager";
import { createDatasourceHttpHandlers } from "./datasourcesHttp";

function makeManager(): DatasourceManager {
  return {
    get: vi.fn(() => undefined),
    getSchemaCard: vi.fn(),
    refreshSchemaCard: vi.fn(),
    // TASK-128：refresh 202 响应体回读 job 快照（真实注册表行为由
    // schema/refreshJob*.test 与 conformance 覆盖；此处默认无 job）
    getSchemaCardJob: vi.fn(() => null),
    cancelSchemaCardJob: vi.fn(() => false),
    ingestFiles: vi.fn(),
    filesManifest: vi.fn(),
  } as unknown as DatasourceManager;
}

const BASE = "http://localhost:3006/api/datasources";

const SOURCE = {
  id: "pg1",
  name: "PG",
  kind: "db" as const,
  dbType: "postgres" as const,
  connectionString: "postgres://u:p@h:5432/db",
  enabled: true,
};

const FILE_SOURCE = {
  id: "sales",
  name: "销售表",
  kind: "file" as const,
  enabled: true,
};

const DB_SOURCE = {
  id: "pg1",
  name: "PG",
  kind: "db" as const,
  dbType: "postgres" as const,
  connectionString: "postgres://u:p@h:5432/db",
  enabled: true,
};

const CARD = {
  sourceId: "pg1",
  generatedAt: 1761811200000,
  kind: "db-like" as const,
  truncated: false,
  tables: [{ name: "orders", rowCount: 10, columns: [] }],
};

const CSV = new TextEncoder().encode("city,amount\n北京,100\n");

let manager: DatasourceManager;
let http: ReturnType<typeof createDatasourceHttpHandlers>;

beforeEach(() => {
  manager = makeManager();
  http = createDatasourceHttpHandlers({ datasources: manager });
});

afterEach(() => {
  vi.clearAllMocks();
});

const getMock = <K extends keyof DatasourceManager>(key: K) =>
  vi.mocked(manager[key] as unknown as ReturnType<typeof vi.fn>);

function uploadRequest(
  id: string,
  files: { name: string; data: Uint8Array<ArrayBuffer> }[]
) {
  const form = new FormData();
  for (const f of files) {
    form.append("files", new File([f.data], f.name));
  }
  return new Request(`${BASE}/${id}/file`, { method: "POST", body: form });
}

describe("GET /api/datasources/:id/schema-card（工厂挂载）", () => {
  it("有卡 → 200 + 卡全文 + generatedAt + stale", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("getSchemaCard").mockResolvedValueOnce({ card: CARD, stale: false });
    const res = await http.handleDatasources("GET", "/pg1/schema-card", new Request("http://localhost"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.card.tables[0].name).toBe("orders");
    expect(body.generatedAt).toBe(1761811200000);
    expect(body.stale).toBe(false);
  });

  it("源不存在 → 404", async () => {
    const res = await http.handleDatasources("GET", "/ghost/schema-card", new Request("http://localhost"));
    expect(res.status).toBe(404);
  });

  it("未建卡 → 404 + pending 标记", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("getSchemaCard").mockResolvedValueOnce(null);
    const res = await http.handleDatasources("GET", "/pg1/schema-card", new Request("http://localhost"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.pending).toBe(true);
  });
});

describe("POST /api/datasources/:id/schema-card/refresh（工厂挂载）", () => {
  it("手动刷新 → 202 且触发后台重建", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("refreshSchemaCard").mockReturnValueOnce(Promise.resolve());
    const res = await http.handleDatasources("POST", "/pg1/schema-card/refresh", new Request("http://localhost", { method: "POST" }));
    expect(res.status).toBe(202);
    expect(manager.refreshSchemaCard).toHaveBeenCalledWith("pg1");
  });

  it("源不存在 → 404；重建失败不回传错误（后台语义）", async () => {
    const res404 = await http.handleDatasources("POST", "/ghost/schema-card/refresh", new Request("http://localhost", { method: "POST" }));
    expect(res404.status).toBe(404);

    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("refreshSchemaCard").mockReturnValueOnce(Promise.reject(new Error("build failed")));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await http.handleDatasources("POST", "/pg1/schema-card/refresh", new Request("http://localhost", { method: "POST" }));
    expect(res.status).toBe(202);
    // 让 rejection 传播一拍，确认被 catch 且不抛出
    await new Promise((r) => setTimeout(r, 0));
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("POST /api/datasources/:id/file（工厂挂载）", () => {
  it("成功上传：解析 multipart 并调用 ingestFiles，201 返回 manifest", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const manifest = {
      files: [{ name: "s.csv", size: 20, uploadedAt: "t" }],
      tables: [{ table: "s", fromFile: "s.csv", rowCount: 1, columns: [] }],
      ingestedAt: "t",
    };
    getMock("ingestFiles").mockResolvedValueOnce(manifest);

    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "s.csv", data: CSV }])
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.manifest.tables[0].table).toBe("s");
    expect(manager.ingestFiles).toHaveBeenCalledWith("sales", [
      { name: "s.csv", data: expect.any(Buffer) },
    ]);
  });

  it("数据源不存在 → 404", async () => {
    const res = await http.handleDatasources(
      "POST",
      "/ghost/file",
      uploadRequest("ghost", [{ name: "s.csv", data: CSV }])
    );
    expect(res.status).toBe(404);
  });

  it("非 file 源 → 400", async () => {
    getMock("get").mockReturnValueOnce({ ...DB_SOURCE });
    const res = await http.handleDatasources(
      "POST",
      "/pg1/file",
      uploadRequest("pg1", [{ name: "s.csv", data: CSV }])
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("不是文件类型");
  });

  it("不支持的扩展名 → 400", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "s.txt", data: CSV }])
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("不支持的文件类型");
  });

  it("超过 50MB → 413", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const big = new File([new Uint8Array(51 * 1024 * 1024)], "big.csv");
    const form = new FormData();
    form.append("files", big);
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      new Request(`${BASE}/sales/file`, { method: "POST", body: form })
    );
    expect(res.status).toBe(413);
  });

  it("伪装 xlsx（无 ZIP 头）→ 400", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "fake.xlsx", data: CSV }])
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("ZIP");
  });

  it("二进制伪装 csv（含 NUL）→ 400", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [
        { name: "fake.csv", data: new Uint8Array([0x41, 0x00, 0x42]) },
      ])
    );
    expect(res.status).toBe(400);
  });

  it("parquet 内容嗅探：缺 PAR1 魔数 → 400（不进入灌库）", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const bogus = new TextEncoder().encode("not a parquet file at all");
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "d.parquet", data: bogus }])
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("PAR1");
    expect(manager.ingestFiles).not.toHaveBeenCalled();
  });

  it("json 内容嗅探：二进制字节 / 首个非空白字符不是 [ 或 { → 400", async () => {
    getMock("get").mockReturnValue({ ...FILE_SOURCE });
    const binary = new Uint8Array([0x7b, 0x00, 0x7d]); // {\0}
    const binaryRes = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "a.json", data: binary }])
    );
    expect(binaryRes.status).toBe(400);

    const scalar = new TextEncoder().encode('"just a string"');
    const scalarRes = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "b.json", data: scalar }])
    );
    expect(scalarRes.status).toBe(400);
    expect(manager.ingestFiles).not.toHaveBeenCalled();
  });

  it("合法 json 数组与 ndjson 文本 → 放行到灌库（201）", async () => {
    getMock("get").mockReturnValue({ ...FILE_SOURCE });
    getMock("ingestFiles").mockResolvedValue({
      files: [], tables: [], ingestedAt: "t",
    });
    const jsonArray = new TextEncoder().encode('[{"a":1}]');
    expect(
      (
        await http.handleDatasources(
          "POST",
          "/sales/file",
          uploadRequest("sales", [{ name: "c.json", data: jsonArray }])
        )
      ).status
    ).toBe(201);

    const ndjson = new TextEncoder().encode('{"a":1}\n{"a":2}\n');
    expect(
      (
        await http.handleDatasources(
          "POST",
          "/sales/file",
          uploadRequest("sales", [{ name: "d.ndjson", data: ndjson }])
        )
      ).status
    ).toBe(201);
    expect(manager.ingestFiles).toHaveBeenCalledTimes(2);
  });

  it("缺少 files 字段 → 400", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      new Request(`${BASE}/sales/file`, {
        method: "POST",
        body: new FormData(),
      })
    );
    expect(res.status).toBe(400);
  });

  it("灌库失败（坏文件）→ 400 + 错误信息", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    getMock("ingestFiles").mockRejectedValueOnce(new Error("Excel 解析失败: bad.xlsx"));
    const zipHead = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const res = await http.handleDatasources(
      "POST",
      "/sales/file",
      uploadRequest("sales", [{ name: "bad.xlsx", data: zipHead }])
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Excel 解析失败");
  });
});

describe("GET /api/datasources/:id/file（工厂挂载）", () => {
  it("返回 manifest（未上传为 null）", async () => {
    getMock("get").mockReturnValueOnce({ ...FILE_SOURCE });
    getMock("filesManifest").mockResolvedValueOnce(null);
    const res = await http.handleDatasources("GET", "/sales/file", new Request(`${BASE}/sales/file`));
    expect(res.status).toBe(200);
    expect((await res.json()).manifest).toBeNull();
  });

  it("源不存在 → 404", async () => {
    const res = await http.handleDatasources("GET", "/ghost/file", new Request(`${BASE}/ghost/file`));
    expect(res.status).toBe(404);
  });
});

describe("路由形态守卫（工厂挂载）", () => {
  it("不支持的 method/路径 → 404；不支持的 method → 404", async () => {
    const notFound = await http.handleDatasources("GET", "/pg1/unknown", new Request("http://localhost"));
    expect(notFound.status).toBe(404);

    const wrongMethod = await http.handleDatasources("PUT", "/", new Request(BASE, { method: "PUT", body: "{}" }));
    expect(wrongMethod.status).toBe(404);
  });

  it("distinct 缺参 → 400；源不可用 → 404（verdict 语义映射）", async () => {
    const missing = await http.handleDatasources(
      "GET",
      "/pg-a/distinct",
      new Request(`${BASE}/pg-a/distinct`)
    );
    expect(missing.status).toBe(400);

    const unavailable = await http.handleDatasources(
      "GET",
      "/ghost/distinct",
      new Request(`${BASE}/ghost/distinct?field=city&table=orders`)
    );
    expect(unavailable.status).toBe(404);
  });
});
