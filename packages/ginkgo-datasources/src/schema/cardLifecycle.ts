import type { DynamicSourceConfig } from "../config";
import type { SchemaCard } from "./card";
import {
  resolveProfileDepthForSource,
  setEffectiveProfileDepth,
  takeExplicitProfileDepth,
} from "./card";
import {
  readSchemaCard,
  writeSchemaCard,
  deleteSchemaCard,
} from "./store";
import {
  createRefreshJobRegistry,
  type RefreshJobRunContext,
  type RefreshJobState,
} from "./refreshJob";

/**
 * Schema Card 生命周期状态机（从 manager 抽出的内聚模块）：
 * 三个按源 id 的私有状态（标脏集合 / 构建结果 / 串行链）+ 对外语义动作。
 *
 * - ensure：tools() 装配时惰性触发——无卡且从未尝试过才建（failed 熔断，
 *   防不可用源每次装配都触发失败洪水）
 * - invalidate：标脏 + 后台重建（配置变更 / 执行期列缺失 / 重灌共用；
 *   不幂等——连续失效各自入队，串行链合并并发）；同时作废该源进行中的
 *   refresh job（TASK-128：协作停，正在执行的表完成即停后续）
 * - refresh：手动重建（返回完成 promise，明确的失败重试授权）；
 *   job 化（TASK-128）：pending/running/partial/done/error/cancelled 状态协议，
 *   同源连点取代 pending（不无限排队），取消经 AbortSignal 打断在飞 statement
 * - drop：源删除时清理全部内存状态与落盘卡（防 id 复用读到旧卡 / 磁盘残留）；
 *   进行中 job 一并作废（AbortSignal 打断）
 *
 * 卡的「怎么构建」由调用方注入（manager 持有连接装配知识），
 * 本模块只管状态与落盘生命周期。job 注册表为实例内存态（不持久化，
 * 不跨重启——新进程 job 为空，O7 红线）。
 */

export interface SchemaCardLifecycle {
  /** 读卡（stale=true 表示标脏重建中）；无卡/坏卡返回 null */
  get(id: string): Promise<{ card: SchemaCard; stale: boolean } | null>;
  /** tools 装配惰性触发（fire-and-forget，不阻塞装配） */
  ensure(source: DynamicSourceConfig): void;
  /** 标脏 + 后台重建（配置变更 / 执行期列缺失 / 重灌共用；不幂等，连续失效各自入队）；作废进行中 refresh job */
  invalidate(source: DynamicSourceConfig): void;
  /**
   * 仅标脏不排队：供「连接缓存 key-change」场景——旧连接关闭前只标记，
   * 新连接建立后再 pumpIfDirty 触发（保持「重建不抢查询连接时序」的旧契约）
   */
  markDirty(source: DynamicSourceConfig): void;
  /** 标脏存在时触发后台重建（与 invalidate 的差异仅在不重复标脏） */
  pumpIfDirty(source: DynamicSourceConfig): void;
  /** 手动重建：排队串行执行，返回完成 promise（失败上抛由调用方处置）；同步创建 job（202 可即时回读 jobId） */
  refresh(source: DynamicSourceConfig): Promise<void>;
  /** 源删除：清三个内存状态 + 删落盘卡文件；进行中 job 作废（打断在飞 statement） */
  drop(id: string): void;
  /**
   * 源配置变更事件（TASK-128，manager.upsert 接线）：作废该源排队/执行中的
   * refresh job（cancelled + "source-changed"；协作停不打断在飞 statement）。
   * 只作废 job、不标脏不排队——卡片失效策略仍归既有调用方。
   */
  onSourceChanged(id: string): void;
  /** 当前/最近一次 refresh job 快照（内存态；新进程无 job 返回 null） */
  getJob(id: string): RefreshJobState | null;
  /**
   * 取消该源进行中的 refresh job（AbortSignal 打断在飞 statement + 停后续队列）。
   * jobId 缺省：取消全部活动 job（running + pending）；指定 jobId：定点取消该 job。
   */
  cancelJob(id: string, jobId?: string): boolean;
}

