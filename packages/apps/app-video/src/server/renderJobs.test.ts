import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * 渲染作业生命周期（并发上限 1/会话 + 注册表 TTL）。
 * spawn 全程 mock：不触真 CLI/浏览器，只验证注册表语义。
 */
const spawnMock = vi.fn();
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: (...args: unknown[]) => spawnMock(...(args as unknown[])) };
});

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  kill = vi.fn(() => true);
}

let latestChild: FakeChild;
spawnMock.mockImplementation(() => {
  latestChild = new FakeChild();
  return latestChild;
});

const { startRenderJob, getRenderStatus, getRunningRenderJobId, sweepRenderJobs } = await import(
  "./renderJobs"
);

const sandboxDirPromise = fs.mkdtemp(path.join(os.tmpdir(), "app-video-renderjobs-"));
const runningJobs: { child: FakeChild | undefined }[] = [];

describe("渲染作业治理（并发上限 1/会话 + TTL）", () => {
  beforeEach(() => {
    spawnMock.mockClear();
  });

  afterAll(async () => {
    // 收尾：结束所有仍 running 的假作业（清掉 15min 超时 timer）
    for (const j of runningJobs) (j.child as unknown as FakeChild | undefined)?.emit("exit", 0);
    const dir = await sandboxDirPromise;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("并发上限：同会话第二个渲染返回现有作业（reused），不新起进程", async () => {
    const dir = await sandboxDirPromise;
    const tracked = { child: undefined as FakeChild | undefined };
    runningJobs.push(tracked);

    const first = startRenderJob("sessA", dir);
    expect(first.reused).toBe(false);
    await vi.waitFor(() => expect(first.job.child).toBeTruthy());
    tracked.child = first.job.child as unknown as FakeChild;

    const second = startRenderJob("sessA", dir);
    expect(second.reused).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    expect(spawnMock).toHaveBeenCalledTimes(1); // 未新起进程
    expect(getRunningRenderJobId("sessA")).toBe(first.job.id);
  });

  it("不同会话互不影响：各自可有一个 running 作业", async () => {
    const dir = await sandboxDirPromise;
    const other = startRenderJob("sessB-isolation", dir);
    expect(other.reused).toBe(false);
    await vi.waitFor(() => expect(other.job.child).toBeTruthy());
    expect(getRunningRenderJobId("sessA")).not.toBe(other.job.id);
    // 收尾
    (other.job.child as unknown as FakeChild).emit("exit", 0);
    expect(getRenderStatus("sessB-isolation", other.job.id).status).toBe("done");
  });

  it("TTL：超时的已结束作业被清除，running 不受影响", async () => {
    const dir = await sandboxDirPromise;
    // 造一个已结束作业
    const done = startRenderJob("sessC-ttl", dir);
    await vi.waitFor(() => expect(done.job.child).toBeTruthy());
    (done.job.child as unknown as FakeChild).emit("exit", 0);
    expect(getRenderStatus("sessC-ttl", done.job.id).status).toBe("done");

    // 造一个长期 running 作业
    const running = startRenderJob("sessC-ttl", dir);
    await vi.waitFor(() => expect(running.job.child).toBeTruthy());

    // 时间前进 31 分钟：已结束的被清，running 保留
    const future = Date.now() + 31 * 60_000;
    sweepRenderJobs(future);
    expect(getRenderStatus("sessC-ttl", done.job.id).ok).toBe(false);
    expect(getRenderStatus("sessC-ttl", running.job.id).status).toBe("running");

    // 收尾
    (running.job.child as unknown as FakeChild).emit("exit", 0);
  });

  it("作业正常退出后状态 done，输出可查询", async () => {
    const dir = await sandboxDirPromise;
    const { job } = startRenderJob("sessD-done", dir);
    await vi.waitFor(() => expect(job.child).toBeTruthy());
    (job.child as unknown as FakeChild).emit("exit", 0);
    const r = getRenderStatus("sessD-done", job.id);
    expect(r.ok).toBe(true);
    expect(r.status).toBe("done");
  });
});

describe("渲染作业失败/超时分支（T0-11 补关键路径覆盖）", () => {
  beforeEach(() => {
    spawnMock.mockClear();
  });

  it("非零退出码 → failed + 退出码文案", async () => {
    const dir = await sandboxDirPromise;
    const { job } = startRenderJob("sessE-fail", dir);
    await vi.waitFor(() => expect(job.child).toBeTruthy());
    (job.child as unknown as FakeChild).emit("exit", 1);
    const r = getRenderStatus("sessE-fail", job.id);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("render 退出码 1");
  });

  it("信号击杀（code=null）→ failed + 信号文案（不再出现「退出码 null」）", async () => {
    const dir = await sandboxDirPromise;
    const { job } = startRenderJob("sessE-signal", dir);
    await vi.waitFor(() => expect(job.child).toBeTruthy());
    (job.child as unknown as FakeChild).emit("exit", null, "SIGTERM");
    const r = getRenderStatus("sessE-signal", job.id);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("render 被信号 SIGTERM 终止");
    expect(r.error).not.toContain("退出码 null");
  });

  it("15min 超时 → SIGKILL + failed + 超时文案；后续 exit 不覆盖终态", async () => {
    vi.useFakeTimers();
    try {
      const dir = await sandboxDirPromise;
      const { job } = startRenderJob("sessE-timeout", dir);
      await vi.waitFor(() => expect(job.child).toBeTruthy());
      const child = job.child as unknown as FakeChild;
      // 时间推进到超时点：running → failed + kill
      vi.advanceTimersByTime(15 * 60_000 + 1);
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");
      expect(getRenderStatus("sessE-timeout", job.id).status).toBe("failed");
      expect(getRenderStatus("sessE-timeout", job.id).error).toContain("渲染超时");
      // 15min 后进程才真正退出：running 守卫不得覆盖终态文案
      child.emit("exit", null, "SIGKILL");
      const r = getRenderStatus("sessE-timeout", job.id);
      expect(r.status).toBe("failed");
      expect(r.error).toContain("渲染超时");
      expect(r.error).not.toContain("信号");
    } finally {
      vi.useRealTimers();
    }
  });

  it("spawn 拒绝（CLI 不可用）→ failed + 启动失败文案", async () => {
    const dir = await sandboxDirPromise;
    spawnMock.mockImplementationOnce(() => {
      throw new Error("ENOENT: hyperframes not found");
    });
    const { job } = startRenderJob("sessE-spawnfail", dir);
    await vi.waitFor(() => expect(job.status).toBe("failed"));
    const r = getRenderStatus("sessE-spawnfail", job.id);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("渲染进程启动失败");
    expect(r.error).toContain("ENOENT");
  });

  it("releaseRenderResources：running 作业被 SIGKILL + 终态文案，注册表清空", async () => {
    const dir = await sandboxDirPromise;
    const { releaseRenderResources } = await import("./renderJobs");
    const { job } = startRenderJob("sessE-release", dir);
    await vi.waitFor(() => expect(job.child).toBeTruthy());
    const child = job.child as unknown as FakeChild;
    releaseRenderResources("sessE-release");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    const r = getRenderStatus("sessE-release", job.id);
    expect(r.ok).toBe(false); // 注册表已清空
    // 该会话不再有 running 作业
    expect(getRunningRenderJobId("sessE-release")).toBeUndefined();
    // 收尾：真实 exit 到来时不报错（注册表已清，作业对象独立存在）
    child.emit("exit", null, "SIGKILL");
  });

  it("N13 回归锁：sessionId 含 / 时会话隔离不被前缀拼接击穿", async () => {
    const dir = await sandboxDirPromise;
    // 会话 "a" 与 "a/b" 是两个独立会话：a 的作业不得被 a/b 查询/判定到
    const a = startRenderJob("a", dir);
    await vi.waitFor(() => expect(a.job.child).toBeTruthy());
    expect(getRunningRenderJobId("a/b")).toBeUndefined();
    expect(getRenderStatus("a/b", a.job.id).ok).toBe(false);
    // "a/b" 可以有自己独立的作业
    const ab = startRenderJob("a/b", dir);
    await vi.waitFor(() => expect(ab.job.child).toBeTruthy());
    expect(getRunningRenderJobId("a/b")).toBe(ab.job.id);
    expect(getRunningRenderJobId("a")).toBe(a.job.id);
    // 收尾
    (a.job.child as unknown as FakeChild).emit("exit", 0);
    (ab.job.child as unknown as FakeChild).emit("exit", 0);
  });
});
