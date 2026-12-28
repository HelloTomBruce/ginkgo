import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSchemaCardLifecycle } from "./cardLifecycle";
import {
  buildSchemaCard,
  primeProfileDepth,
  clearProfileDepthChannels,
  takeEffectiveProfileDepth,
  type SchemaCard,
  type SchemaProfileDepth,
  type TableProfileCoverage,
} from "./card";
import { readSchemaCard, writeSchemaCard } from "./store";

/**
 * TASK-128 refresh job × cardLifecycle 接线测试（注入 buildCard + 门控，零数据库）：
 * 单飞串行、取代 pending、源变更作废（invalidate / onSourceChanged / drop）、
 * 用户取消（在飞停 + 后续不跑 + coverage 保留 + 部分卡不落盘）、
 * partial/error 分界落账、重启清空（新实例无 job）。
 */

let dirs: string[] = [];
function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-job-lc-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
  clearProfileDepthChannels();
});

function coverage(entries: TableProfileCoverage[]): TableProfileCoverage[] {
  return entries;
}

function makeCard(
  sourceId: string,
  cardCoverage: TableProfileCoverage[],
  generatedAt?: number
): SchemaCard {
  const profiled = cardCoverage.filter(
    (c) => c.status === "profiled" || c.status === "sampled"
  );
  return buildSchemaCard({
    sourceId,
    profiles: profiled.map((c) => ({
      name: c.table,
      columns: [{ column: "x", type: "INTEGER" }],
    })),
    generatedAt,
    profileMode: "bounded-sample",
    profileCoverage: cardCoverage,
  });
}

