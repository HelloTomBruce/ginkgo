/**
 * QueryPolicy 与方言执行能力登记表（RFC T0.6 §3 契约二 · 冻结点 F2.2/F2.5/F2.6/F2.9/F2.10）。
 *
 * 归属：datasources L2 运行时实现契约，不进 app-sdk（F2.10）。
 * 本文件是 policy 解析与登记的纯声明层：类型 + purpose 默认表 + 方言能力登记 +
 * 解析/校验纯函数；零副作用、零 IO。
 *
 * 注意：RFC §1.1 归属表曾把本文件写作 `src/gateway/queryPolicy.ts`（子出口
 * `./gateway/policy`），TASK-108 落地按子出口路径定为 `src/gateway/policy.ts`，
 * 子出口名与 RFC 逐字一致。`DialectExecutionCapabilities` 同理：RFC 允许
 * 「sqlGuard.ts 或 dialect.ts re-export，实现期定」——按 TASK-108 边界落在本文件，
 * TASK-109 迁移方言文件时经 dialect.ts re-export 供给方言实现消费。
 *
 * 对冻结点的任何偏离须先改 RFC（走 ADR），禁止字符串旁路。
 */

import { createHash } from "node:crypto";
import type { DbDialect } from "../connectors/db/dialect";

/** 五方言联合类型（duckdb 仅供 file 连接器内部使用，不进用户配置注册表） */
export type DbDialectType = DbDialect["dbType"];

/**
 * 查询用途——冻结五值枚举（F2.2）。每条 SQL 执行入口必须声明恰好一个；
 * 新增值须先改 RFC（§3.2/Q1.3），禁止字符串旁路。
 */
export type QueryPurpose =
  | "agent-query" // 模型经 agent 工具绑定发起的查询
  | "gateway-query" // QueryGateway.executeQuery（HTTP/REST 消费方）
  | "schema-profile" // Schema Card 探针（逐表聚合 / topValues）
  | "sample" // 表样本行（describe table resource）
  | "distinct"; // 筛选器 distinct 选项

/**
 * 行上限语义——显式选择，永不隐含：
 * - "append-if-missing"：语句无 LIMIT 时追加 `LIMIT n`；已有（可能很大的）LIMIT
 *   原样保留。现状基线语义（sqlGuard.enforceRowLimit）。
 * - "enforce-max"：以包裹子查询强制保证上限——合法性 per-dialect 未定
 *   （强制开放问题 Q2.1），方言登记 `supportsEnforceRowWrap` 定案前一律 false，
 *   即 append-if-missing 是唯一启用语义。
 */
export type RowLimitSemantics = "append-if-missing" | "enforce-max";

export interface ExplainPolicy {
  /**
   * enforce: 执行 dry-run EXPLAIN 并采纳预算裁决（熔断/拦截）；
   * bypass:  完全跳过预检（仅受信内部形状可用，按 purpose 授权——§3.5，
   *          初版仅 purpose ∈ {sample, schema-profile}）；
   * estimate-only: 执行 EXPLAIN 但结果仅作 advisory 遥测，永不拦截
   *          （schema-profile 聚合——LIMIT 管不住聚合扫描成本，Q2.1 关联）。
   */
  mode: "enforce" | "bypass" | "estimate-only";
  /** 单次查询最大预估扫描行数预算；缺省 1_000_000（explainGuard.ts 默认） */
  maxScanRowsBudget?: number;
  /** 是否对全表扫描强制熔断（默认 true；预算一半以下仅告警不拦截） */
  blockFullTableScan?: boolean;
}

/**
 * 结果字节三层预算——命名冻结（F2.6）。三者职责互斥：
 * 1. driverFetchLimit  —— driver 取回上限（物化之前，per-dialect 支持不一）；
 * 2. maxSerializedResultBytes —— executor 序列化上限（gateway/HTTP 消费面）；
 * 3. ai 32KB 信封       —— adapters/ai.ts 专属（env LLM_TOOL_OUTPUT_MAX_BYTES），
 *    是模型上下文保护而非 DB 资源保护，**永不进 executor policy**。
 */
export interface ResultBytesBudget {
  /** driver 级取回上限（物化前；执行器经方言请求参数下达，per-dialect 支持不一） */
  driverFetchLimit?: { maxRows?: number; maxBytes?: number };
  /** executor 结果序列化上限（gateway/HTTP 消费面强制） */
  maxSerializedResultBytes?: number;
}

