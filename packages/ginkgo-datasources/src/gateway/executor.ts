/**
 * ReadOnlyQueryExecutor —— 全平台唯一真实 SQL 执行路径（RFC T0.6 §3 契约二）。
 *
 * 冻结点锚定：
 * - F2.1 单执行器：五条调用链（agent tool / gateway / card probe / distinct /
 *   sample）全部经 `execute`；任何入口直连 `conn.callTool("execute_sql")` 违反契约
 *   （TASK-109/110 迁移既有路径后由守卫测试固化）。
 * - F2.3 双层 exactly-once（§3.3 互斥完备表，本文件编排层独占项）：
 *     #1 词法只读断言（本层恰好一次，含 FOR UPDATE 报错归属修正——T0.2 §4.7；
 *        方言层的词法调用在迁移时移除，仅保留 SQL 归一/包裹）
 *     #3 缓存查/写（共享实例 + policy revision key，见 F2.4 注）
 *     #4 EXPLAIN 预检（调用、降级标记、预算裁决）
 *     #6 进程侧兜底 watchdog（Promise.race）+ 超时值合成下传
 *     #7 signal 传播裁决 + 取消后连接处置决策（读 capabilities 登记表）
 *     #8 结果字节预算（driverFetchLimit 申请下传 + maxSerializedResultBytes 强制）
 *     #9 结果归一/形状 + report
 *     #11 遥测单点发射（purpose/policy/degraded/取消）
 *   方言层独占项（#2 行包裹、#5 只读事务/引擎只读、#6 引擎级超时、#7 取消实现、
 *   #10 连接生命周期）由 `DialectQueryExecutor` 接缝承载——本卡只定义接口与编排
 *   逻辑，真实方言实现接入归 TASK-109 迁移。
 * - F2.4 缓存契约：cache 必须注入 manager 同一 `QueryCacheManager` 实例（永不
 *   第二实例）；key 在「sourceId + 字面量保留归一化 SQL 哈希 + params 哈希」之上
 *   复合 policy revision 维度（`computeExecutorCacheKey`——queryCache 类型本卡
 *   不可改，revision 以 paramsHash 复合承载；TASK-109 迁移时可改为显式维度，
 *   key 形状变更经 revision 自然失效一轮、TTL 内自愈）。
 * - F2.5 模型面白名单：`QueryRequest` 由 `ModelQueryArgs`（仅 {sql, params}）+
 *   传输字段构成，类型上不存在策略字段；executor 亦不读 req 上的任何策略键
 *   （C2 contract test 锁定）。
 * - F2.7 失效时机单 owner【登记】：现状 `manager.upsert`（manager.ts:544-575）
 *   不失效 queryCache（delete/ingestFiles 均失效）——同 id 改连接串后旧缓存结果
 *   仍会被命中。executor 依赖注入的共享实例正确性以「配置写面失效单 owner」为
 *   前提；upsert 失效缺口修复归 TASK-109（本卡不改 manager）。
 * - F2.9 取消一等语义：`signal` 进 QueryRequest 并下传方言层；取消能力按
 *   `DIALECT_EXECUTION_CAPABILITIES` 登记；无取消能力方言由进程侧 watchdog
 *   兜底；`canceled=true` 时连接处置按登记表 `connectionAfterCancel` 裁决
 *   （处置执行归方言层 TASK-109）。
 * - F2.10 归属：本文件与 policy.ts 全部住 datasources L2。
 *
 * 并发约束声明（§3.3 #10 编排层侧）：编排层假设同一 source 的 execute 串行到达
 * （pg 专用连接上 BEGIN READ ONLY/COMMIT 与业务查询同连接串行，T0.2 假设 9）；
 * 连接形态（池/专用连接/pinning）归方言层独占。
 */

import { createHash } from "node:crypto";
import type { DatasourceManager } from "../manager";
import { assertReadOnlySql } from "../connectors/db/sqlGuard";
import type { DbQueryResult } from "../connectors/db/sqlGuard";
import { dryRunExplain } from "./explainGuard";
import { computeQueryHashKey, QueryCacheManager } from "./queryCache";
import type { QueryCacheKey } from "./types";
import type { ExplainCostReport, ExplainOptions } from "./types";
import {
  dialectCapabilities,
  policyCacheRevision,
  resolveQueryPolicy,
  type ModelQueryArgs,
  type QueryPolicy,
  type RowLimitSemantics,
} from "./policy";

