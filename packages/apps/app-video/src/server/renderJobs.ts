/**
 * 渲染作业注册表（会话级）：后台渲染作业的生命周期状态机——
 * 启动（并发上限 1/会话，幂等复用）、TTL 清扫、状态查询、会话释放。
 * 进程 spawn 统一走 cliBridge（依赖直连 + 会话环境），本模块只管注册表语义。
 *
 * 键结构：嵌套 Map<sessionId, Map<jobId, job>>——禁止 `${sessionId}/` 前缀
 * 拼接扁平键（sessionId 含 "/" 时会跨会话误判并发/查询/释放）。
 */
import type { ChildProcess } from "node:child_process";
import { killProcessTree, spawnCliProcess } from "../cliBridge";

interface RenderJob {
  id: string;
  sessionId: string;
  status: "running" | "done" | "failed";
  startedAt: number;
  endedAt?: number;
  output?: string;
  error?: string;
  child?: ChildProcess;
}

/** 嵌套注册表：会话 → 作业 id → 作业 */
const renderJobs = new Map<string, Map<string, RenderJob>>();
const RENDER_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_KEEP_TAIL = 100_000;
/** 已结束作业的注册表保留时长：超时清除，防长生命周期进程无界增长 */
const RENDER_JOB_TTL_MS = 30 * 60_000;

/** 清除超过 TTL 的已结束作业（running 作业不受影响），返回清除数 */
export function sweepRenderJobs(now = Date.now()): number {
  let removed = 0;
  for (const [sessionId, jobs] of renderJobs) {
    for (const [jobId, job] of jobs) {
      if (
        job.status !== "running" &&
        job.endedAt != null &&
        now - job.endedAt > RENDER_JOB_TTL_MS
      ) {
        jobs.delete(jobId);
        removed += 1;
      }
    }
    if (jobs.size === 0) renderJobs.delete(sessionId);
  }
  return removed;
}

/** 同会话进行中的渲染作业 id（并发上限 1/会话 的判定来源） */
export function getRunningRenderJobId(sessionId: string): string | undefined {
  const jobs = renderJobs.get(sessionId);
  if (!jobs) return undefined;
  for (const job of jobs.values()) {
    if (job.status === "running") return job.id;
  }
  return undefined;
}

/**
 * 启动渲染作业。会话并发上限 1：已有 running 作业时**不再新起**，直接返回
 * 现有作业（reused=true），由调用方提示模型轮询现有作业而非重复渲染——
 * 同工程并发渲染会互相覆盖 renders/ 输出。
 */
export function startRenderJob(
  sessionId: string,
  sandboxDir: string
): { job: RenderJob; reused: boolean } {
  sweepRenderJobs();
  const runningId = getRunningRenderJobId(sessionId);
  if (runningId) {
    const existing = renderJobs.get(sessionId)?.get(runningId);
    if (existing) return { job: existing, reused: true };
  }
  const id = `render_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const job: RenderJob = { id, sessionId, status: "running", startedAt: Date.now() };
  spawnCliProcess(["render"], sandboxDir, sessionId)
    .then((child) => {
      job.child = child;
      attachRenderChild(job, child);
    })
    .catch((err: unknown) => {
      job.status = "failed";
      job.error = `渲染进程启动失败：${err instanceof Error ? err.message : String(err)}`;
      job.endedAt = Date.now();
    });
  let jobs = renderJobs.get(sessionId);
  if (!jobs) {
    jobs = new Map();
    renderJobs.set(sessionId, jobs);
  }
  jobs.set(id, job);
  return { job, reused: false };
}

/** 挂接渲染子进程的输出与退出事件（成功路径与启动失败路径共用） */
function attachRenderChild(job: RenderJob, child: ChildProcess): void {
  let output = "";
  const pushOutput = (d: unknown) => {
    output += String(d);
    if (output.length > OUTPUT_KEEP_TAIL) output = output.slice(-OUTPUT_KEEP_TAIL);
  };
  child.stdout?.on("data", pushOutput);
  child.stderr?.on("data", pushOutput);
  const timer = setTimeout(() => {
    if (job.status === "running") {
      killProcessTree(child);
      job.status = "failed";
      job.error = `渲染超时（>${RENDER_TIMEOUT_MS / 60_000}min），已终止`;
      job.endedAt = Date.now();
    }
  }, RENDER_TIMEOUT_MS);
  child.on("exit", (code, signal) => {
    clearTimeout(timer);
    job.endedAt = Date.now();
    job.output = output;
    if (job.status === "running") {
      job.status = code === 0 ? "done" : "failed";
      // 被信号击杀时 code 为 null：区分「退出码非零」与「信号终止」两种失败
      if (code !== 0) {
        job.error =
          code == null
            ? `render 被信号 ${signal ?? "unknown"} 终止`
            : `render 退出码 ${code}`;
      }
    }
  });
  child.on("error", (err) => {
    clearTimeout(timer);
    if (job.status === "running") {
      job.status = "failed";
      job.error = err.message;
      job.endedAt = Date.now();
    }
  });
}

/** 渲染状态查询（工作台/对话轮询入口） */
export function getRenderStatus(sessionId: string, jobId: string) {
  sweepRenderJobs();
  const job = renderJobs.get(sessionId)?.get(jobId);
  if (!job) return { ok: false as const, error: `未知渲染作业: ${jobId}` };
  return {
    ok: true as const,
    jobId: job.id,
    status: job.status,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    output: job.output,
    error: job.error,
  };
}

/**
 * 会话级资源释放（AppServerContract.onSessionEnd）：终止该会话未完成的
 * 渲染进程。跨请求复用的资源只在此释放，不在 getTools 里（平台约定 §4.5）。
 */

/** 会话结束时的渲染资源清理：kill running 作业并清出注册表（preview 清理归 previewSession） */
export function releaseRenderResources(sessionId: string): void {
  const jobs = renderJobs.get(sessionId);
  if (!jobs) return;
  for (const job of jobs.values()) {
    if (job.status === "running" && job.child) {
      killProcessTree(job.child);
      job.status = "failed";
      job.error = "会话结束，渲染已终止";
      job.endedAt = Date.now();
    }
  }
  renderJobs.delete(sessionId);
}