/**
 * 缓存语义——仅服务端 policy，**永不模型可见**（F2.5/§3.5）。
 * skipCache/ttlMs 与失效语义（sourceId 前缀清除）无关；失效单 owner 是
 * manager 配置写面（F2.7——upsert 缺口归 TASK-109 修复）。
 */
export interface QueryCacheSemantics {
  /** 跳过结果集缓存强制直连（默认 false） */
  skipCache?: boolean;
  /** 缓存 TTL 毫秒；缺省用共享缓存管理器默认（15min） */
  ttlMs?: number;
}

export interface QueryPolicy {
  /** 字面量 true——执行器在类型与运行时双层拒绝任何非只读 policy */
  readOnly: true;
  purpose: QueryPurpose;
  /**
   * 引擎级语句超时 hint（毫秒）；进程侧兜底 watchdog 由执行器持有
   * （RFC §3.3 #6：编排层独占 Promise.race，摆脱引擎变量名/版本差异）。
   * 数值为 RFC §3.7 初值，属 Q2.6「形状不变、数值可调」。
   */
  statementTimeoutMs?: number;
  /** 行上限：编排层只决定 semantics/maxRows，包裹执行归方言层（§3.3 #2） */
  rowLimit?: { semantics: RowLimitSemantics; maxRows: number };
  explain?: ExplainPolicy;
  resultBytes?: ResultBytesBudget;
  cache?: QueryCacheSemantics;
}

/**
 * F2.5/§3.5 模型 args 白名单：模型可见入参**仅 {sql, params}**。
 * skipCache/bypassExplain/cacheTtlMs 及任何策略字段永不进模型 schema；
 * executor 拒绝从模型 args 合并任何策略字段（C2 contract test 双向锁定）。
 * TASK-109 装配 dbTools 模型 schema 时以 MODEL_QUERY_ARG_KEYS 为唯一事实。
 */
export const MODEL_QUERY_ARG_KEYS = ["sql", "params"] as const;
export interface ModelQueryArgs {
  sql: string;
  params?: unknown[];
}

/**
 * policy 校验/解析错误。code 取值：
 * - "policy-invalid"：形状/枚举/数值非法（readOnly 非 true、未知 purpose、负数等）；
 * - "bypass-not-authorized"：explain.mode="bypass" 用于未授权 purpose（§3.5：
 *   初版仅 sample / schema-profile）。
 */
export class QueryPolicyError extends Error {
  readonly code: "policy-invalid" | "bypass-not-authorized";
  constructor(
    code: "policy-invalid" | "bypass-not-authorized",
    message: string
  ) {
    super(message);
    this.name = "QueryPolicyError";
    this.code = code;
  }
}

const PURPOSES: readonly QueryPurpose[] = [
  "agent-query",
  "gateway-query",
  "schema-profile",
  "sample",
  "distinct",
];

/** F2.8：估算预算而非硬扫描保证；数值走 explainDefaults/explainGuard 默认 */
const EXPLAIN_ENFORCE: ExplainPolicy = { mode: "enforce" };
const EXPLAIN_ESTIMATE_ONLY: ExplainPolicy = { mode: "estimate-only" };
const EXPLAIN_BYPASS: ExplainPolicy = { mode: "bypass" };

/**
 * purpose 默认 policy 表（RFC §3.7 初值冻结；数值属 Q2.6「实施期待定参数」
 * 可调，调整不改形状）。逐列对应：
 * - agent-query：append-if-missing 200（现状语义保持）/ enforce / on（共享实例）/
 *   引擎 5s + 进程兜底 / driverFetchLimit + 序列化上限启用；
 * - gateway-query：append-if-missing 200 / enforce / on / 同上 /
 *   maxSerializedResultBytes 强制（新增防护，堵「直返全量」缺口）；
 * - schema-profile：行控不适用聚合（scan budget 代替——estimate-only）/
 *   cache off（probe 天然无需查询缓存）/ per-query 5s（probe 级 wall-clock 与
 *   查询数上限归 card 层 O7）/ 序列化上限 64KB（数值对齐单卡快照防线；
 *   卡级 64KB 防线仍在 card 层，两层互不替代）；
 * - sample：调用方显式 LIMIT 3（append-if-missing 3 = 显式 LIMIT 保留、
 *   缺失时兜底收紧）/ bypass（现状 bypassExplain:true 平移）/ on / 引擎 5s；
 * - distinct：调用方显式 LIMIT 201 哨兵（前端 truncated 退化依赖，C7）/
 *   explain off（缺省不发 EXPLAIN；estimate-only 升级待 Q2.4 同批联审）/
 *   cache off——专用 5min TTL 缓存现居调用方模块缓存，并入共享实例待 Q2.4
 *   定案（缓存污染 conformance）；values 封顶 200 由哨兵 LIMIT 承载，不设字节层。
 */