/* ------------------------------------------------------------------ *
 * 请求 / 报告契约（RFC §3.2 逐字）
 * ------------------------------------------------------------------ */

/** 查询执行请求。策略面零字段（F2.5）：QueryRequest = 模型白名单 + 传输字段。 */
export interface QueryRequest extends ModelQueryArgs {
  sourceId: string;
  /** 协作式取消；传导进方言取消登记路径（F2.9 一等语义） */
  signal?: AbortSignal;
}

export interface QueryDegradation {
  /** EXPLAIN 不可用/不支持 → fail-open 保留但可观测（C5：degraded 进 report/遥测） */
  explain?: string;
  /** 引擎超时变量不支持/失配（如 MariaDB、sqlite 零超时）→ watchdog 兜底注记 */
  engineTimeout?: string;
}

export interface QueryExecutionReport {
  rows: Record<string, unknown>[];
  rowCount: number;
  durationMs: number;
  cacheHit: boolean;
  cachedAt?: number;
  /** 既有 gateway 类型，形状不变 */
  explainReport?: ExplainCostReport;
  degraded?: QueryDegradation;
  /** signal 在执行前/中触发中止时为 true */
  canceled?: boolean;
  /** 行上限与语句的交互结果（方言层回报；缓存命中路径为 "none"） */
  rowLimitApplied?: "none" | "appended" | "enforced";
}

export interface ReadOnlyQueryExecutor {
  /**
   * 平台唯一 SQL 执行路径（F2.1）。任何入口禁止直连
   * `conn.callTool("execute_sql")`（O2 决策复述为规则）。
   */
  execute(req: QueryRequest, policy: QueryPolicy): Promise<QueryExecutionReport>;
}

/* ------------------------------------------------------------------ *
 * 方言执行层接缝（本卡只定义接口；真实方言实现接入归 TASK-109）
 * ------------------------------------------------------------------ */

/** 行上限决策：编排层只决定 semantics/maxRows，包裹执行归方言层（§3.3 #2） */
export interface DialectRowLimitDecision {
  semantics: RowLimitSemantics;
  maxRows: number;
}

/** 编排层 → 方言层的执行请求（防护职责已按 §3.3 裁剪到方言侧仅存项） */
export interface DialectExecutionRequest {
  /** 方言类型（file 源 = duckdb），供方言实现路由能力登记 */
  dbType: string;
  /** 已过编排层词法断言、未做行包裹的 SQL（方言层不得重复词法断言） */
  sql: string;
  params?: unknown[];
  /** 一等取消语义：方言实现按登记表 mechanism 落地（interrupt/http-abort/…） */
  signal?: AbortSignal;
  /** 行上限决策；null = 无行控（schema-profile 聚合），方言层不做包裹 */
  rowLimit: DialectRowLimitDecision | null;
  /** driver 级取回上限申请（F2.6 第一层；方言经驱动参数下达） */
  driverFetchLimit?: { maxRows?: number; maxBytes?: number };
  /** 引擎级超时 hint（毫秒；方言按 capabilities.statementTimeout 落地） */
  statementTimeoutMs?: number;
}

export interface DialectExecutionResult extends DbQueryResult {
  /** 方言层回报行上限实际交互：none=已有 LIMIT 保留 / appended=追加了 LIMIT */
  rowLimitApplied?: "none" | "appended" | "enforced";
}

/**
 * 方言执行层接口（§3.3 方言层独占项的全部承载面）。
 * 实现职责（TASK-109 接入时逐条对表）：
 * - SQL 归一 + 按 rowLimit 决策包裹/追加（检测既有 LIMIT：append-if-missing
 *   语义下已有 LIMIT 原样保留），回报 rowLimitApplied；
 * - 只读事务/引擎只读（BEGIN READ ONLY / SET SESSION / readonly=1 / READ_ONLY）；
 * - 引擎级超时（statement_timeout / max_execution_time / request_timeout /
 *   interrupt timer）；
 * - 取消实现（interrupt / pg_cancel_backend / HTTP abort）；
 * - 连接生命周期（池/专用连接/pinning）。
 * 禁止事项：词法只读断言（编排层 #1 独占）、缓存（#3）、EXPLAIN（#4）、
 * 结果字节/形状（#8/#9）、遥测（#11）——重复即违反 F2.3 exactly-once。
 */
