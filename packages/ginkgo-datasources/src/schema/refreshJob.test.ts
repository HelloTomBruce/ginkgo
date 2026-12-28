import { describe, it, expect } from "vitest";
import { buildSchemaCard, collectSchemaCard, SchemaProfileCancelled } from "./card";
import {
  classifyCardOutcome,
  createRefreshJobRegistry,
  type RefreshJobState,
} from "./refreshJob";

/**
 * TASK-128 refresh job 状态协议单元测试（零 IO，纯注册表语义）：
 * 分类器（done/partial/error 分界）+ 注册表（单飞/取代/作废/取消/结算/退役）。
 */

const DEPTH = "bounded-sample" as const;

function coverageOf(
  entries: { table: string; status: string; reason?: string }[]
): Parameters<typeof buildSchemaCard>[0]["profileCoverage"] {
  return entries as Parameters<typeof buildSchemaCard>[0]["profileCoverage"];
}

describe("classifyCardOutcome：partial vs error vs done 分界", () => {
  it("无 coverage（legacy/tools-only/空库）→ done", () => {
    const card = buildSchemaCard({ sourceId: "s", profiles: [] });
    expect(classifyCardOutcome(card)).toEqual({ status: "done" });
  });

  it("metadata 档全 skipped（分档设计）→ done，不误判 partial", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [],
      profileMode: "metadata",
      profileCoverage: coverageOf([
        { table: "a", status: "skipped", reason: "metadata 档（仅目录与列型，零聚合）" },
        { table: "b", status: "skipped", reason: "metadata 档（仅目录与列型，零聚合）" },
      ]),
    });
    expect(classifyCardOutcome(card)).toEqual({ status: "done" });
  });

  it("全部成功 → done", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [{ name: "a", columns: [{ column: "x", type: "int" }] }],
      profileCoverage: coverageOf([{ table: "a", status: "sampled" }]),
    });
    expect(classifyCardOutcome(card)).toEqual({ status: "done" });
  });

  it("单表 failed（其余成功）→ partial，不 error", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [{ name: "a", columns: [{ column: "x", type: "int" }] }],
      profileCoverage: coverageOf([
        { table: "a", status: "sampled" },
        { table: "b", status: "failed", reason: "binder error" },
      ]),
    });
    expect(classifyCardOutcome(card)).toEqual({ status: "partial" });
  });

  it("预算降级 skipped（wall-clock/哨兵超预算）→ partial", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [],
      profileCoverage: coverageOf([
        { table: "a", status: "skipped", reason: "wall-clock 预算用尽" },
        { table: "b", status: "skipped", reason: "行数超预算（哨兵实测 > 1000），已降级跳过精确聚合" },
      ]),
    });
    expect(classifyCardOutcome(card)).toEqual({ status: "partial" });
  });

  it("全部表 failed（有表且零成功）→ error", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [],
      profileCoverage: coverageOf([
        { table: "a", status: "failed", reason: "e1" },
        { table: "b", status: "failed", reason: "e2" },
      ]),
    });
    const outcome = classifyCardOutcome(card);
    expect(outcome.status).toBe("error");
    expect(outcome.error).toContain("2/2");
  });

  it("全部预算降级（零失败）→ partial 而非 error", () => {
    const card = buildSchemaCard({
      sourceId: "s",
      profiles: [],
      profileCoverage: coverageOf([
        { table: "a", status: "skipped", reason: "查询数预算用尽" },
      ]),
    });
    expect(classifyCardOutcome(card)).toEqual({ status: "partial" });
  });
});

