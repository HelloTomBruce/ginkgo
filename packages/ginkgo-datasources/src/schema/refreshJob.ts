/**
 * Schema Card refresh 单用例 job 状态协议（TASK-128；计划 §5 O7 + §12 D4）。
 *
 * 红线：**单用例 job（schema-card 专用），不建通用任务平台**（§12 D4）。
 * - 内存态、不持久化：进程重启 pending/running 一律消失（新进程 job 为空，
 *   UI 呈现 stale）；注册表实例挂在 cardLifecycle（进而挂在 manager）上，
 *   新建 manager 即新进程等价语义。
 * - 每源单 active job：running 至多一个（串行链保证单飞），pending 至多一个
 *   （同源 refresh 连点 → 取代 pending，不无限排队）。
 * - 合并语义：新 refresh 对「pending 旧 job」标 cancelled + reason "superseded"
 *   （同一 jobId 或新 jobId 取代旧——本实现取新 jobId 取代）。
 * - 源变更作废：upsert/delete/ingestFiles 触发的标脏/失效事件把排队/执行中
 *   的 job 作废（cancelled + reason "source-changed"）；执行中采用**协作停**
 *   （正在执行的表完成即停后续，不打断在飞 statement）；用户取消才走
 *   AbortSignal（覆盖正在执行的 statement 与后续队列）。
 * - partial 语义：单表失败/预算降级 → job 不 error，status=partial + coverage
 *   明细（素材来自 127 的 card.profileCoverage）；全部失败才 error。
 */

import type {
  SchemaCard,
  SchemaProfileDepth,
  SchemaProfileProgress,
  TableProfileCoverage,
} from "./card";

export type RefreshJobStatus =
  | "pending"
  | "running"
  | "partial"
  | "done"
  | "error"
  | "cancelled";

/** 作废/取消原因：superseded=新 refresh 取代 pending；source-changed=源配置/数据变更；cancelled=用户取消 */
export type RefreshJobCancelReason = "superseded" | "source-changed" | "cancelled";

export interface RefreshJobState {
  jobId: string;
  sourceId: string;
  status: RefreshJobStatus;
  profileDepth: SchemaProfileDepth;
  progress: SchemaProfileProgress;
  startedAt: number;
  finishedAt?: number;
  /** status=error 时：构建失败信息（全部表失败 / 构建器异常） */
  error?: string;
  /** status=cancelled 时：作废原因 */
  cancelReason?: RefreshJobCancelReason;
  /** 终态 coverage 明细（来自本次构建的 card.profileCoverage；含 cancelled 条目） */
  coverage?: TableProfileCoverage[];
}

/** refresh 构建上下文（lifecycle → manager → collectSchemaCard 穿线） */
export interface RefreshJobRunContext {
  /** 用户取消信号（AbortSignal → executor 取消在飞 statement） */
  signal?: AbortSignal;
  /** 逐表进度回传（doneTables=已处理表数，totalTables=本次调度画像的表数） */
  onProgress?: (p: SchemaProfileProgress) => void;
  /** 协作停检查（source-changed 作废：表边界生效，不打断在飞 statement） */
  shouldStop?: () => boolean;
}

// ---- partial/done/error 分类（纯函数） ----

/** 预算降级类 skipped 的原因特征（wall-clock/查询数/行数哨兵） */
const BUDGET_SKIP_RE = /预算|超预算/;

export interface RefreshJobOutcome {
  status: "done" | "partial" | "error";
  error?: string;
}

/**
 * 构建成功后的 job 终态分类（O7 partial 语义）：
 * - metadata 档：全部 skipped 是分档设计（零聚合），恒 done；
 * - 全部表 failed（有表且无成功）→ error；
 * - 存在 failed 或预算降级 skipped → partial（其余成功保留）；
 * - 其余（全成功 / 无 coverage 的 legacy/tools-only 卡 / 空库）→ done。
 * cancelled 不在此分类——取消是 lifecycle 侧直接置态，不走构建结果。
 */
