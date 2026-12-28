import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearProfileDepthChannels } from "./card";
import { createDatasourceManager } from "../manager";
import { createDatasourceHttpHandlers } from "../http/datasourcesHttp";
import type { FileSourceConfig } from "../config";

/**
 * TASK-128 refresh job 状态协议 · 真实引擎 conformance（沿 TASK-127
 * profileDepth.conformance 模式：真实 DuckDB 文件源 + 生产探针/执行器路径）：
 * - 202 → GET job → done 全链路（jobId/status/progress/coverage 逐环校验）；
 * - 显式 deep 档经 job.profileDepth 穿线；
 * - upsert/delete 同步作废、ingestFiles 链序作废（串行链确定性时序）；
 * - 重启清空（新 manager 实例 job 内存态为空）；
 * - HTTP cancel：定点 jobId 取消 / 无活动 job 404 / 未匹配 409。
 */

const SOURCE: FileSourceConfig = { id: "csv1", name: "销售数据", kind: "file", enabled: true };

const SALES = Buffer.from("city,amount\n北京,100\n上海,250\n北京,80\n广州,90\n", "utf-8");
const REGION = Buffer.from("region,code\n华北,1\n华东,2\n华南,3\n", "utf-8");
const PRODUCTS = Buffer.from("sku,name\nA-1,苹果\nB-2,香蕉\n", "utf-8");