export interface DialectQueryExecutor {
  execute(req: DialectExecutionRequest): Promise<DialectExecutionResult>;
}

/* ------------------------------------------------------------------ *
 * 执行器依赖（RFC §3.2 ExecutorDeps + TASK-108 方言接缝增量）
 * ------------------------------------------------------------------ */

/** 遥测面（RFC 形状逐字；编排层 #11 单点发射的唯一出口） */
export interface ExecutorTelemetry {
  warn(code: string, detail: string): void;
  event(type: string, detail: unknown): void;
}

export interface ExecutorDeps {
  /** manager：source 配置 + 方言客户端访问（EXPLAIN 预检用）+ 生命周期钩子 */
  manager: DatasourceManager;
  /** THE 共享查询缓存实例（F2.4 不变量——永不第二实例） */
  cache: QueryCacheManager<unknown>;
  /** 方言执行层接缝（本卡接口已冻结；真实实现接入归 TASK-109） */
  dialect: DialectQueryExecutor;
  /** EXPLAIN 默认配置（预算等；policy.explain 显式值优先） */
  explainDefaults?: ExplainOptions;
  telemetry: ExecutorTelemetry;
}

/* ------------------------------------------------------------------ *
 * 内部哨兵：watchdog / abort 竞速失败标记（不外泄）
 * ------------------------------------------------------------------ */

class ExecutorWatchdogTimeout {
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
}

class ExecutorAborted {}

const WATCHDOG_ERROR_PREFIX = "安全限制：查询超过进程侧兜底超时";

/* ------------------------------------------------------------------ *
 * 编排层词法断言（§3.3 #1 编排层独占，exactly-once）
 * ------------------------------------------------------------------ */

/**
 * 编排层只读词法断言。含报错归属修正（T0.2 §4.7）：`FOR UPDATE/FOR SHARE`
 * 先于通用 `update` 关键字检测，报 [FOR UPDATE/SHARE] 而非误报 [UPDATE]。
 * sqlGuard 现状行为不动（基线测试持有）；修正收敛在本编排入口，
 * TASK-109 迁移后全链路唯一词法断言面即此处 + 方言层移除词法调用。
 */
function assertReadOnlyAtOrchestration(sql: string): void {
  const clean = sql.trim().replace(/;+$/, "");
  if (/(^|\s)for\s+(update|share)(\s|$)/i.test(clean)) {
    throw new Error("安全限制：检测到禁止的 SQL 指令 [FOR UPDATE/SHARE]");
  }
  assertReadOnlySql(sql);
}

/**
 * F2.4 缓存 key：sourceId + 字面量保留归一化 SQL 哈希 + params 哈希 +
 * policy revision（新增维度）。本卡编码：revision 复合进 paramsHash
 * （queryCache.ts 的 QueryCacheKey 类型本卡不可改）；policy revision 只含
 * 能改变载荷内容的字段（rowLimit/driverFetchLimit），revision 变化使旧 key
 * 自然失效一轮、TTL 内自愈。
 */
export function computeExecutorCacheKey(
  sourceId: string,
  sql: string,
  params: unknown[] | undefined,
  policy: QueryPolicy
): QueryCacheKey {
  const base = computeQueryHashKey(sourceId, sql, params);
  const revision = policyCacheRevision(policy);
  const paramsHash = createHash("sha256")
    .update(`${JSON.stringify(params ?? [])}:${revision}`)
    .digest("hex");
  return { sourceId: base.sourceId, sqlHash: base.sqlHash, paramsHash };
}

/* ------------------------------------------------------------------ *
 * 执行器装配
 * ------------------------------------------------------------------ */