export function classifyCardOutcome(card: SchemaCard): RefreshJobOutcome {
  const coverage = card.profileCoverage ?? [];
  if (coverage.length === 0) return { status: "done" };
  if (card.profileMode === "metadata") return { status: "done" };
  const failed = coverage.filter((c) => c.status === "failed");
  const ok = coverage.filter(
    (c) => c.status === "profiled" || c.status === "sampled"
  );
  if (ok.length === 0 && failed.length > 0) {
    return {
      status: "error",
      error: `全部表画像失败（${failed.length}/${coverage.length}）`,
    };
  }
  if (failed.length > 0) return { status: "partial" };
  const budgetSkipped = coverage.filter(
    (c) => c.status === "skipped" && BUDGET_SKIP_RE.test(c.reason ?? "")
  );
  if (budgetSkipped.length > 0) return { status: "partial" };
  return { status: "done" };
}

// ---- 注册表（内存态，每 lifecycle 实例一份；不跨重启） ----

interface RunningEntry {
  job: RefreshJobState;
  controller: AbortController;
}

export interface RefreshJobRegistry {
  /**
   * 开始一次手动 refresh job（同步，202 响应可即时回读）。
   * 同源已有 pending → 旧 job 标 cancelled("superseded")，新 job 取代
   * （不无限排队）；已有 running 不打断（单飞继续），新 job 排队为 pending。
   */
  begin(sourceId: string, profileDepth: SchemaProfileDepth): RefreshJobState;
  /** 串行链轮到该 job 时置 running（仅 pending → running；不匹配则忽略） */
  markRunning(sourceId: string, jobId: string): void;
  /** 该 job 是否仍是当前 pending（取代/作废后为 false，链上任务据此跳过构建） */
  isCurrentPending(sourceId: string, jobId: string): boolean;
  /** 在飞 AbortSignal（仅 running 持有；pending/无 job 返回 undefined） */
  signal(sourceId: string): AbortSignal | undefined;
  /** 协作停：running job 已被置为终态（source-changed 作废）而构建未返回 */
  shouldStop(sourceId: string): boolean;
  /** 逐表进度（running job 专用） */
  setProgress(sourceId: string, p: SchemaProfileProgress): void;
  /**
   * 构建返回后的结算：coverage/progress 落进 job；
   * - running（未被取消）→ 按 classifyCardOutcome 收口 done/partial/error；
   * - 已取消（用户/源变更在飞中触发）→ 保持 cancelled，只补 coverage 明细。
   * 返回结算后的 job 快照（无活动 job 返回 null）。
   */
  settleFromCard(sourceId: string, card: SchemaCard): RefreshJobState | null;
  /** 构建抛错收口（running → error；已取消等终态不覆盖） */
  finishError(sourceId: string, message: string): void;
  /**
   * 作废/取消活动 job（**覆盖执行中与后续队列两者**——O7「取消覆盖正在执行的
   * statement 与后续队列」）：
   * - running：置 cancelled；abort=true 时 AbortSignal 触发（executor 取消在飞
   *   statement），abort=false 为协作停（表边界生效，不打断在飞 statement）；
   * - pending：置 cancelled（后续队列不跑）。
   * 无任何活动 job 返回 false。
   */
  cancelActive(
    sourceId: string,
    reason: RefreshJobCancelReason,
    opts?: { abort?: boolean }
  ): boolean;
  /**
   * 定点取消（cancel(sourceId|jobId) 的 jobId 面）：仅取消匹配 jobId 的那个
   * 活动 job（running→abort；pending→后续不跑）；不匹配返回 false。
   */
  cancelById(
    sourceId: string,
    jobId: string,
    reason: RefreshJobCancelReason,
    opts?: { abort?: boolean }
  ): boolean;
  /** 当前 job 快照（active 或最近一次终态；无则 null）。返回副本防外泄可变态。 */
  get(sourceId: string): RefreshJobState | null;
  /** 终态 running 条目退役到 last（链任务 finally 兜底，防残留阻塞下次读数） */
  retire(sourceId: string): void;
  /** 源删除：清全部 job 内存态（running 连同 controller） */
  drop(sourceId: string): void;
}

let jobSeq = 0;
function genJobId(): string {
  jobSeq += 1;
  return `rj${Date.now().toString(36)}${(jobSeq % 1296).toString(36).padStart(2, "0")}${Math.floor(Math.random() * 1296).toString(36).padStart(2, "0")}`;
}

function snapshot(job: RefreshJobState): RefreshJobState {
  return { ...job, progress: { ...job.progress }, coverage: job.coverage ? [...job.coverage] : undefined };
}

