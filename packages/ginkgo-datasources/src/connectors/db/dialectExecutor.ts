/**
 * 方言执行层实现（TASK-109 迁移产物；RFC T0.6 §3.3 方言层独占项的全部承载面）。
 *
 * 职责边界（F2.3 双层 exactly-once——方言层独占项，逐条对表）：
 * - #2 SQL 归一 + 行上限包裹：trim/去尾分号 + append-if-missing 追加
 *   （enforce-max 包裹合法性未定案 Q2.1，方言 supportsEnforceRowWrap 一律 false，
 *   请求携带 enforce-max 时直接拒绝）；
 * - #5/#6/#7/#10 的 per-dialect 落地委托给 `DbDialect.readOnlyQuery(client, sql,
 *   params, opts)`：只读事务/引擎只读打开模式、引擎级超时（statement_timeout /
 *   max_execution_time / request_timeout / interrupt timer）、driver 取消
 *   （pg server-cancel / ch http-abort / duckdb driver-interrupt）、连接生命周期。
 *
 * 禁止事项（重复即违反 F2.3 exactly-once）：
 * - 词法只读断言（编排层 #1 独占——编排层已断言过的 SQL 到达本层时**不再调用**
 *   assertReadOnlySql/guardReadOnlySql，仅做归一与包裹）；
 * - 缓存（#3）、EXPLAIN 预检（#4）、结果字节/形状（#8/#9）、遥测（#11）。
 *
 * 装配方式：`DialectExecutionRequest` 只携带 dbType（不携带 sourceId/client），
 * 因此方言执行器按「source 绑定闭包」装配——调用方（manager）为每个 source 创建
 * 一个方言执行器，resolve 闭包在每次执行时惰性解析该 source 的 dialect + client
 * （连接重连/换配置后自然取新客户端）。
 */

import { enforceRowLimit } from "./sqlGuard";
import {
  DIALECTS,
  type DbDialect,
  type DbDialectClient,
  type DialectReadOnlyOptions,
} from "./dialect";
import { duckdbDialect } from "./duckdbDialect";
import type {
  DialectExecutionRequest,
  DialectExecutionResult,
  DialectQueryExecutor,
} from "../../gateway/executor";

/** resolve 闭包产出的执行源：方言实现 + 已建立的方言客户端 */
export interface ResolvedDialectExecutionSource {
  dialect: DbDialect;
  client: DbDialectClient;
}

/**
 * source 绑定的解析闭包（每次执行调用一次）。
 * 实现方应保证：惰性连接（未连接则先建立）、客户端缺失时抛可操作错误。
 */
export type ResolveDialectExecutionSource = () => Promise<ResolvedDialectExecutionSource>;

/**
 * 装配某个 source 的方言执行器。
 * 编排层（ReadOnlyQueryExecutor）已完成的防护到达本层后**只**剩：
 * 归一 → 行包裹 → per-dialect 只读/超时/取消执行。
 */
export function createDialectQueryExecutor(
  resolve: ResolveDialectExecutionSource
): DialectQueryExecutor {
  return {
    async execute(req: DialectExecutionRequest): Promise<DialectExecutionResult> {
      const { dialect, client } = await resolve();

      // ---- SQL 归一（方言层独占 #2；编排层已词法断言，本层禁止重复断言）----
      const clean = req.sql.trim().replace(/;+$/, "");

      // ---- 行上限包裹（append-if-missing 是唯一启用语义，Q2.1）----
      let finalSql = clean;
      let rowLimitApplied: "none" | "appended" = "none";
      if (req.rowLimit) {
        if (req.rowLimit.semantics === "enforce-max") {
          throw new Error(
            "enforce-max 行包裹语义未定案（RFC Q2.1）：各方言 supportsEnforceRowWrap " +
              "定案前一律 false，当前仅支持 append-if-missing"
          );
        }
        const wrapped = enforceRowLimit(clean, req.rowLimit.maxRows);
        if (wrapped !== clean) {
          finalSql = wrapped;
          rowLimitApplied = "appended";
        }
      }

      const opts: DialectReadOnlyOptions = {};
      if (req.statementTimeoutMs !== undefined) {
        opts.statementTimeoutMs = req.statementTimeoutMs;
      }
      if (req.signal) {
        opts.signal = req.signal;
      }

      const result = await dialect.readOnlyQuery(client, finalSql, req.params, opts);
      return { ...result, rowLimitApplied };
    },
  };
}

/**
 * 按 dbType 查方言实现（file 源 = duckdb）。
 * 供 manager 装配 resolve 闭包使用；未知方言返回 undefined（调用方给可操作错误）。
 */
export function dialectForDbType(dbType: string): DbDialect | undefined {
  if (dbType === "duckdb") return duckdbDialect;
  return (DIALECTS as Record<string, DbDialect | undefined>)[dbType];
}