describe("refresh job: manager + HTTP 全链路（真实 DuckDB 文件源）", () => {
  let rootDir: string;
  let configPath: string;
  let filesDir: string;
  let schemaCardsDir: string;
  let manager: ReturnType<typeof createDatasourceManager>;

  async function waitFor(
    cond: () => Promise<boolean> | boolean,
    timeoutMs = 8000
  ): Promise<void> {
    const start = Date.now();
    while (!(await cond())) {
      if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  beforeEach(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-job-conf-"));
    configPath = path.join(rootDir, "datasources.json");
    filesDir = path.join(rootDir, "files");
    schemaCardsDir = path.join(rootDir, "schema-cards");
    fs.writeFileSync(configPath, JSON.stringify({ sources: [SOURCE] }), "utf-8");
    manager = createDatasourceManager({ configPath, filesDir, schemaCardsDir });
    await manager.ingestFiles("csv1", [
      { name: "sales.csv", data: SALES },
      { name: "region.csv", data: REGION },
      { name: "products.csv", data: PRODUCTS },
    ]);
  });

  afterEach(async () => {
    await manager.close("csv1").catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    clearProfileDepthChannels("csv1");
  });

  it("202 → GET job → done 全链路：jobId/status/progress/coverage 逐环校验", async () => {
    const http = createDatasourceHttpHandlers({ datasources: manager });
    const res = await http.handleDatasources(
      "POST",
      "/csv1/schema-card/refresh",
      new Request("http://localhost", { method: "POST" })
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      accepted: boolean;
      jobId: string;
      jobStatus: string;
      profileDepth: string;
      job: { jobId: string; status: string; progress: { doneTables: number; totalTables: number } };
    };
    expect(body.accepted).toBe(true);
    expect(body.jobId).toMatch(/^rj/);
    expect(body.jobStatus).toBe("pending"); // 同步创建，202 即时回读
    expect(body.profileDepth).toBe("bounded-sample"); // 本地文件源默认档（D4）
    expect(body.job.jobId).toBe(body.jobId);

    // GET job → 轮询到终态 done
    const done = await (async () => {
      let last: { status: string; jobId: string } | null = null;
      await waitFor(async () => {
        const r = await http.handleDatasources(
          "GET",
          "/csv1/schema-card/job",
          new Request("http://localhost")
        );
        expect(r.status).toBe(200);
        const b = (await r.json()) as { job: { status: string; jobId: string } };
        last = b.job;
        return b.job.status === "done" || b.job.status === "partial" || b.job.status === "error";
      });
      return last!;
    })();
    expect(done.status).toBe("done");
    expect(done.jobId).toBe(body.jobId);

    const final = await http.handleDatasources(
      "GET",
      "/csv1/schema-card/job",
      new Request("http://localhost")
    );
    const finalBody = (await final.json()) as {
      job: {
        status: string;
        profileDepth: string;
        progress: { doneTables: number; totalTables: number };
        coverage: { table: string; status: string }[];
        finishedAt?: number;
      };
    };
    expect(finalBody.job.status).toBe("done");
    expect(finalBody.job.profileDepth).toBe("bounded-sample");
    expect(finalBody.job.progress).toEqual({ doneTables: 3, totalTables: 3 });
    expect(finalBody.job.coverage?.map((c) => c.status)).toEqual([
      "sampled",
      "sampled",
      "sampled",
    ]);
    expect(finalBody.job.finishedAt).toBeGreaterThan(0);

    // 卡片侧与 job 侧一致：bounded-sample 档最终落盘。
    // 复合等待（lead 修 flake）：job done 后可能仍有 ingest 触发的排队自动
    // 重建（先 invalidate 删卡再以默认档重建）——最终一致窗口内读卡可为 null，
    // 轮询至卡面 profileMode 就绪（语义不变）。
    await waitFor(async () => {
      const card = await manager.getSchemaCard("csv1");
      return card?.card.profileMode === "bounded-sample";
    });
    const card = await manager.getSchemaCard("csv1");
    expect(card?.card.profileMode).toBe("bounded-sample");
  });

  it("显式 deep 档经 202 body 与 job.profileDepth 双面穿线 → 落卡 exact 口径", async () => {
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
    const body = (await res.json()) as { profileDepth: string; job: { profileDepth: string } };
    expect(body.profileDepth).toBe("deep");
    expect(body.job.profileDepth).toBe("deep");
    await waitFor(async () => {
      const r = await http.handleDatasources(
        "GET",
        "/csv1/schema-card/job",
        new Request("http://localhost")
      );
      const b = (await r.json()) as { job: { status: string } };
      if (b.job.status !== "done") return false;
      // 复合等待（lead 修 flake）：job done 与卡片落盘存在竞态窗口
      // （invalidate/串行链收尾期读卡会得 null）——卡面 profileMode 一并就绪
      // 才算就绪，语义不变。
      const card = await manager.getSchemaCard("csv1");
      return card?.card.profileMode === "deep";
    });
    const card = await manager.getSchemaCard("csv1");
    expect(card?.card.profileMode).toBe("deep");
    expect(card?.card.tables[0].rowCountMethod).toBe("exact");
  });

  it("重启清空：新 manager 实例（新进程等价）job 为空 + GET job 404 noJob", async () => {
    const httpOld = createDatasourceHttpHandlers({ datasources: manager });
    await httpOld.handleDatasources(
      "POST",
      "/csv1/schema-card/refresh",
      new Request("http://localhost", { method: "POST" })
    );
    await waitFor(async () => {
      const r = await httpOld.handleDatasources(
        "GET",
        "/csv1/schema-card/job",
        new Request("http://localhost")
      );
      const b = (await r.json()) as { job: { status: string } };
      return b.job.status === "done";
    });
    expect(manager.getSchemaCardJob("csv1")?.status).toBe("done");

    // 新进程等价：同目录新实例，job 内存态为空
    const manager2 = createDatasourceManager({ configPath, filesDir, schemaCardsDir });
    const http2 = createDatasourceHttpHandlers({ datasources: manager2 });
    expect(manager2.getSchemaCardJob("csv1")).toBeNull();
    const r = await http2.handleDatasources(
      "GET",
      "/csv1/schema-card/job",
      new Request("http://localhost")
    );
    expect(r.status).toBe(404);
    expect(((await r.json()) as { noJob?: boolean }).noJob).toBe(true);
    await manager2.close("csv1").catch(() => {});
  });

  it("upsert 同步作废：refresh 后立刻 upsert → job cancelled(source-changed)，构建跳过", async () => {
    const task = manager.refreshSchemaCard("csv1"); // job 同步创建（pending）
    expect(manager.getSchemaCardJob("csv1")?.status).toBe("pending");
    manager.upsert(SOURCE); // 源配置变更：同步作废（微任务前命中 pending）
    await task;
    const job = manager.getSchemaCardJob("csv1");
    expect(job?.status).toBe("cancelled");
    expect(job?.cancelReason).toBe("source-changed");
    expect(job?.finishedAt).toBeDefined();
  });

  it("delete 作废并清空：refresh 后立刻 delete → AbortSignal 打断 + job 内存态清空", async () => {
    const task = manager.refreshSchemaCard("csv1");
    expect(manager.getSchemaCardJob("csv1")?.status).toBe("pending");
    manager.delete("csv1"); // drop：取消 + 清内存态 + 删落盘卡（同步，微任务前命中 pending）
    await task;
    expect(manager.getSchemaCardJob("csv1")).toBeNull();
    expect(manager.get("csv1")).toBeUndefined();
  });

  it("ingestFiles 链序作废：ingest 先占链 → 排队 refresh job 在失效事件中被作废", async () => {
    // 同步发出三个操作：ingest 占链首位（覆盖语义重灌同三表），两个 refresh 排队
    // （job2 取代 job1 的 pending）。串行链确定性：ingest 的 invalidate 事件
    // 先于排队构建执行 → 执行中的 job 被协作停作废，自动重建接管产出新卡。
    const ingestTask = manager.ingestFiles("csv1", [
      { name: "sales.csv", data: SALES },
      { name: "region.csv", data: REGION },
      { name: "products.csv", data: PRODUCTS },
    ]);
    const t1 = manager.refreshSchemaCard("csv1");
    const t2 = manager.refreshSchemaCard("csv1");
    await Promise.all([ingestTask, t1, t2]);
    const job = manager.getSchemaCardJob("csv1");
    expect(job?.status).toBe("cancelled");
    expect(job?.cancelReason).toBe("source-changed");
    // 自动重建接管产出新卡（allTables 目录保全）
    await waitFor(async () => (await manager.getSchemaCard("csv1")) !== null);
    const card = await manager.getSchemaCard("csv1");
    expect([...(card?.card.allTables ?? [])].sort()).toEqual([
      "products",
      "region",
      "sales",
    ]);
  });
});