export const PURPOSE_DEFAULT_POLICIES: Record<QueryPurpose, QueryPolicy> =
  deepFreeze({
    "agent-query": {
      readOnly: true,
      purpose: "agent-query",
      statementTimeoutMs: 5_000,
      rowLimit: { semantics: "append-if-missing", maxRows: 200 },
      explain: EXPLAIN_ENFORCE,
      resultBytes: {
        driverFetchLimit: { maxRows: 10_000 },
        maxSerializedResultBytes: 1_048_576,
      },
      cache: { skipCache: false },
    },
    "gateway-query": {
      readOnly: true,
      purpose: "gateway-query",
      statementTimeoutMs: 5_000,
      rowLimit: { semantics: "append-if-missing", maxRows: 200 },
      explain: EXPLAIN_ENFORCE,
      resultBytes: { maxSerializedResultBytes: 1_048_576 },
      cache: { skipCache: false },
    },
    "schema-profile": {
      readOnly: true,
      purpose: "schema-profile",
      statementTimeoutMs: 5_000,
      // 行控不适用聚合（LIMIT 管不住扫描成本，Q2.1 关联）；成本约束由
      // estimate-only EXPLAIN + probe 层 wall-clock/查询数上限（O7）承担。
      rowLimit: undefined,
      explain: EXPLAIN_ESTIMATE_ONLY,
      resultBytes: { maxSerializedResultBytes: 65_536 },
      cache: { skipCache: true },
    },
    sample: {
      readOnly: true,
      purpose: "sample",
      statementTimeoutMs: 5_000,
      // 调用方显式 LIMIT 3 保留（C7）；无 LIMIT 时兜底收紧到 3。
      rowLimit: { semantics: "append-if-missing", maxRows: 3 },
      explain: EXPLAIN_BYPASS,
      resultBytes: undefined,
      cache: { skipCache: false },
    },
    distinct: {
      readOnly: true,
      purpose: "distinct",
      statementTimeoutMs: 5_000,
      // 显式 LIMIT 201 哨兵语义保持（C7）；>200 即 truncated。
      rowLimit: { semantics: "append-if-missing", maxRows: 201 },
      // explain off（estimate 可选升级待 Q2.4 同批定案）。
      explain: undefined,
      resultBytes: undefined,
      // 专用 5min TTL 缓存现居调用方模块缓存；executor 侧跳过共享实例，
      // 避免污染 agent-query 命中率（Q2.4 缓存污染 conformance 定去留）。
      cache: { skipCache: true },
    },
  });

/** 取 purpose 默认 policy 的深冻结副本（调用方可安全持有/比对） */
export function defaultPolicyFor(purpose: QueryPurpose): QueryPolicy {
  return deepFreeze(
    structuredClone(PURPOSE_DEFAULT_POLICIES[purpose])
  ) as QueryPolicy;
}

/** explain.mode="bypass" 的 purpose 授权面（§3.5 初版；扩展须改 RFC） */
const BYPASS_ALLOWED_PURPOSES: readonly QueryPurpose[] = [
  "sample",
  "schema-profile",
];

export interface ResolvedQueryPolicy {
  /** 解析完成的完整 policy（默认表回填 + 深冻结） */
  policy: QueryPolicy;
  /** 显式偏离 purpose 默认的 leaf 路径（如 "explain.mode"），供遥测审计 */
  overrides: string[];
}

/**
 * policy 解析与校验（编排层 policy 校验步骤的唯一事实源）：
 * 1. readOnly 必须是字面量 true（运行时守卫，防 `as` 绕过类型层）；
 * 2. purpose 必须 ∈ 冻结五值（F2.2）；
 * 3. 数值合法性（超时/行上限/字节上限须为正数）；
 * 4. 以 purpose 默认表回填缺省字段，显式声明逐 leaf 覆盖并记录 overrides；
 * 5. explain.mode="bypass" 按 purpose 授权门禁（§3.5），越权即拒。
 *
 * 模型 args 永远到不了这里：QueryRequest 类型上不含任何策略字段（F2.5），
 * executor 也不从 args 合并策略（C2）。
 */