export function createReadOnlyQueryExecutor(deps: ExecutorDeps): ReadOnlyQueryExecutor {
  const telemetry = deps.telemetry;

  return {
    async execute(
      req: QueryRequest,
      policyInput: QueryPolicy
    ): Promise<QueryExecutionReport> {
      const start = Date.now();
      const sql = req.sql.trim();
      const params = Array.isArray(req.params) ? req.params : undefined;

      // ---- 0. policy 解析与校验（编排层独占；模型 args 无策略通道，F2.5）----
      const { policy, overrides } = resolveQueryPolicy(policyInput);
      if (overrides.length > 0) {
        // §3.5：每次 trusted policy override 发遥测事件
        telemetry.event("executor.policy-override", {
          purpose: policy.purpose,
          overrides,
        });
      }

      // ---- 1. source 就绪检查（编排层）----
      const conf = deps.manager.get(req.sourceId);
      if (!conf || conf.enabled === false) {
        telemetry.warn(
          "executor.source-not-ready",
          `数据源 [${req.sourceId}] 未就绪或未启用`
        );
        throw new Error(`数据源 [${req.sourceId}] 未就绪或未启用`);
      }
      const dbType = conf.kind === "db" ? String(conf.dbType ?? "") : "duckdb";
      const caps = dialectCapabilities(dbType);

      // ---- 2. 取消一等语义：入口即断（F2.9）----
      if (req.signal?.aborted) {
        telemetry.event("executor.cancel", {
          purpose: policy.purpose,
          sourceId: req.sourceId,
          dbType,
          phase: "before-execution",
          mechanism: caps?.cancel.mechanism ?? "watchdog-only",
          connectionAfterCancel: caps?.cancel.connectionAfterCancel ?? null,
        });
        return {
          rows: [],
          rowCount: 0,
          durationMs: Date.now() - start,
          cacheHit: false,
          canceled: true,
          rowLimitApplied: "none",
        };
      }

      // ---- 3. 词法只读断言（编排层独占，exactly-once，含归属修正）----
      assertReadOnlyAtOrchestration(sql);

      // ---- 4. 缓存探查（编排层独占；key 含 policy revision，F2.4）----
      const skipCache = policy.cache?.skipCache === true;
      const cacheKey = computeExecutorCacheKey(req.sourceId, sql, params, policy);
      if (!skipCache) {
        const cached = deps.cache.get(cacheKey);
        if (cached) {
          const payload = asRowsPayload(cached.data);
          enforceSerializedByteBudget(
            payload.rows,
            policy.resultBytes?.maxSerializedResultBytes,
            telemetry
          );
          const report: QueryExecutionReport = {
            rows: payload.rows,
            rowCount: payload.rowCount,
            durationMs: Date.now() - start,
            cacheHit: true,
            cachedAt: cached.cachedAt,
            rowLimitApplied: "none",
          };
          telemetry.event("executor.execute", {
            purpose: policy.purpose,
            sourceId: req.sourceId,
            dbType,
            durationMs: report.durationMs,
            cacheHit: true,
            canceled: false,
            rowLimitApplied: report.rowLimitApplied,
            explainMode: policy.explain?.mode ?? "off",
            degradedKeys: [],
            policyOverrides: overrides,
          });
          return report;
        }
      }

      // ---- 5. EXPLAIN 预检（编排层独占；降级 fail-open 可观测，F2.8/C5）----
      // bypass（purpose 授权面见 resolveQueryPolicy 门禁）完全跳过预检；
      // explain 缺省（distinct 默认 off）同样不跑。
      let explainReport: ExplainCostReport | undefined;
      const degraded: QueryDegradation = {};
      const explainMode = policy.explain?.mode;
      if (policy.explain && explainMode !== "bypass") {
        const dialectClient = deps.manager.getDialectClient?.(req.sourceId);
        if (!dialectClient) {
          degraded.explain =
            "EXPLAIN 预检不可用：无可用方言连接（fail-open 放行，仅保留只读与行数封顶保护）";
          telemetry.warn("executor.explain-degraded", degraded.explain);
        } else {
          const options: ExplainOptions = {
            ...deps.explainDefaults,
            ...(policy.explain.maxScanRowsBudget !== undefined
              ? { maxScanRowsBudget: policy.explain.maxScanRowsBudget }
              : {}),
            ...(policy.explain.blockFullTableScan !== undefined
              ? { blockFullTableScan: policy.explain.blockFullTableScan }
              : {}),
          };
          explainReport = await dryRunExplain(
            dialectClient.client,
            dialectClient.dbType,
            sql,
            options,
            params
          );
          if (explainReport.degraded) {
            degraded.explain = explainReport.costWarning;
            telemetry.warn(
              "executor.explain-degraded",
              explainReport.costWarning ?? "EXPLAIN 预检降级放行"
            );
          }
          // enforce 才拦截；estimate-only 结果仅作 advisory 遥测，永不阻断
          if (policy.explain.mode === "enforce") {
            if (!explainReport.isValid) {
              throw new Error(
                explainReport.costWarning ||
                  `SQL 执行计划语法预检失败: ${explainReport.syntaxError}`
              );
            }
            if (explainReport.exceedsBudget) {
              throw new Error(
                explainReport.costWarning ||
                  "SQL 扫描数据行数超过单次查询预算，已触发熔断保护！"
              );
            }
          }
        }
      }

      // ---- 6. 引擎超时能力降级注记（F2.8：登记进 report 而非注释）----
      if (caps && caps.statementTimeout.supported === false) {
        degraded.engineTimeout =
          caps.statementTimeout.note ??
          "引擎级超时不支持，进程侧 watchdog 兜底";
      } else if (!caps) {
        degraded.engineTimeout =
          "未知方言无能力登记（supportsAbort/超时未知），进程侧 watchdog 兜底";
      }

      // ---- 7. 方言执行（§3.3 方言层独占项；编排层竞速裁决 watchdog/abort）----
      const dialectReq: DialectExecutionRequest = {
        dbType,
        sql,
        params,
        signal: req.signal,
        rowLimit: policy.rowLimit ? { ...policy.rowLimit } : null,
        driverFetchLimit: policy.resultBytes?.driverFetchLimit,
        statementTimeoutMs: policy.statementTimeoutMs,
      };

      const work = deps.dialect.execute(dialectReq);
      let onAbort: (() => void) | undefined;
      let abortPromise: Promise<never> | undefined;
      if (req.signal) {
        abortPromise = new Promise<never>((_, reject) => {
          onAbort = () => reject(new ExecutorAborted());
          req.signal!.addEventListener("abort", onAbort, { once: true });
        });
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timeoutPromise: Promise<never> | undefined;
      if (policy.statementTimeoutMs !== undefined) {
        timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new ExecutorWatchdogTimeout(policy.statementTimeoutMs!)),
            policy.statementTimeoutMs
          );
        });
      }

      let result: DialectExecutionResult;
      try {
        result = await Promise.race([
          work,
          ...(abortPromise ? [abortPromise] : []),
          ...(timeoutPromise ? [timeoutPromise] : []),
        ]);
      } catch (err) {
        if (err instanceof ExecutorAborted) {
          // ---- 取消裁决（编排层独占 #7）：连接处置按登记表决策并遥测单点发射
          telemetry.event("executor.cancel", {
            purpose: policy.purpose,
            sourceId: req.sourceId,
            dbType,
            phase: "during-execution",
            mechanism: caps?.cancel.mechanism ?? "watchdog-only",
            connectionAfterCancel: caps?.cancel.connectionAfterCancel ?? null,
          });
          return {
            rows: [],
            rowCount: 0,
            durationMs: Date.now() - start,
            cacheHit: false,
            canceled: true,
            rowLimitApplied: "none",
          };
        }
        if (err instanceof ExecutorWatchdogTimeout) {
          // ---- 进程侧兜底 watchdog（编排层独占 #6）；无取消能力方言靠它收口
          telemetry.warn(
            "executor.watchdog-timeout",
            `purpose=${policy.purpose} source=${req.sourceId} dbType=${dbType} ` +
              `超过 ${err.ms}ms 进程侧兜底超时（引擎级登记：${caps?.statementTimeout.variable ?? "无"}）`
          );
          throw new Error(
            `${WATCHDOG_ERROR_PREFIX}（${err.ms}ms），已中止等待结果；` +
              `请收窄查询范围或补充过滤条件`
          );
        }
        throw err;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (req.signal && onAbort) {
          req.signal.removeEventListener("abort", onAbort);
        }
      }

      // 竞速获胜但 abort 已触发（字节检查/回写窗口内取消）→ 同取消语义收口
      if (req.signal?.aborted) {
        telemetry.event("executor.cancel", {
          purpose: policy.purpose,
          sourceId: req.sourceId,
          dbType,
          phase: "post-execution",
          mechanism: caps?.cancel.mechanism ?? "watchdog-only",
          connectionAfterCancel: caps?.cancel.connectionAfterCancel ?? null,
        });
        return {
          rows: [],
          rowCount: 0,
          durationMs: Date.now() - start,
          cacheHit: false,
          canceled: true,
          rowLimitApplied: "none",
        };
      }

      // ---- 8. 结果归一/形状（编排层独占 #9）----
      const rows = Array.isArray(result.rows) ? result.rows : [];
      const rowCount =
        typeof result.rowCount === "number" ? result.rowCount : rows.length;
      const rowLimitApplied = result.rowLimitApplied;

      // ---- 9. 结果字节预算（编排层独占 #8：序列化上限强制，F2.6）----
      // 超限结果不回写缓存（避免缓存不可返回的载荷）；缓存命中路径同上限不变式。
      enforceSerializedByteBudget(
        rows,
        policy.resultBytes?.maxSerializedResultBytes,
        telemetry
      );

      // ---- 10. 缓存回写（编排层独占 #3；payload 与 QueryGateway 同形状）----
      if (!skipCache) {
        deps.cache.set(cacheKey, { rows, rowCount }, policy.cache?.ttlMs);
      }

      // ---- 11. 遥测单点发射（编排层独占 #11）----
      const degradedKeys = Object.keys(degraded) as (keyof QueryDegradation)[];
      const report: QueryExecutionReport = {
        rows,
        rowCount,
        durationMs: Date.now() - start,
        cacheHit: false,
        explainReport,
        degraded: degradedKeys.length > 0 ? degraded : undefined,
        canceled: false,
        rowLimitApplied,
      };
      telemetry.event("executor.execute", {
        purpose: policy.purpose,
        sourceId: req.sourceId,
        dbType,
        durationMs: report.durationMs,
        cacheHit: false,
        canceled: false,
        rowLimitApplied,
        explainMode: policy.explain?.mode ?? "off",
        degradedKeys,
        policyOverrides: overrides,
      });
      return report;
    },
  };
}

