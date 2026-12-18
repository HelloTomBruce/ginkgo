/**
 * 平台设施装配（env 解析 + 注入优先）——自 handler.ts 物理迁出
 * （docs/package-structure-remediation-plan.md P2-⑦）。
 * env 解析集中在工厂层；hub 只接收 TaskStore 接口，defaultStreamHub 永远保持内存缺省。
 */
import {
  defaultStreamHub,
  FileTaskStore,
  RedisTaskStore,
  DEFAULT_QUOTA_WINDOW_MS,
  InMemoryCostLedger,
  ModelPricingTable,
  defaultModelCatalog,
  SessionStreamHub,
  type TaskStore,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import { createAdmissionGate } from "./admission";
import { buildGenericSummaryPrompt } from "./context";
import type { AnalyzeHandlerOptions } from "./contracts";

/**
 * env → TaskStore（显式注入 opts.taskStore 时本函数不被调用——注入优先于 env，
 * 非法 env 值不影响注入方）。redis 模式为多副本后端，要求 REDIS_URL。
 */
function resolveTaskStoreFromEnv(): TaskStore | undefined {
  const storeKind = process.env.LLM_TASK_STORE ?? "memory";
  if (storeKind === "memory") return undefined;
  if (storeKind === "file") {
    return new FileTaskStore({ dir: process.env.LLM_TASK_STORE_DIR ?? "data/stream-tasks" });
  }
  if (storeKind === "redis") {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error(
        "LLM_TASK_STORE=redis 需要 REDIS_URL（如 redis://localhost:6379）；单进程部署请改用 memory 或 file。"
      );
    }
    return new RedisTaskStore({ url });
  }
  throw new Error(`不支持的 LLM_TASK_STORE=${storeKind}（可选 memory/file/redis）`);
}

/** 读正整数 env（缺省/非法返回 undefined，由选项缺省值接管） */
function envPositiveNumber(name: string): number | undefined {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function resolveHandlerInfra(
  opts: AnalyzeHandlerOptions,
  telemetry: TelemetrySink
) {
  // env 解析集中在 handler 工厂；hub 只接收 TaskStore 接口，defaultStreamHub 永远保持内存缺省。
  // 显式注入 streamHub/taskStore 时跳过 env store 解析与校验（注入优先于 env）。
  const taskStore = opts.streamHub ? undefined : (opts.taskStore ?? resolveTaskStoreFromEnv());
  const streamHub =
    opts.streamHub ??
    (taskStore || opts.instanceId
      ? new SessionStreamHub({
          store: taskStore,
          instanceId: opts.instanceId,
          sink: telemetry,
          leaseTtlMs: envPositiveNumber("LLM_LEASE_TTL_MS"),
          sweepIntervalMs: envPositiveNumber("LLM_SWEEP_INTERVAL_MS"),
        })
      : defaultStreamHub);

  // WS-3 进程级并发准入上限:同时 running 的会话任务数超限即拒绝新任务(reconnect 不占名额)
  const envConcurrent = Number(process.env.LLM_MAX_CONCURRENT_TASKS);
  const maxConcurrentTasks = Math.min(
    Math.max(Number.isFinite(envConcurrent) && envConcurrent > 0 ? envConcurrent : 8, 1),
    64
  );
  // 进程级准入闸门：把「查 runningCount + 占位」收敛为原子操作（占位持有到任务注册成功）
  const admission = createAdmissionGate({
    limit: maxConcurrentTasks,
    runningCount: () => streamHub.runningCount(),
  });

  // WS-11 成本台账与配额：env 兜底（注入优先）。未配置配额且未注入台账时不建台账，
  // 记账与准入零行为变化；配置了配额但未注入台账则缺省内存台账（多副本部署必须
  // 显式注入 RedisCostLedger，进程内额度跨实例不可见——见 docs/llm-harness-multi-instance.md）。
  const envTenantTokenLimit = Number(process.env.LLM_TENANT_TOKEN_LIMIT);
  const quota =
    opts.quota ??
    (Number.isFinite(envTenantTokenLimit) && envTenantTokenLimit > 0
      ? {
          tenantTokenLimit: envTenantTokenLimit,
          windowMs: envPositiveNumber("LLM_QUOTA_WINDOW_MS") ?? DEFAULT_QUOTA_WINDOW_MS,
        }
      : undefined);
  const costLedger = opts.costLedger ?? (quota ? new InMemoryCostLedger() : undefined);
  const pricingTable = opts.pricing ?? new ModelPricingTable();
  const modelCatalog = opts.modelCatalog ?? defaultModelCatalog;

  // noApiKeyMessage 透传原始形态（静态串 | 按应用解析函数），中性缺省在
  // resolveTurnParams 决议——按请求的活跃应用取值（应用各自声明领域文案）
  const noApiKeyMessage = opts.noApiKeyMessage;
  const buildSummaryPrompt = opts.summaryPromptBuilder ?? buildGenericSummaryPrompt;
  return {
    taskStore,
    streamHub,
    maxConcurrentTasks,
    admission,
    quota,
    costLedger,
    pricingTable,
    modelCatalog,
    noApiKeyMessage,
    buildSummaryPrompt,
  };
}