export function resolveQueryPolicy(input: QueryPolicy): ResolvedQueryPolicy {
  if (input.readOnly !== true) {
    throw new QueryPolicyError(
      "policy-invalid",
      "QueryPolicy.readOnly 必须为字面量 true：执行器拒绝任何非只读 policy"
    );
  }
  if (!PURPOSES.includes(input.purpose)) {
    throw new QueryPolicyError(
      "policy-invalid",
      `未知 QueryPurpose: ${String(input.purpose)}（冻结五值之外，禁止字符串旁路）`
    );
  }
  if (
    input.statementTimeoutMs !== undefined &&
    (!Number.isFinite(input.statementTimeoutMs) || input.statementTimeoutMs <= 0)
  ) {
    throw new QueryPolicyError(
      "policy-invalid",
      `statementTimeoutMs 必须为正数，收到 ${String(input.statementTimeoutMs)}`
    );
  }
  if (
    input.rowLimit !== undefined &&
    (!Number.isInteger(input.rowLimit.maxRows) || input.rowLimit.maxRows <= 0)
  ) {
    throw new QueryPolicyError(
      "policy-invalid",
      `rowLimit.maxRows 必须为正整数，收到 ${String(input.rowLimit.maxRows)}`
    );
  }
  if (
    input.resultBytes?.maxSerializedResultBytes !== undefined &&
    input.resultBytes.maxSerializedResultBytes <= 0
  ) {
    throw new QueryPolicyError(
      "policy-invalid",
      "resultBytes.maxSerializedResultBytes 必须为正数"
    );
  }

  const def = PURPOSE_DEFAULT_POLICIES[input.purpose];
  const overrides: string[] = [];
  const note = (path: string, explicit: unknown, base: unknown): void => {
    if (explicit !== undefined && !deepEqual(explicit, base)) {
      overrides.push(path);
    }
  };

  const policy: QueryPolicy = {
    readOnly: true,
    purpose: input.purpose,
    statementTimeoutMs: input.statementTimeoutMs ?? def.statementTimeoutMs,
    rowLimit: input.rowLimit
      ? {
          semantics:
            input.rowLimit.semantics ?? def.rowLimit?.semantics ?? "append-if-missing",
          maxRows: input.rowLimit.maxRows ?? def.rowLimit?.maxRows ?? 200,
        }
      : def.rowLimit,
    explain: input.explain
      ? {
          mode: input.explain.mode ?? def.explain?.mode ?? "enforce",
          maxScanRowsBudget:
            input.explain.maxScanRowsBudget ?? def.explain?.maxScanRowsBudget,
          blockFullTableScan:
            input.explain.blockFullTableScan ?? def.explain?.blockFullTableScan,
        }
      : def.explain,
    resultBytes: input.resultBytes
      ? {
          driverFetchLimit:
            input.resultBytes.driverFetchLimit ??
            def.resultBytes?.driverFetchLimit,
          maxSerializedResultBytes:
            input.resultBytes.maxSerializedResultBytes ??
            def.resultBytes?.maxSerializedResultBytes,
        }
      : def.resultBytes,
    cache: input.cache
      ? {
          skipCache: input.cache.skipCache ?? def.cache?.skipCache ?? false,
          ttlMs: input.cache.ttlMs ?? def.cache?.ttlMs,
        }
      : def.cache,
  };

  note("statementTimeoutMs", input.statementTimeoutMs, def.statementTimeoutMs);
  note("rowLimit", input.rowLimit, def.rowLimit);
  if (input.explain !== undefined) {
    note("explain.mode", input.explain.mode, def.explain?.mode);
    note(
      "explain.maxScanRowsBudget",
      input.explain.maxScanRowsBudget,
      def.explain?.maxScanRowsBudget
    );
    note(
      "explain.blockFullTableScan",
      input.explain.blockFullTableScan,
      def.explain?.blockFullTableScan
    );
  }
  if (input.resultBytes !== undefined) {
    note(
      "resultBytes.driverFetchLimit",
      input.resultBytes.driverFetchLimit,
      def.resultBytes?.driverFetchLimit
    );
    note(
      "resultBytes.maxSerializedResultBytes",
      input.resultBytes.maxSerializedResultBytes,
      def.resultBytes?.maxSerializedResultBytes
    );
  }
  if (input.cache !== undefined) {
    note("cache.skipCache", input.cache.skipCache, def.cache?.skipCache);
    note("cache.ttlMs", input.cache.ttlMs, def.cache?.ttlMs);
  }

  if (
    policy.explain?.mode === "bypass" &&
    !BYPASS_ALLOWED_PURPOSES.includes(policy.purpose)
  ) {
    throw new QueryPolicyError(
      "bypass-not-authorized",
      `explain.mode="bypass" 未授权用于 purpose=${policy.purpose}（§3.5 初版仅 ${BYPASS_ALLOWED_PURPOSES.join("/")}）`
    );
  }

  return { policy: deepFreeze(policy) as QueryPolicy, overrides };
}