async function waitFor(
  cond: () => Promise<boolean> | boolean,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function makeLifecycle(
  cardsDir: string,
  buildCard: Parameters<typeof createSchemaCardLifecycle>[0]["buildCard"]
) {
  return createSchemaCardLifecycle({ cardsDir, buildCard });
}

const SOURCE = { id: "s1", name: "本地", kind: "file" as const, enabled: true };

describe("refresh job × lifecycle：状态推进与单飞", () => {
  it("refresh 同步创建 pending job → running（进度落账）→ done（coverage 落账）", async () => {
    const dir = makeDir();
    const lifecycle = makeLifecycle(dir, async (source, ctx) => {
      ctx?.onProgress?.({ doneTables: 1, totalTables: 2 });
      ctx?.onProgress?.({ doneTables: 2, totalTables: 2 });
      return makeCard(source.id, coverage([
        { table: "a", status: "sampled" },
        { table: "b", status: "sampled" },
      ]));
    });
    const task = lifecycle.refresh(SOURCE);
    // 同步窗口内 job 已创建（202 可即时回读）
    expect(lifecycle.getJob("s1")?.status).toBe("pending");
    await task;
    const job = lifecycle.getJob("s1");
    expect(job?.status).toBe("done");
    expect(job?.jobId).toMatch(/^rj/);
    expect(job?.profileDepth).toBe("bounded-sample"); // 本地源默认档（D4）
    expect(job?.progress).toEqual({ doneTables: 2, totalTables: 2 });
    expect(job?.coverage).toHaveLength(2);
    expect(job?.finishedAt).toBeDefined();
    expect(await lifecycle.get("s1")).not.toBeNull(); // 卡已落盘
  });

  it("单飞串行：running 期间的后续 refresh 排队 pending，不打断在飞", async () => {
    const dir = makeDir();
    const gates = [createGate(), createGate()];
    let call = 0;
    const started: string[] = [];
    const lifecycle = makeLifecycle(dir, async (source) => {
      const index = call++;
      started.push(`${source.id}#${index}`);
      await gates[index].promise;
      return makeCard(source.id, coverage([{ table: `t${index}`, status: "sampled" }]));
    });
    const taskA = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    const taskB = lifecycle.refresh(SOURCE);
    expect(lifecycle.getJob("s1")?.status).toBe("running"); // A 在飞不被 B 打断
    gates[0].open();
    await taskA;
    expect(lifecycle.getJob("s1")?.status).toBe("pending"); // B 排队中
    gates[1].open();
    await taskB;
    expect(lifecycle.getJob("s1")?.status).toBe("done");
    expect(started).toEqual(["s1#0", "s1#1"]); // 串行：A 完成后 B 才开跑
  });

  it("同源连点取代 pending：被取代 job 跳过构建（不无限排队）", async () => {
    const dir = makeDir();
    const gates = [createGate(), createGate()];
    let call = 0;
    const lifecycle = makeLifecycle(dir, async (source) => {
      const index = call++;
      await gates[index].promise;
      return makeCard(source.id, coverage([{ table: `t${index}`, status: "sampled" }]));
    });
    const taskA = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    const taskB = lifecycle.refresh(SOURCE); // pending
    const taskC = lifecycle.refresh(SOURCE); // 取代 B
    // get 优先回显 running 的 A（单飞在飞中）
    expect(lifecycle.getJob("s1")?.status).toBe("running");
    gates[0].open();
    await taskA;
    await taskB; // B 被取代：静默完成，不构建
    // A 退役后 get 回显 pending 的 C
    expect(lifecycle.getJob("s1")?.status).toBe("pending");
    await gates[1].open(); // 只剩 C 一个构建门
    await taskC;
    const job = lifecycle.getJob("s1");
    expect(job?.status).toBe("done");
    expect(job?.coverage?.[0]?.table).toBe("t1"); // call#1 = C（call#0 = A）
  });
});

function createGate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe("refresh job × lifecycle：取消与作废", () => {
  it("用户取消：AbortSignal 打断在飞 + coverage 保留 + 部分卡不落盘（dirty 保持 → stale）", async () => {
    const dir = makeDir();
    // 预置旧卡（取消后磁盘必须保持旧卡）
    await writeSchemaCard(
      dir,
      makeCard("s1", coverage([{ table: "old", status: "sampled" }]), 111)
    );
    let observedSignal: AbortSignal | undefined;
    const lifecycle = makeLifecycle(dir, async (source, ctx) => {
      observedSignal = ctx?.signal;
      ctx?.onProgress?.({ doneTables: 1, totalTables: 3 });
      // 模拟采集器行为：在飞 statement 被取消 → 已完成表保留、其余标 cancelled
      await new Promise<void>((resolve) => {
        ctx?.signal?.addEventListener("abort", () => resolve(), { once: true });
        if (ctx?.signal?.aborted) resolve();
      });
      const aborted = ctx?.signal?.aborted === true;
      return makeCard(
        source.id,
        coverage(
          aborted
            ? [
                { table: "t1", status: "sampled" },
                { table: "t2", status: "cancelled", reason: "任务已取消" },
                { table: "t3", status: "cancelled", reason: "任务已取消" },
              ]
            : [{ table: "t1", status: "sampled" }, { table: "t2", status: "sampled" }, { table: "t3", status: "sampled" }]
        )
      );
    });
    const task = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    expect(lifecycle.getJob("s1")?.progress).toEqual({ doneTables: 1, totalTables: 3 });
    expect(lifecycle.cancelJob("s1")).toBe(true);
    await task;
    const job = lifecycle.getJob("s1");
    expect(job?.status).toBe("cancelled");
    expect(job?.cancelReason).toBe("cancelled");
    expect(job?.coverage?.map((c) => c.status)).toEqual(["sampled", "cancelled", "cancelled"]);
    // 部分卡不落盘：磁盘仍是旧卡（generatedAt=111）
    const disk = await readSchemaCard(dir, "s1");
    expect(disk?.generatedAt).toBe(111);
    // dirty 保持 → 读卡呈现 stale（UI 据此知道刷新未完成）
    const got = await lifecycle.get("s1");
    expect(got?.stale).toBe(true);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("取消覆盖执行中与后续队列：running 打断 + pending 跳过构建", async () => {
    const dir = makeDir();
    const gate = createGate();
    let builds = 0;
    const lifecycle = makeLifecycle(dir, async (source) => {
      builds += 1;
      await gate.promise;
      return makeCard(source.id, coverage([{ table: "t", status: "sampled" }]));
    });
    const taskA = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    const taskB = lifecycle.refresh(SOURCE); // pending B
    expect(lifecycle.cancelJob("s1")).toBe(true); // 取消 A（在飞）+ B（队列）
    gate.open();
    await taskA;
    await taskB;
    expect(builds).toBe(1); // B 未构建
    const job = lifecycle.getJob("s1");
    expect(job?.status).toBe("cancelled"); // A 被 settle 收口为 cancelled
    expect(job?.cancelReason).toBe("cancelled");
  });

  it("invalidate 作废执行中 job（协作停：signal 不断，shouldStop 置真）+ 自动重建接管", async () => {
    const dir = makeDir();
    let observed: {
      abortedAtEntry?: boolean;
      stoppedAfterGate?: boolean;
      abortedAfterGate?: boolean;
    } = {};
    const gate = createGate();
    let builds = 0;
    const lifecycle = makeLifecycle(dir, async (source, ctx) => {
      const index = builds++;
      if (index === 0) {
        const abortedAtEntry = ctx?.signal?.aborted === true;
        await gate.promise;
        const stoppedAfterGate = ctx?.shouldStop?.() === true;
        const abortedAfterGate = ctx?.signal?.aborted === true;
        observed = { abortedAtEntry, stoppedAfterGate, abortedAfterGate };
        return makeCard(
          source.id,
          coverage(stoppedAfterGate
            ? [
                { table: "t1", status: "sampled" },
                { table: "t2", status: "cancelled", reason: "源已变更，刷新作废" },
              ]
            : [{ table: "t1", status: "sampled" }])
        );
      }
      return makeCard(source.id, coverage([{ table: "fresh", status: "sampled" }]));
    });
    const task = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    lifecycle.invalidate(SOURCE); // 源变更：作废 job + 自动重建入队
    const jobDuring = lifecycle.getJob("s1");
    expect(jobDuring?.status).toBe("cancelled");
    expect(jobDuring?.cancelReason).toBe("source-changed");
    gate.open();
    await task.catch(() => {});
    // coverage 明细随 job 快照保留（已完成 t1 + 未完成 t2 标 cancelled）
    expect(lifecycle.getJob("s1")?.coverage?.map((c) => c.status)).toEqual([
      "sampled",
      "cancelled",
    ]);
    await waitFor(async () => (await lifecycle.get("s1"))?.stale === false);
    // 协作停语义：signal 全程未断（在飞 statement 不打断），表边界 shouldStop 生效
    expect(observed.abortedAtEntry).toBe(false);
    expect(observed.abortedAfterGate).toBe(false);
    expect(observed.stoppedAfterGate).toBe(true);
    const disk = await readSchemaCard(dir, "s1");
    expect(disk?.profileCoverage?.[0]?.table).toBe("fresh"); // 自动重建产出新卡
    expect(builds).toBe(2);
  });

  it("onSourceChanged（upsert 事件）：作废执行中 job 且不触发额外重建", async () => {
    const dir = makeDir();
    const gate = createGate();
    let builds = 0;
    const lifecycle = makeLifecycle(dir, async (source, ctx) => {
      builds += 1;
      await gate.promise;
      const stopped = ctx?.shouldStop?.() === true;
      return makeCard(
        source.id,
        coverage(stopped
          ? [{ table: "t1", status: "sampled" }, { table: "t2", status: "cancelled", reason: "源已变更，刷新作废" }]
          : [{ table: "t1", status: "sampled" }])
      );
    });
    const task = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    lifecycle.onSourceChanged("s1");
    const job = lifecycle.getJob("s1");
    expect(job?.status).toBe("cancelled");
    expect(job?.cancelReason).toBe("source-changed");
    gate.open();
    await task;
    expect(builds).toBe(1); // 无自动重建接管（upsert 不标脏，卡片失效策略归既有调用方）
    // 部分卡不落盘：磁盘无卡；coverage 明细随 job 快照保留
    expect(await readSchemaCard(dir, "s1")).toBeNull();
    expect(lifecycle.getJob("s1")?.coverage?.some((c) => c.status === "cancelled")).toBe(true);
  });

  it("drop：AbortSignal 打断 + job 内存态清空（不落盘、不结算）", async () => {
    const dir = makeDir();
    let observedSignal: AbortSignal | undefined;
    const lifecycle = makeLifecycle(dir, async (source, ctx) => {
      observedSignal = ctx?.signal;
      await new Promise<void>((resolve) => {
        ctx?.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return makeCard(source.id, coverage([{ table: "t", status: "sampled" }]));
    });
    const task = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.status === "running");
    lifecycle.drop("s1");
    await task;
    expect(observedSignal?.aborted).toBe(true);
    expect(lifecycle.getJob("s1")).toBeNull(); // 内存态清空
    expect(await readSchemaCard(dir, "s1")).toBeNull(); // 落盘卡删除
  });
});

describe("refresh job × lifecycle：partial/error 与档位绑定", () => {
  it("单表失败 → partial（不 error）；构建异常 → error + refresh 上抛", async () => {
    const dir = makeDir();
    const lifecycle = makeLifecycle(dir, async (source) =>
      makeCard(source.id, coverage([
        { table: "a", status: "sampled" },
        { table: "b", status: "failed", reason: "binder error" },
      ]))
    );
    await lifecycle.refresh(SOURCE);
    expect(lifecycle.getJob("s1")?.status).toBe("partial");

    const dir2 = makeDir();
    const lifecycle2 = makeLifecycle(dir2, async () => {
      throw new Error("连接失败");
    });
    await expect(lifecycle2.refresh(SOURCE)).rejects.toThrow("连接失败");
    const job = lifecycle2.getJob("s1");
    expect(job?.status).toBe("error");
    expect(job?.error).toBe("连接失败");
    expect(await readSchemaCard(dir2, "s1")).toBeNull();
  });

  it("显式档与 job 绑定：连点不同档位互不泄漏（取代后旧显式档不污染新 job）", async () => {
    const dir = makeDir();
    const gates = [createGate(), createGate()];
    const depths: (SchemaProfileDepth | undefined)[] = [];
    let builds = 0;
    const lifecycle = makeLifecycle(dir, async (source) => {
      const index = builds++;
      // 生效档由 lifecycle 在任务启动前注入（经 card 模块通道一次性消费）
      depths.push(takeEffectiveProfileDepth(source.id));
      await gates[index].promise;
      return makeCard(source.id, coverage([{ table: "t", status: "sampled" }]));
    });
    primeProfileDepth("s1", "deep");
    const taskA = lifecycle.refresh(SOURCE);
    await waitFor(() => lifecycle.getJob("s1")?.profileDepth === "deep");
    primeProfileDepth("s1", "metadata");
    const taskB = lifecycle.refresh(SOURCE); // A running → B pending（档位 metadata）
    gates[0].open();
    await taskA;
    // A 退役后 get 回显 pending 的 B：显式档与 B 绑定（A 的 deep 不泄漏）
    expect(lifecycle.getJob("s1")?.status).toBe("pending");
    expect(lifecycle.getJob("s1")?.profileDepth).toBe("metadata");
    gates[1].open();
    await taskB;
    expect(depths).toEqual(["deep", "metadata"]); // 档位各归各 job
    expect(lifecycle.getJob("s1")?.profileDepth).toBe("metadata");
  });

  it("重启清空：新 lifecycle 实例（新进程等价）无 job 内存态", async () => {
    const dir = makeDir();
    const lifecycle1 = makeLifecycle(dir, async (source) =>
      makeCard(source.id, coverage([{ table: "t", status: "sampled" }]))
    );
    await lifecycle1.refresh(SOURCE);
    expect(lifecycle1.getJob("s1")?.status).toBe("done");
    const lifecycle2 = makeLifecycle(dir, async (source) =>
      makeCard(source.id, coverage([{ table: "t", status: "sampled" }]))
    );
    expect(lifecycle2.getJob("s1")).toBeNull(); // 不跨重启恢复
  });
});
