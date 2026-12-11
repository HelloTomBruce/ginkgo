// @vitest-environment node
// 移植自宿主 src/app/api/datasources/** 路由测试（Phase 3：路由坍缩为工厂
// 挂载后，协议与校验断言随编排实现迁入包内）。multipart 解析依赖 undici
// 原生 FormData/Request，须 node 环境。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { DatasourceManager } from "../manager";
import { validateSourceConfig } from "../config";
import { createDatasourceHttpHandlers } from "./datasourcesHttp";

/** 管理器接缝 mock：工厂层只验证协议与校验逻辑，灌库/健康走 mock */
function makeManager(overrides: Partial<DatasourceManager> = {}): DatasourceManager {
  return {
    validate: vi.fn(validateSourceConfig),
    list: vi.fn(() => [
      { id: "pg-a", name: "PostgreSQL 分析库", kind: "db", dbType: "postgres", tools: [], enabled: true },
      { id: "files-1", name: "离线销售数据", kind: "file", tools: [], enabled: true },
    ]),
    health: vi.fn(async () => ({ ok: true, latencyMs: 5 })),
    get: vi.fn(() => undefined),
    upsert: vi.fn(),
    delete: vi.fn(),
    close: vi.fn(async () => {}),
    removeFiles: vi.fn(async () => {}),
    getSchemaCard: vi.fn(),
    refreshSchemaCard: vi.fn(),
    ingestFiles: vi.fn(),
    filesManifest: vi.fn(),
    ...overrides,
  } as unknown as DatasourceManager;
}

const BASE = "http://localhost:3006/api/datasources";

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

describe("GET /api/datasources（工厂挂载）", () => {
  it("返回所有数据源与健康状态", async () => {
    getMock("get").mockImplementation((id: string) => ({
      id,
      name: id,
      kind: "db" as const,
      dbType: "postgres" as const,
      connectionString: "postgres://user@localhost/db",
      enabled: true,
    }));

    const res = await http.handleDatasources("GET", "/", new Request(BASE));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sources).toHaveLength(2);
    expect(body.health["pg-a"].ok).toBe(true);
    expect(body.health["files-1"].ok).toBe(true);
  });

  it("features.crossSource 缺省关闭（无映射）", async () => {
    const res = await http.handleDatasources("GET", "/", new Request(BASE));
    expect((await res.json()).features).toEqual({ crossSource: false });
  });

  it("动态源响应不泄露连接串密码", async () => {
    getMock("list").mockReturnValueOnce([
      {
        id: "mysql-a",
        name: "订单库",
        kind: "db",
        tools: [],
        enabled: true,
        dbType: "mysql",
        maskedConnectionString: "mysql://u:***@h:3306/db",
      },
    ]);

    const res = await http.handleDatasources("GET", "/", new Request(BASE));
    const raw = JSON.stringify(await res.json());

    expect(raw).not.toContain("p@h");
    expect(raw).toContain("mysql://u:***@h:3306/db");
  });
});

describe("POST /api/datasources（工厂挂载）", () => {
  it("合法 db 源创建成功，连接串脱敏返回", async () => {
    const res = await http.handleDatasources(
      "POST",
      "/",
      new Request(BASE, {
        method: "POST",
        body: JSON.stringify({
          id: "mysql-a",
          name: "订单库",
          kind: "db",
          dbType: "mysql",
          connectionString: "mysql://u:secretPass@h:3306/db",
        }),
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.source).toMatchObject({
      id: "mysql-a",
      dbType: "mysql",
      maskedConnectionString: "mysql://u:***@h:3306/db",
    });
    expect(JSON.stringify(body)).not.toContain("secretPass");
    expect(manager.upsert).toHaveBeenCalledTimes(1);
  });

  it("重复 id 返回 409", async () => {
    getMock("get").mockReturnValueOnce({
      id: "orders",
      name: "已有",
      kind: "db",
      dbType: "postgres",
      connectionString: "postgres://root@localhost/db",
      enabled: true,
    });

    const res = await http.handleDatasources(
      "POST",
      "/",
      new Request(BASE, {
        method: "POST",
        body: JSON.stringify({
          id: "orders",
          name: "订单库",
          kind: "db",
          dbType: "postgres",
          connectionString: "postgres://root@localhost/db",
        }),
      })
    );

    expect(res.status).toBe(409);
    expect(manager.upsert).not.toHaveBeenCalled();
  });

  it("非法配置返回 400 与错误列表", async () => {
    const res = await http.handleDatasources(
      "POST",
      "/",
      new Request(BASE, {
        method: "POST",
        body: JSON.stringify({ id: "BAD_ID", name: "", kind: "db" }),
      })
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(Array.isArray(body.errors)).toBe(true);
  });
});

describe("PATCH /api/datasources/:id（工厂挂载）", () => {
  const EXISTING_DB = {
    id: "mysql-1",
    name: "订单库",
    kind: "db" as const,
    dbType: "mysql" as const,
    connectionString: "mysql://user:pass@localhost:3306/db",
    enabled: true,
  };

  it("动态源更新 name 并回写", async () => {
    getMock("get").mockReturnValueOnce({ ...EXISTING_DB });

    const res = await http.handleDatasources(
      "PATCH",
      "/mysql-1",
      new Request(`${BASE}/mysql-1`, {
        method: "PATCH",
        body: JSON.stringify({ name: "订单库 v2" }),
      })
    );

    expect(res.status).toBe(200);
    expect(manager.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mysql-1", name: "订单库 v2" })
    );
  });

  it("更新连接串并脱敏返回", async () => {
    getMock("get").mockReturnValueOnce({ ...EXISTING_DB });

    const res = await http.handleDatasources(
      "PATCH",
      "/mysql-1",
      new Request(`${BASE}/mysql-1`, {
        method: "PATCH",
        body: JSON.stringify({
          connectionString: "mysql://user:newPass@localhost:3306/db",
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source.maskedConnectionString).toContain("mysql://user:***@localhost:3306/db");
  });

  it("不存在的数据源返回 404", async () => {
    const res = await http.handleDatasources(
      "PATCH",
      "/ghost",
      new Request(`${BASE}/ghost`, { method: "PATCH", body: JSON.stringify({}) })
    );

    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/datasources/:id（工厂挂载）", () => {
  it("成功删除存在的数据源并释放连接", async () => {
    getMock("get").mockReturnValueOnce({
      id: "mysql-1",
      name: "订单库",
      kind: "db",
      dbType: "mysql",
      connectionString: "mysql://user:pass@localhost:3306/db",
      enabled: true,
    });

    const res = await http.handleDatasources(
      "DELETE",
      "/mysql-1",
      new Request(`${BASE}/mysql-1`, { method: "DELETE" })
    );

    expect(res.status).toBe(204);
    expect(manager.delete).toHaveBeenCalledWith("mysql-1");
    expect(manager.close).toHaveBeenCalledWith("mysql-1");
  });

  it("file 源删除顺带清理灌库文件", async () => {
    getMock("get").mockReturnValueOnce({
      id: "files-1",
      name: "离线销售数据",
      kind: "file",
      enabled: true,
    });

    const res = await http.handleDatasources(
      "DELETE",
      "/files-1",
      new Request(`${BASE}/files-1`, { method: "DELETE" })
    );

    expect(res.status).toBe(204);
    expect(manager.removeFiles).toHaveBeenCalledWith("files-1");
  });

  it("不存在的数据源返回 404", async () => {
    const res = await http.handleDatasources(
      "DELETE",
      "/ghost",
      new Request(`${BASE}/ghost`, { method: "DELETE" })
    );

    expect(res.status).toBe(404);
  });
});