/**
 * 缓存 key 的 policy revision 维度（F2.4 新增维度）。
 * 只纳入**能改变缓存载荷内容**的 policy 字段：rowLimit（行包裹决策）与
 * driverFetchLimit（driver 取回上限）。statementTimeout/explain/cache.ttlMs
 * 等只影响门禁与时效、不改变结果内容，不参与 revision——避免无谓的 key 翻动。
 * revision 变化使旧 key 自然失效一轮（TTL 15min 内自愈）。
 */
export function policyCacheRevision(policy: QueryPolicy): string {
  const payload = JSON.stringify({
    rowLimit: policy.rowLimit ?? null,
    driverFetchLimit: policy.resultBytes?.driverFetchLimit ?? null,
  });
  return createHash("sha256").update(payload).digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== "object") return false;
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    deepEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k]
    )
  );
}

/* ------------------------------------------------------------------ *
 * DialectExecutionCapabilities —— per-dialect 执行能力登记表
 * （RFC §3.2 结构冻结 / §3.6 初值按 T0.2 预填，Phase 2 实测后修正）
 * ------------------------------------------------------------------ */

export interface DialectExecutionCapabilities {
  cancel: {
    /** 在飞查询是否可被中止 */
    supportsAbort: boolean;
    mechanism:
      | "engine-timeout-only" // 仅超时变量，无取消 API（mysql）
      | "driver-interrupt" // 驱动侧中断（duckdb）
      | "server-cancel" // pg_cancel_backend 族（仅执行器内部通道可用）
      | "http-abort" // HTTP 请求 abort（clickhouse）
      | "none"; // sqlite 现状
    /** 用户发起的取消能否真正到达引擎（提供用户取消 API 后再置 true） */
    userCancelPath: boolean;
    /** 取消后的连接处置（T0.2：interrupt 后状态未验证的取保守值并在 note 说明） */
    connectionAfterCancel: "discard" | "reset" | "reuse";
  };
  explain: {
    /** 方言 EXPLAIN 变体（镜像 explainGuard.ts 变体表，双方须同步演化） */
    variant: string;
    /** EXPLAIN 是优化器统计的估算——永不构成扫描保证（F2.8） */
    precision: "estimated" | "none";
    supported: boolean;
  };
  /** enforce-max 包裹合法性——Q2.1 定案前一律 false（append-if-missing 唯一启用） */
  supportsEnforceRowWrap: boolean;
  /** 引擎级超时登记（MariaDB 变量失配落在 note，不落在注释） */
  statementTimeout: { supported: boolean; variable?: string; note?: string };
}

/**
 * 五方言初值（RFC §3.6 表逐字预填，依据 T0.2 §2 逐行核对）：
 *
 * - postgres：executor 内部可 abort（pg_cancel_backend 被词法黑名单挡在用户
 *   SQL 层，执行器内部通道可用）；用户取消 API 落地前 userCancelPath=false；
 *   事务中止后新事务 → reset。
 * - mysql：暂不支持 abort（engine-timeout-only）；connection affinity
 *   **待真实驱动验证**（Q2.2 门控集成测试，验证前不得声明方言一致；
 *   MariaDB 变量失配登记于 statementTimeout.note）。connectionAfterCancel
 *   取 reuse 占位——无主动取消路径，该字段不可达。
 * - sqlite：零超时、无取消（进程侧 watchdog 兜底为主，Q2.3；TASK-111 实测：
 *   watchdog 无法抢占 node:sqlite 同步执行面，见 statementTimeout.note）。
 * - clickhouse：HTTP abort（request_timeout + AbortSignal 透传）→ reuse；
 *   EXPLAIN ESTIMATE 版本兼容未证实（T0.2 假设 3），依赖 fail-open 降级兜底。
 * - duckdb：driver-interrupt（setTimeout→interrupt）；TASK-111 实测（conformance
 *   矩阵 7）：在飞 interrupt 立即中止查询（Interrupted!），中断后同一连接仍可复用
 *   → connectionAfterCancel 由保守 discard 修正为 reuse（Q2.5 已实测澄清）。
 */