/* ------------------------------------------------------------------ *
 * 内部工具
 * ------------------------------------------------------------------ */

/** 缓存载荷与 QueryGateway 同形状（{rows, rowCount}），宽容解析 */
function asRowsPayload(data: unknown): {
  rows: Record<string, unknown>[];
  rowCount: number;
} {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const rec = data as { rows?: unknown; rowCount?: unknown };
    if (Array.isArray(rec.rows)) {
      return {
        rows: rec.rows as Record<string, unknown>[],
        rowCount:
          typeof rec.rowCount === "number" ? rec.rowCount : rec.rows.length,
      };
    }
  }
  if (Array.isArray(data)) {
    return { rows: data as Record<string, unknown>[], rowCount: data.length };
  }
  return { rows: [], rowCount: 0 };
}

/**
 * F2.6 第二层：maxSerializedResultBytes 序列化上限强制（gateway/HTTP 消费面），
 * 堵 T0.2 §4.6「直返全量」缺口。超限即拒（错误信息含两侧字节数）；
 * ai 32KB 信封属 LLM 适配层，与本层互斥（F2.6 三层分名）。
 */
function enforceSerializedByteBudget(
  rows: Record<string, unknown>[],
  cap: number | undefined,
  telemetry: ExecutorTelemetry
): void {
  if (cap === undefined) return;
  const bytes = Buffer.byteLength(JSON.stringify(rows), "utf8");
  if (bytes > cap) {
    telemetry.warn(
      "executor.result-bytes-exceeded",
      `序列化 ${bytes} 字节超过 maxSerializedResultBytes=${cap}`
    );
    throw new Error(
      `安全限制：查询结果序列化后 ${bytes} 字节，超过 maxSerializedResultBytes ` +
        `上限（${cap} 字节）；请收窄查询的列/行范围后再试`
    );
  }
}