export function createSchemaCardLifecycle(opts: {
  cardsDir: string;
  buildCard: (
    source: DynamicSourceConfig,
    ctx?: RefreshJobRunContext
  ) => Promise<SchemaCard>;
}): SchemaCardLifecycle {
  const { cardsDir, buildCard } = opts;
  /** 标脏集合：配置变更/执行期列缺失/重灌置位，重建成功后清除 */
  const dirty = new Set<string>();
  /** 构建结果：ok（新鲜）/ failed（最近一次失败，ensure 熔断直到新失效事件） */
  const buildState = new Map<string, "ok" | "failed">();
  /** 按源串行链：并发触发（装配/标脏/手动刷新）合并排队 */
  const chains = new Map<string, Promise<void>>();
  /** refresh job 注册表（TASK-128；实例内存态，不跨重启） */
  const jobs = createRefreshJobRegistry();

  /**
   * 档位穿线（TASK-127）：manager 冻结的 buildCard(source) 无法携带档位参数，
   * 构建启动前经「生效档」通道注入——collectSchemaCard 一次性消费。
   * - 自动重建（scheduleBuild）：只写按 D4 判定的默认档（远端 metadata /
   *   本地 bounded-sample），不抢占 HTTP 显式档；
   * - 手动 refresh（TASK-128 起在 begin 时取走显式档并解析进 job.profileDepth）：
   *   显式档与该 job 一一绑定——即使 refresh 排在已入队自动重建之后也不丢失，
   *   连点取代后旧 job 的显式档也不会泄漏给新 job。
   */
  const primeDefaultDepth = (source: DynamicSourceConfig): void => {
    setEffectiveProfileDepth(source.id, resolveProfileDepthForSource(source));
  };

  const scheduleBuild = (source: DynamicSourceConfig): void => {
    const prev = chains.get(source.id) ?? Promise.resolve();
    const task = prev
      .catch(() => {})
      .then(async () => {
        primeDefaultDepth(source);
        try {
          const card = await buildCard(source);
          await writeSchemaCard(cardsDir, card);
          dirty.delete(source.id);
          buildState.set(source.id, "ok");
        } catch (err) {
          dirty.delete(source.id);
          buildState.set(source.id, "failed");
          console.warn(
            `[schema-card] 重建失败（${source.id}）:`,
            err instanceof Error ? err.message : err
          );
        }
      });
    chains.set(source.id, task);
    // fire-and-forget：调用方（tools 装配/错误钩子）不等待
    task.catch(() => {});
  };

  return {
    async get(id) {
      const card = await readSchemaCard(cardsDir, id);
      if (!card) return null;
      const stale = dirty.has(id);
      // 运行期 stale 标注（O7 元数据）：返回视图注入，不改落盘内容
      return { card: stale ? { ...card, stale: true } : card, stale };
    },

    ensure(source) {
      void readSchemaCard(cardsDir, source.id)
        .then((card) => {
          const attempted = buildState.has(source.id);
          if (card === null && !attempted) {
            scheduleBuild(source); // 无卡且从未尝试 → 建一次
          } else if (dirty.has(source.id)) {
            scheduleBuild(source); // 标脏 → 重建
          }
        })
        .catch(() => {});
    },

    invalidate(source) {
      // 源数据/配置已变：排队/执行中的手动 refresh job 作废（协作停，
      // 正在执行的表完成即停后续；随后入队的自动重建会产出新卡）
      jobs.cancelActive(source.id, "source-changed", { abort: false });
      // 不做幂等短路：连续失效事件（如快速两次配置变更）需各自入队——
      // 串行链天然合并并发，重复构建代价小；用旧 source 引用构建才是风险
      dirty.add(source.id);
      buildState.delete(source.id); // 新失效事件 = 失败重试授权
      scheduleBuild(source);
    },

    markDirty(source) {
      dirty.add(source.id);
      buildState.delete(source.id);
    },

    pumpIfDirty(source) {
      if (dirty.has(source.id)) scheduleBuild(source);
    },

    refresh(source) {
      dirty.add(source.id);
      buildState.delete(source.id); // 手动刷新 = 明确的重试授权
      // 显式档在 begin 时取走并与 job 绑定（取代语义下不泄漏给新 job）
      const explicit = takeExplicitProfileDepth(source.id);
      const job = jobs.begin(
        source.id,
        resolveProfileDepthForSource(source, explicit)
      );
      const prev = chains.get(source.id) ?? Promise.resolve();
      const task = prev
        .catch(() => {})
        .then(async () => {
          // 被取代/作废的 pending：跳过构建（不无限排队的收口）
          if (!jobs.isCurrentPending(source.id, job.jobId)) return;
          jobs.markRunning(source.id, job.jobId);
          setEffectiveProfileDepth(source.id, job.profileDepth);
          try {
            const card = await buildCard(source, {
              signal: jobs.signal(source.id),
              onProgress: (p) => jobs.setProgress(source.id, p),
              shouldStop: () => jobs.shouldStop(source.id),
            });
            const settled = jobs.settleFromCard(source.id, card);
            if (settled && settled.status !== "cancelled") {
              await writeSchemaCard(cardsDir, card);
              dirty.delete(source.id);
              buildState.set(source.id, "ok");
            }
            // cancelled：部分卡不落盘（旧卡保留 + dirty 保持 → get() 呈现 stale）；
            // 已完成表的 coverage 明细已随 job 快照保留。
            // null（job 条目已被 drop 清理，如源删除竞态）：同样不落盘。
          } catch (err) {
            dirty.delete(source.id);
            buildState.set(source.id, "failed");
            jobs.finishError(
              source.id,
              err instanceof Error ? err.message : String(err)
            );
            console.warn(
              `[schema-card] 手动刷新失败（${source.id}）:`,
              err instanceof Error ? err.message : err
            );
            throw err; // 保持既有 refresh() rejection 语义（调用方处置）
          } finally {
            jobs.retire(source.id); // 终态条目退役，防残留阻塞下次读数
          }
        });
      chains.set(source.id, task);
      return task;
    },

    drop(id) {
      // 源删除：job 一并作废（AbortSignal 打断在飞 statement，后续队列不跑）
      jobs.cancelActive(id, "source-changed", { abort: true });
      jobs.drop(id);
      dirty.delete(id);
      buildState.delete(id);
      chains.delete(id);
      // 落盘卡删除：失败忽略（文件不存在即目标态）
      void deleteSchemaCard(cardsDir, id).catch(() => {});
    },

    onSourceChanged(id) {
      // upsert 配置变更：作废排队/执行中的 refresh job（协作停，不打断在飞 statement）
      jobs.cancelActive(id, "source-changed", { abort: false });
    },

    getJob(id) {
      return jobs.get(id);
    },

    cancelJob(id, jobId) {
      if (jobId !== undefined) {
        return jobs.cancelById(id, jobId, "cancelled", { abort: true });
      }
      return jobs.cancelActive(id, "cancelled", { abort: true });
    },
  };
}