describe("RefreshJobRegistry：单飞 / 取代 / 作废 / 取消 / 结算", () => {
  function setup() {
    return createRefreshJobRegistry();
  }

  it("begin → pending 快照（jobId/startedAt/progress 归零）", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    expect(job.status).toBe("pending");
    expect(job.sourceId).toBe("s1");
    expect(job.profileDepth).toBe(DEPTH);
    expect(job.progress).toEqual({ doneTables: 0, totalTables: 0 });
    expect(job.jobId).toMatch(/^rj/);
  });

  it("同源连点：取代 pending（旧 job cancelled + superseded，新 jobId 取代）", () => {
    const jobs = setup();
    const first = jobs.begin("s1", DEPTH);
    const second = jobs.begin("s1", "deep");
    expect(second.jobId).not.toBe(first.jobId);
    expect(second.status).toBe("pending");
    expect(second.profileDepth).toBe("deep");
    // get 优先回显当前 pending（新 job）；被取代信息经 isCurrentPending 体现：
    // 旧 jobId 不再是当前 pending → 链上任务据此跳过构建（不无限排队）
    expect(jobs.get("s1")?.jobId).toBe(second.jobId);
    expect(jobs.isCurrentPending("s1", first.jobId)).toBe(false);
    expect(jobs.isCurrentPending("s1", second.jobId)).toBe(true);
  });

  it("markRunning：pending → running 并持有 AbortSignal；不匹配 jobId 忽略", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", "other");
    expect(jobs.signal("s1")).toBeUndefined();
    jobs.markRunning("s1", job.jobId);
    const signal = jobs.signal("s1");
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    expect(jobs.get("s1")?.status).toBe("running");
  });

  it("cancelActive(cancelled, abort)：running 被 AbortSignal 打断 + 终态", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    expect(jobs.cancelActive("s1", "cancelled", { abort: true })).toBe(true);
    expect(jobs.signal("s1")?.aborted).toBe(true);
    const now = jobs.get("s1");
    expect(now?.status).toBe("cancelled");
    expect(now?.cancelReason).toBe("cancelled");
    expect(now?.finishedAt).toBeDefined();
  });

  it("cancelActive(source-changed, 协作停)：不打断 signal，shouldStop 置真", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    jobs.cancelActive("s1", "source-changed", { abort: false });
    expect(jobs.signal("s1")?.aborted).toBe(false); // 在飞 statement 不打断
    expect(jobs.shouldStop("s1")).toBe(true); // 表边界停后续
    expect(jobs.get("s1")?.cancelReason).toBe("source-changed");
  });

  it("cancelActive 对无活动 job 返回 false；pending 直接取消落入 last", () => {
    const jobs = setup();
    expect(jobs.cancelActive("ghost", "cancelled")).toBe(false);
    const job = jobs.begin("s1", DEPTH);
    expect(jobs.cancelActive("s1", "source-changed")).toBe(true);
    expect(jobs.get("s1")?.jobId).toBe(job.jobId);
    expect(jobs.get("s1")?.status).toBe("cancelled");
    expect(jobs.isCurrentPending("s1", job.jobId)).toBe(false);
  });

  it("settleFromCard：running + 全成功 → done + coverage/progress 落账", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    jobs.setProgress("s1", { doneTables: 1, totalTables: 2 });
    const card = buildSchemaCard({
      sourceId: "s1",
      profiles: [{ name: "a", columns: [{ column: "x", type: "int" }] }],
      profileCoverage: coverageOf([{ table: "a", status: "sampled" }]),
    });
    const settled = jobs.settleFromCard("s1", card);
    expect(settled?.status).toBe("done");
    // doneTables 以卡 coverage 收口（1）；totalTables 保留最后一次上报值（2）
    expect(settled?.progress).toEqual({ doneTables: 1, totalTables: 2 });
    expect(settled?.coverage).toHaveLength(1);
    expect(settled?.finishedAt).toBeDefined();
  });

  it("settleFromCard：单表失败 → partial；全部失败 → error（含 error 信息）", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    const partialCard = buildSchemaCard({
      sourceId: "s1",
      profiles: [],
      profileCoverage: coverageOf([
        { table: "a", status: "sampled" },
        { table: "b", status: "failed", reason: "e" },
      ]),
    });
    expect(jobs.settleFromCard("s1", partialCard)?.status).toBe("partial");

    const jobs2 = setup();
    const job2 = jobs2.begin("s2", DEPTH);
    jobs2.markRunning("s2", job2.jobId);
    const errorCard = buildSchemaCard({
      sourceId: "s2",
      profiles: [],
      profileCoverage: coverageOf([{ table: "a", status: "failed", reason: "e" }]),
    });
    const settled = jobs2.settleFromCard("s2", errorCard);
    expect(settled?.status).toBe("error");
    expect(settled?.error).toContain("1/1");
  });

  it("settleFromCard：已取消（在飞作废）→ 保持 cancelled，只补 coverage 明细", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    jobs.cancelActive("s1", "cancelled", { abort: true });
    const card = buildSchemaCard({
      sourceId: "s1",
      profiles: [],
      profileCoverage: coverageOf([
        { table: "a", status: "sampled" },
        { table: "b", status: "cancelled", reason: "任务已取消" },
      ]),
    });
    const settled = jobs.settleFromCard("s1", card);
    expect(settled?.status).toBe("cancelled");
    expect(settled?.coverage).toHaveLength(2); // 已完成表保留 + 未完成标 cancelled
  });

  it("finishError：running → error；已取消终态不覆盖（取消优先于迟到失败）", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    jobs.finishError("s1", "boom");
    expect(jobs.get("s1")?.status).toBe("error");
    expect(jobs.get("s1")?.error).toBe("boom");

    const jobs2 = setup();
    const job2 = jobs2.begin("s2", DEPTH);
    jobs2.markRunning("s2", job2.jobId);
    jobs2.cancelActive("s2", "cancelled");
    jobs2.finishError("s2", "late failure");
    expect(jobs2.get("s2")?.status).toBe("cancelled"); // 不被覆盖
  });

  it("retire：终态 running 条目退役到 last；get 不再残留 active 形态", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    jobs.finishError("s1", "x");
    jobs.retire("s1");
    expect(jobs.get("s1")?.status).toBe("error"); // 仍可读最近终态
    expect(jobs.shouldStop("s1")).toBe(false);
    expect(jobs.signal("s1")).toBeUndefined();
  });

  it("drop：清全部内存态（新进程等价——重启清空）", () => {
    const jobs = setup();
    const job = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", job.jobId);
    const sig = jobs.signal("s1");
    jobs.drop("s1");
    expect(jobs.get("s1")).toBeNull();
    expect(sig?.aborted).toBe(true); // drop 即打断
    expect(jobs.signal("s1")).toBeUndefined();
    expect(jobs.isCurrentPending("s1", job.jobId)).toBe(false);
  });

  it("cancelActive 覆盖执行中与后续队列：running 打断 + pending 一并取消", () => {
    const jobs = setup();
    const a = jobs.begin("s1", DEPTH);
    jobs.markRunning("s1", a.jobId);
    const b = jobs.begin("s1", DEPTH); // pending B（A running 期间排队）
    expect(jobs.cancelActive("s1", "cancelled", { abort: true })).toBe(true);
    expect(jobs.signal("s1")?.aborted).toBe(true); // 在飞 statement 打断
    expect(jobs.isCurrentPending("s1", b.jobId)).toBe(false); // 后续队列不跑
  });

  it("get 返回副本：外部可变态不泄漏进注册表", () => {
    const jobs = setup();
    jobs.begin("s1", DEPTH);
    const snap: RefreshJobState | null = jobs.get("s1");
    if (snap) snap.status = "done";
    expect(jobs.get("s1")?.status).toBe("pending");
  });
});