export const DIALECT_EXECUTION_CAPABILITIES: Record<
  DbDialectType,
  DialectExecutionCapabilities
> = deepFreeze({
  postgres: {
    cancel: {
      supportsAbort: true,
      mechanism: "server-cancel",
      userCancelPath: false,
      connectionAfterCancel: "reset",
    },
    explain: { variant: "EXPLAIN (FORMAT JSON)", precision: "estimated", supported: true },
    supportsEnforceRowWrap: false,
    statementTimeout: {
      supported: true,
      variable: "statement_timeout",
      note: "SET LOCAL statement_timeout='5s'（只读事务内、专用连接生效）",
    },
  },
  mysql: {
    cancel: {
      supportsAbort: false,
      mechanism: "engine-timeout-only",
      userCancelPath: false,
      connectionAfterCancel: "reuse",
    },
    explain: { variant: "EXPLAIN FORMAT=JSON", precision: "estimated", supported: true },
    supportsEnforceRowWrap: false,
    statementTimeout: {
      supported: true,
      variable: "max_execution_time",
      note:
        "仅对 SELECT 生效（MySQL 5.7+）；MariaDB 对应 max_statement_time，" +
        "变量失配未适配、超时保护在 MariaDB 上静默失效（T0.2 假设 4）。" +
        "connection affinity（pool.query 逐条下发是否同物理连接）待真实驱动验证（Q2.2），" +
        "验证前不得声明方言一致。connectionAfterCancel=reuse 为占位：无主动取消路径，字段不可达。",
    },
  },
  sqlite: {
    cancel: {
      supportsAbort: false,
      mechanism: "none",
      userCancelPath: false,
      connectionAfterCancel: "reuse",
    },
    // EXPLAIN QUERY PLAN 无行数估算（仅扫描形态检测）→ precision "none"
    explain: { variant: "EXPLAIN QUERY PLAN", precision: "none", supported: true },
    supportsEnforceRowWrap: false,
    statementTimeout: {
      supported: false,
      note:
        "node:sqlite 零超时现状；进程侧 watchdog（Promise.race）无法抢占同步执行面内" +
        "的运行中语句（TASK-111 conformance 矩阵 8 实测：查询耗时超过超时值仍成功完成）——" +
        "watchdog 仅能约束未决 async，长查询硬防线缺失（Q2.3 待 worker/vm 隔离方案）",
    },
  },
  clickhouse: {
    cancel: {
      supportsAbort: true,
      mechanism: "http-abort",
      userCancelPath: true,
      connectionAfterCancel: "reuse",
    },
    explain: { variant: "EXPLAIN ESTIMATE", precision: "estimated", supported: true },
    supportsEnforceRowWrap: false,
    statementTimeout: {
      supported: true,
      variable: "request_timeout",
      note: "HTTP 客户端 request_timeout 10s（连接参数，非 SQL 变量）",
    },
  },
  duckdb: {
    cancel: {
      supportsAbort: true,
      mechanism: "driver-interrupt",
      userCancelPath: true,
      // TASK-111 实测修正（Q2.5 澄清）：在飞 interrupt 立即中止当前查询，
      // 中断后同一连接 SELECT 正常返回 → 从保守 discard 修正为 reuse。
      connectionAfterCancel: "reuse",
    },
    explain: { variant: "EXPLAIN", precision: "estimated", supported: true },
    supportsEnforceRowWrap: false,
    statementTimeout: {
      supported: true,
      note:
        "setTimeout(5s) → connection.interrupt()（驱动级定时器）；TASK-111 实测：" +
        "在飞 interrupt 立即中止查询（Interrupted!），启动前 interrupt 为 no-op（须在飞触发）",
    },
  },
});

/** 按方言类型查能力登记；未知方言返回 undefined（执行器回落进程侧 watchdog） */
export function dialectCapabilities(
  dbType: string
): DialectExecutionCapabilities | undefined {
  if ((Object.keys(DIALECT_EXECUTION_CAPABILITIES) as string[]).includes(dbType)) {
    return DIALECT_EXECUTION_CAPABILITIES[dbType as DbDialectType];
  }
  return undefined;
}