export function createRefreshJobRegistry(): RefreshJobRegistry {
  const running = new Map<string, RunningEntry>();
  const pending = new Map<string, RefreshJobState>();
  const last = new Map<string, RefreshJobState>();

  const cancelJob = (
    job: RefreshJobState,
    reason: RefreshJobCancelReason
  ): void => {
    job.status = "cancelled";
    job.cancelReason = reason;
    job.finishedAt = Date.now();
  };

  return {
    begin(sourceId, profileDepth) {
      const prevPending = pending.get(sourceId);
      if (prevPending) {
        cancelJob(prevPending, "superseded");
        last.set(sourceId, prevPending);
        pending.delete(sourceId);
      }
      const job: RefreshJobState = {
        jobId: genJobId(),
        sourceId,
        status: "pending",
        profileDepth,
        progress: { doneTables: 0, totalTables: 0 },
        startedAt: Date.now(),
      };
      pending.set(sourceId, job);
      return snapshot(job);
    },

    markRunning(sourceId, jobId) {
      const job = pending.get(sourceId);
      if (!job || job.jobId !== jobId) return;
      pending.delete(sourceId);
      running.set(sourceId, { job, controller: new AbortController() });
      job.status = "running";
    },

    isCurrentPending(sourceId, jobId) {
      const job = pending.get(sourceId);
      return job?.jobId === jobId;
    },

    signal(sourceId) {
      return running.get(sourceId)?.controller.signal;
    },

    shouldStop(sourceId) {
      const entry = running.get(sourceId);
      return entry !== undefined && entry.job.status !== "running";
    },

    setProgress(sourceId, p) {
      const entry = running.get(sourceId);
      if (entry) entry.job.progress = { ...p };
    },

    settleFromCard(sourceId, card) {
      const entry = running.get(sourceId) ?? null;
      const job = entry?.job ?? pending.get(sourceId) ?? null;
      if (!job) return null;
      const coverage = card.profileCoverage ?? [];
      job.coverage = coverage;
      job.progress = {
        doneTables: coverage.length,
        totalTables: Math.max(job.progress.totalTables, coverage.length),
      };
      if (entry && job.status === "running") {
        const outcome = classifyCardOutcome(card);
        job.status = outcome.status;
        if (outcome.error) job.error = outcome.error;
        job.finishedAt = Date.now();
      }
      return snapshot(job);
    },

    finishError(sourceId, message) {
      const job = running.get(sourceId)?.job ?? pending.get(sourceId);
      if (!job) return;
      // 已取消/终态不覆盖（取消优先于迟到失败的裁决）
      if (job.status !== "running" && job.status !== "pending") return;
      job.status = "error";
      job.error = message;
      job.finishedAt = Date.now();
    },

    cancelActive(sourceId, reason, opts) {
      const abort = opts?.abort ?? false;
      let hit = false;
      const entry = running.get(sourceId);
      if (entry) {
        cancelJob(entry.job, reason);
        if (abort) entry.controller.abort();
        hit = true;
      }
      const job = pending.get(sourceId);
      if (job) {
        cancelJob(job, reason);
        last.set(sourceId, job);
        pending.delete(sourceId);
        hit = true;
      }
      return hit;
    },

    cancelById(sourceId, jobId, reason, opts) {
      const abort = opts?.abort ?? false;
      const entry = running.get(sourceId);
      if (entry && entry.job.jobId === jobId) {
        cancelJob(entry.job, reason);
        if (abort) entry.controller.abort();
        return true;
      }
      const job = pending.get(sourceId);
      if (job && job.jobId === jobId) {
        cancelJob(job, reason);
        last.set(sourceId, job);
        pending.delete(sourceId);
        return true;
      }
      return false;
    },

    get(sourceId) {
      const entry = running.get(sourceId);
      if (entry) return snapshot(entry.job);
      const job = pending.get(sourceId);
      if (job) return snapshot(job);
      const prev = last.get(sourceId);
      return prev ? snapshot(prev) : null;
    },

    retire(sourceId) {
      const entry = running.get(sourceId);
      if (entry && entry.job.status !== "running" && entry.job.status !== "pending") {
        last.set(sourceId, entry.job);
        running.delete(sourceId);
      }
    },

    drop(sourceId) {
      const entry = running.get(sourceId);
      if (entry) entry.controller.abort();
      running.delete(sourceId);
      pending.delete(sourceId);
      last.delete(sourceId);
    },
  };
}
