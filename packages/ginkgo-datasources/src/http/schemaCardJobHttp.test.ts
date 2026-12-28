// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { DatasourceManager } from "../manager";
import type { RefreshJobState } from "../schema/refreshJob";
import { createDatasourceHttpHandlers } from "./datasourcesHttp";

/**
 * TASK-128 job 两端点（GET job / POST cancel）+ refresh 202 载荷：工厂面语义。
 * manager mock 承载 job 协议两端（真实状态机行为由 schema/refreshJob*.test
 * 与 conformance 覆盖；此处验证 HTTP 语义映射 200/202/404/409）。
 */

function makeManager(): DatasourceManager {
  return {
    get: vi.fn(() => undefined),
    refreshSchemaCard: vi.fn(),
    getSchemaCardJob: vi.fn(() => null),
    cancelSchemaCardJob: vi.fn(() => false),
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

function jobFixture(overrides: Partial<RefreshJobState> = {}): RefreshJobState {
  return {
    jobId: "rjtest01",
    sourceId: "pg1",
    status: "running",
    profileDepth: "bounded-sample",
    progress: { doneTables: 2, totalTables: 5 },
    startedAt: 1761811200000,
    ...overrides,
  };
}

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

describe("POST /:id/schema-card/refresh：202 载荷带 jobId+jobStatus+job", () => {
  it("202 响应体携带 job 协议三件套（jobId / jobStatus / job 快照）", async () => {
    const job = jobFixture({ status: "pending" });
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("refreshSchemaCard").mockReturnValueOnce(Promise.resolve());
    getMock("getSchemaCardJob").mockReturnValueOnce(job);
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/refresh",
      new Request(`${BASE}/pg1/schema-card/refresh`, { method: "POST" })
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      accepted: boolean;
      jobId: string;
      jobStatus: string;
      job: RefreshJobState;
    };
    expect(body.accepted).toBe(true);
    expect(body.jobId).toBe("rjtest01");
    expect(body.jobStatus).toBe("pending");
    expect(body.job.progress).toEqual({ doneTables: 2, totalTables: 5 });
    expect(manager.refreshSchemaCard).toHaveBeenCalledWith("pg1");
  });

  it("无 job（mock 缺位）→ 202 仍成立，jobId/jobStatus/job 为 null", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("refreshSchemaCard").mockReturnValueOnce(Promise.resolve());
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/refresh",
      new Request(`${BASE}/pg1/schema-card/refresh`, { method: "POST" })
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobId: unknown; jobStatus: unknown; job: unknown };
    expect(body.jobId).toBeNull();
    expect(body.jobStatus).toBeNull();
    expect(body.job).toBeNull();
  });
});

describe("GET /:id/schema-card/job", () => {
  it("有 job → 200 + job 快照", async () => {
    const job = jobFixture();
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("getSchemaCardJob").mockReturnValueOnce(job);
    const res = await http.handleDatasources(
      "GET",
      "/pg1/schema-card/job",
      new Request(`${BASE}/pg1/schema-card/job`)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { job: RefreshJobState };
    expect(body.job.jobId).toBe("rjtest01");
    expect(body.job.status).toBe("running");
  });

  it("无记录（重启清空语义）→ 404 + noJob", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("getSchemaCardJob").mockReturnValueOnce(null);
    const res = await http.handleDatasources(
      "GET",
      "/pg1/schema-card/job",
      new Request(`${BASE}/pg1/schema-card/job`)
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { noJob?: boolean }).noJob).toBe(true);
  });

  it("源不存在 → 404", async () => {
    const res = await http.handleDatasources(
      "GET",
      "/ghost/schema-card/job",
      new Request(`${BASE}/ghost/schema-card/job`)
    );
    expect(res.status).toBe(404);
  });
});

describe("POST /:id/schema-card/job/cancel", () => {
  it("进行中 job → 200 cancelled + 终态快照（缺省取消全部活动 job）", async () => {
    getMock("get").mockReturnValue(SOURCE);
    getMock("getSchemaCardJob")
      .mockReturnValueOnce(jobFixture({ status: "running" }))
      .mockReturnValueOnce(
        jobFixture({
          status: "cancelled",
          cancelReason: "cancelled",
          finishedAt: 1761811299999,
        })
      );
    getMock("cancelSchemaCardJob").mockReturnValueOnce(true);
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/job/cancel",
      new Request(`${BASE}/pg1/schema-card/job/cancel`, { method: "POST" })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cancelled: boolean;
      job: RefreshJobState;
    };
    expect(body.cancelled).toBe(true);
    expect(body.job.status).toBe("cancelled");
    expect(manager.cancelSchemaCardJob).toHaveBeenCalledWith("pg1", undefined);
  });

  it("body.jobId 定点取消：透传 jobId", async () => {
    getMock("get").mockReturnValue(SOURCE);
    getMock("getSchemaCardJob")
      .mockReturnValueOnce(jobFixture({ status: "pending" }))
      .mockReturnValueOnce(jobFixture({ status: "cancelled", cancelReason: "cancelled" }));
    getMock("cancelSchemaCardJob").mockReturnValueOnce(true);
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/job/cancel",
      new Request(`${BASE}/pg1/schema-card/job/cancel`, {
        method: "POST",
        body: JSON.stringify({ jobId: "rjtest01" }),
        headers: { "content-type": "application/json" },
      })
    );
    expect(res.status).toBe(200);
    expect(manager.cancelSchemaCardJob).toHaveBeenCalledWith("pg1", "rjtest01");
  });

  it("无进行中 job（终态残留）→ 404 + noActiveJob", async () => {
    getMock("get").mockReturnValueOnce(SOURCE);
    getMock("getSchemaCardJob").mockReturnValueOnce(
      jobFixture({ status: "done" })
    );
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/job/cancel",
      new Request(`${BASE}/pg1/schema-card/job/cancel`, { method: "POST" })
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { noActiveJob?: boolean }).noActiveJob).toBe(true);
    expect(manager.cancelSchemaCardJob).not.toHaveBeenCalled();
  });

  it("jobId 不匹配任何活动作业 → 409", async () => {
    getMock("get").mockReturnValue(SOURCE);
    getMock("getSchemaCardJob").mockReturnValue(jobFixture({ status: "running" }));
    getMock("cancelSchemaCardJob").mockReturnValueOnce(false); // 定点未命中
    const res = await http.handleDatasources(
      "POST",
      "/pg1/schema-card/job/cancel",
      new Request(`${BASE}/pg1/schema-card/job/cancel`, {
        method: "POST",
        body: JSON.stringify({ jobId: "rjstale99" }),
        headers: { "content-type": "application/json" },
      })
    );
    expect(res.status).toBe(409);
  });

  it("源不存在 → 404", async () => {
    const res = await http.handleDatasources(
      "POST",
      "/ghost/schema-card/job/cancel",
      new Request(`${BASE}/ghost/schema-card/job/cancel`, { method: "POST" })
    );
    expect(res.status).toBe(404);
  });
});