describe("collectSchemaCard × 取消语义（探针层 SchemaProfileCancelled 转译）", () => {
  it("在飞 statement 停 + 后续表不跑（零查询）+ 已完成表 coverage 保留", async () => {
    const ac = new AbortController();
    const queriedTables = new Set<string>();
    const probe = {
      listTables: async () => [{ table: "a" }, { table: "b" }, { table: "c" }],
      describeTable: async (t: string) => {
        queriedTables.add(t);
        return [{ column: "x", type: "INTEGER" }];
      },
      query: async (sql: string) => {
        if (sql.includes('"b"') && sql.includes("COUNT")) {
          // b 的首个聚合查询 = 在飞 statement：取消并转译为取消错误
          ac.abort();
          throw new SchemaProfileCancelled("画像查询已被取消");
        }
        return [{ n: 3 }];
      },
    };
    const progress: { doneTables: number; totalTables: number }[] = [];
    const card = await collectSchemaCard({
      sourceId: "c",
      probe,
      quoteIdent: (n) => `"${n}"`,
      signal: ac.signal,
      onProgress: (p) => progress.push({ ...p }),
    });
    const cov = card.profileCoverage ?? [];
    expect(cov[0]).toMatchObject({ table: "a", status: "profiled" }); // 已完成保留
    expect(cov[1]).toMatchObject({ table: "b", status: "cancelled" }); // 在飞打断
    expect(cov[2]).toMatchObject({ table: "c", status: "cancelled" }); // 后续不跑
    expect(queriedTables.has("c")).toBe(false); // c 零查询（含 describeTable）
    expect(progress[0]).toEqual({ doneTables: 0, totalTables: 3 });
    expect(progress.at(-1)).toEqual({ doneTables: 3, totalTables: 3 });
    // 取消卡的 outcome 分类仍由 job 侧裁决（此处 collector 只产出 coverage）
    expect(cov.filter((c) => c.status === "cancelled")).toHaveLength(2);
  });

  it("signal 预先中止：全部表标 cancelled、零聚合查询", async () => {
    const ac = new AbortController();
    ac.abort();
    let queries = 0;
    const probe = {
      listTables: async () => [{ table: "a" }, { table: "b" }],
      describeTable: async () => [{ column: "x", type: "INTEGER" }],
      query: async () => {
        queries += 1;
        return [{ n: 1 }];
      },
    };
    const card = await collectSchemaCard({
      sourceId: "c2",
      probe,
      quoteIdent: (n) => `"${n}"`,
      signal: ac.signal,
    });
    expect(card.profileCoverage?.map((c) => c.status)).toEqual(["cancelled", "cancelled"]);
    expect(card.profileCoverage?.every((c) => c.reason === "任务已取消")).toBe(true);
    expect(queries).toBe(0);
  });
});
