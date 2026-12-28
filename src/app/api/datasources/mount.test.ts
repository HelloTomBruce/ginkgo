// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * 薄壳挂载哨兵（Phase 3）：路由文件本身零业务逻辑——每个 HTTP 方法都必须
 * 以**精确的 (method, subpath)** 委托给 L2 工厂。
 *
 * 为什么需要这组用例：协议与校验断言已随编排实现迁入包内测试，薄壳自身就只剩
 * "方法 → 路径串"这条线；漏一个 `export const PATCH` 或把 `schema-card/refresh`
 * 拼成 `schema-card`，包内测试全绿而真实路由 404/405。历史实现只有一个根路由的
 * 测试（且带 legacy 开关分支），其余六个薄壳零覆盖。
 *
 * 工厂面 mock 成哨兵响应：断言「委托是否发生」与「委托参数是否正确」，
 * 不重复验证包内行为（那由 @ginkgolab/datasources 的测试负责）。
 */

const handleDatasources = vi.fn(async () => new Response("from-factory"));
const handleCrossSource = vi.fn(async () => new Response("from-cross-source"));

vi.mock("@/lib/datasources", () => ({
  datasources: {
    list: vi.fn(() => []),
    get: vi.fn(() => undefined),
    health: vi.fn(async () => ({ ok: true, latencyMs: 0 })),
    validate: vi.fn(),
    upsert: vi.fn(),
  },
}));

vi.mock("@ginkgolab/datasources/http", () => ({
  createDatasourceHttpHandlers: vi.fn(() => ({ handleDatasources, handleCrossSource })),
}));

import { GET as listGet, POST as createPost } from "./route";
import { PATCH as idPatch, DELETE as idDelete } from "./[id]/route";
import { GET as distinctGet } from "./[id]/distinct/route";
import { GET as fileGet, POST as filePost } from "./[id]/file/route";
import { GET as cardGet } from "./[id]/schema-card/route";
import { POST as cardRefreshPost } from "./[id]/schema-card/refresh/route";
import { GET as cardJobGet } from "./[id]/schema-card/job/route";
import { POST as cardJobCancelPost } from "./[id]/schema-card/job/cancel/route";
import { GET as crossGet, PUT as crossPut } from "../cross-source/route";

const ID = "pg-a";
const req = (method: string, url = "http://localhost:3006/api/x") =>
  new Request(url, { method });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  handleDatasources.mockClear();
  handleCrossSource.mockClear();
});

afterEach(() => vi.clearAllMocks());

describe("/api/datasources 薄壳委托（方法 + 子路径精确匹配）", () => {
  it("GET / → 工厂 (GET, \"/\")", async () => {
    const res = await listGet(req("GET"));
    expect(await res.text()).toBe("from-factory");
    expect(handleDatasources).toHaveBeenCalledWith("GET", "/", expect.any(Request));
  });

  it("POST / → 工厂 (POST, \"/\") 且透传原始请求（body 由包内消费）", async () => {
    const request = new Request("http://localhost:3006/api/datasources", {
      method: "POST",
      body: JSON.stringify({ id: "pg-a" }),
    });
    await createPost(request);
    expect(handleDatasources).toHaveBeenCalledWith("POST", "/", request);
  });

  it("PATCH /:id → 工厂 (PATCH, \"/<id>\")，id 编码后传入（工厂负责解码）", async () => {
    const request = req("PATCH");
    await idPatch(request, ctx("a/b"));
    expect(handleDatasources).toHaveBeenCalledWith("PATCH", "/a%2Fb", request);
  });

  it("DELETE /:id → 工厂 (DELETE, \"/<id>\")", async () => {
    await idDelete(req("DELETE"), ctx());
    expect(handleDatasources).toHaveBeenCalledWith("DELETE", `/${ID}`);
  });

  it("GET /:id/distinct → 工厂 (GET, \"/<id>/distinct\") 且带 query 的原始请求", async () => {
    const request = new Request(
      "http://localhost:3006/api/datasources/pg-a/distinct?field=x&table=t"
    );
    await distinctGet(request, ctx());
    expect(handleDatasources).toHaveBeenCalledWith("GET", `/${ID}/distinct`, request);
  });

  it("GET /:id/file → 工厂 (GET, \"/<id>/file\")；POST /:id/file → (POST, 同路径)", async () => {
    await fileGet(req("GET"), ctx());
    expect(handleDatasources).toHaveBeenCalledWith("GET", `/${ID}/file`);
    const request = req("POST");
    await filePost(request, ctx());
    expect(handleDatasources).toHaveBeenCalledWith("POST", `/${ID}/file`, request);
  });

  it("GET /:id/schema-card → (GET, \"/<id>/schema-card\")", async () => {
    await cardGet(req("GET"), ctx());
    expect(handleDatasources).toHaveBeenCalledWith("GET", `/${ID}/schema-card`);
  });

  it("POST /:id/schema-card/refresh → (POST, \"/<id>/schema-card/refresh\")（三段路径不得漏 refresh；原始请求透传）", async () => {
    const request = req("POST");
    await cardRefreshPost(request, ctx());
    expect(handleDatasources).toHaveBeenCalledWith(
      "POST",
      `/${ID}/schema-card/refresh`,
      request
    );
  });

  it("GET /:id/schema-card/job → (GET, \"/<id>/schema-card/job\")（TASK-128）", async () => {
    await cardJobGet(req("GET"), ctx());
    expect(handleDatasources).toHaveBeenCalledWith(
      "GET",
      `/${ID}/schema-card/job`
    );
  });

  it("POST /:id/schema-card/job/cancel → (POST, \"/<id>/schema-card/job/cancel\") 且透传原始请求（TASK-128）", async () => {
    const request = new Request("http://localhost:3006/api/x", {
      method: "POST",
      body: JSON.stringify({ jobId: "rj1" }),
    });
    await cardJobCancelPost(request, ctx());
    expect(handleDatasources).toHaveBeenCalledWith(
      "POST",
      `/${ID}/schema-card/job/cancel`,
      request
    );
  });
});

describe("/api/cross-source 薄壳委托", () => {
  it("GET → handleCrossSource(\"GET\")；PUT → (\"PUT\", 原始请求)", async () => {
    await crossGet();
    expect(handleCrossSource).toHaveBeenCalledWith("GET");
    const request = req("PUT");
    await crossPut(request);
    expect(handleCrossSource).toHaveBeenCalledWith("PUT", request);
  });
});
