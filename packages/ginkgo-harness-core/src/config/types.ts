import { z } from "zod";

export type DeepPartial<T> = T extends (...args: unknown[]) => unknown
  ? T
  : T extends Array<infer U>
  ? _DeepPartialArray<U>
  : T extends object
  ? _DeepPartialObject<T>
  : T | undefined;

type _DeepPartialArray<T> = Array<DeepPartial<T>>;
type _DeepPartialObject<T> = { [P in keyof T]?: DeepPartial<T[P]> };

/**
 * 运行时尚未接线的配置点路径清单（唯一事实来源）。
 *
 * 这些字段在 Schema 中合法存在（用户提前写入配置不报错、解析透传），
 * 但当前运行时零消费——调整它们不会产生任何效果。与本文件中各字段
 * 的 `@unimplemented` JSDoc 标注一一对应；接线后必须从此处移除。
 * envLoader 会针对对应环境变量给出 console.warn 提示（见 UNIMPLEMENTED_ENV_KEYS）。
 */
export const UNIMPLEMENTED_CONFIG_PATHS = [
  "pipeline.concurrency.maxConcurrent",
  "pipeline.concurrency.queueTimeoutMs",
  "graph.checkpointerType:redis",
  "graph.checkpointerType:file",
  "finops.pricingOverrides",
  "stream.taskTtlMs",
  "stream.heartbeatIntervalMs",
  "mcp.maxPoolSize",
  "telemetry.sampleRate",
  "telemetry.otelEndpoint",
] as const;

export const ConcurrencyConfigSchema = z.object({
  /** @unimplemented 运行时零消费（并发闸尚未接线）；调整无效，仅解析透传 */
  maxConcurrent: z.number().int().positive().default(10),
  /** @unimplemented 运行时零消费（排队超时尚未接线）；调整无效，仅解析透传 */
  queueTimeoutMs: z.number().int().nonnegative().default(30000),
});

export const CredentialGuardConfigSchema = z.object({
  allowedHosts: z.array(z.string()).default([]),
  requireApiKey: z.boolean().default(true),
});

export const TenantQuotaConfigSchema = z.object({
  defaultDailyBudgetUsd: z.number().positive().default(50.0),
  defaultTokenLimit: z.number().int().positive().default(10_000_000),
  windowMs: z.number().int().positive().default(86_400_000),
});

export const PipelineConfigSchema = z.object({
  concurrency: ConcurrencyConfigSchema.default({
    maxConcurrent: 10,
    queueTimeoutMs: 30000,
  }),
  credentialGuard: CredentialGuardConfigSchema.default({
    allowedHosts: [],
    requireApiKey: true,
  }),
  tenantQuota: TenantQuotaConfigSchema.default({
    defaultDailyBudgetUsd: 50.0,
    defaultTokenLimit: 10_000_000,
    windowMs: 86_400_000,
  }),
});

export const GraphConfigSchema = z.object({
  maxSteps: z.number().int().positive().default(25),
  recursionLimit: z.number().int().positive().default(50),
  /** @unimplemented 仅有 InMemoryCheckpointer 一个实现；"redis"/"file" 选项声明了但运行时不生效（一律按 memory 行为） */
  checkpointerType: z.enum(["memory", "redis", "file"]).default("memory"),
});

export const ResilienceConfigSchema = z.object({
  timeoutMs: z.number().int().positive().default(30000),
  maxRetries: z.number().int().nonnegative().default(3),
  initialDelayMs: z.number().int().nonnegative().default(1000),
  maxDelayMs: z.number().int().positive().default(10000),
  backoffFactor: z.number().positive().default(2),
  fallbackModels: z.array(z.string()).default([]),
});

export const AutoHealingConfigSchema = z.object({
  maxAttempts: z.number().int().nonnegative().default(2),
  temperature: z.number().min(0).max(2).default(0.1),
});

export const GuardrailsConfigSchema = z.object({
  autoHealing: AutoHealingConfigSchema.default({
    maxAttempts: 2,
    temperature: 0.1,
  }),
});

export const FinOpsConfigSchema = z.object({
  storeType: z.enum(["memory", "ndjson", "redis"]).default("memory"),
  storagePath: z.string().default("./data/cost-ledger.ndjson"),
  redisUrl: z.string().optional(),
  /** @unimplemented 运行时零消费（计价表走 config/model-pricing.json + computeCostUsd 注入）；调整无效，仅解析透传 */
  pricingOverrides: z.record(
    z.string(),
    z.object({
      promptPer1M: z.number().nonnegative(),
      completionPer1M: z.number().nonnegative(),
    })
  ).default({}),
});

export const StreamConfigSchema = z.object({
  storeType: z.enum(["memory", "file", "redis"]).default("memory"),
  /** @unimplemented 运行时零消费（TaskStore TTL 未接线，实际 TTL 由 streamHub 构造参数/env 决定）；调整无效，仅解析透传 */
  taskTtlMs: z.number().int().positive().default(3600000),
  fileStoreDir: z.string().optional(),
  redisUrl: z.string().optional(),
  /** @unimplemented 运行时零消费（心跳间隔未接线，实际为 streamHub leaseTtl/3）；调整无效，仅解析透传 */
  heartbeatIntervalMs: z.number().int().positive().default(15000),
});

export const McpReconnectConfigSchema = z.object({
  maxRetries: z.number().int().nonnegative().default(3),
  delayMs: z.number().int().nonnegative().default(1000),
});

export const McpConfigSchema = z.object({
  defaultTimeoutMs: z.number().int().positive().default(30000),
  /** @unimplemented 运行时零消费（MCP 连接池上限未接线）；调整无效，仅解析透传 */
  maxPoolSize: z.number().int().positive().default(5),
  reconnect: McpReconnectConfigSchema.default({
    maxRetries: 3,
    delayMs: 1000,
  }),
});

export const TelemetryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** @unimplemented 运行时零消费（采样率未接线，遥测 sink 全量接收）；调整无效，仅解析透传 */
  sampleRate: z.number().min(0).max(1).default(1.0),
  exporter: z.enum(["console", "otel", "none"]).default("console"),
  /** @unimplemented 运行时零消费（otelSink 尚未接入 core 装配面，见 telemetry/otelSink.ts）；调整无效，仅解析透传 */
  otelEndpoint: z.string().optional(),
});

/**
 * Harness Core 根配置 Schema（Zod 运行时校验 + 类型推导）
 */
export const HarnessConfigSchema = z.object({
  pipeline: PipelineConfigSchema.default({
    concurrency: { maxConcurrent: 10, queueTimeoutMs: 30000 },
    credentialGuard: { allowedHosts: [], requireApiKey: true },
    tenantQuota: {
      defaultDailyBudgetUsd: 50.0,
      defaultTokenLimit: 10_000_000,
      windowMs: 86_400_000,
    },
  }),
  graph: GraphConfigSchema.default({
    maxSteps: 25,
    recursionLimit: 50,
    checkpointerType: "memory",
  }),
  resilience: ResilienceConfigSchema.default({
    timeoutMs: 30000,
    maxRetries: 3,
    initialDelayMs: 1000,
    maxDelayMs: 10000,
    backoffFactor: 2,
    fallbackModels: [],
  }),
  guardrails: GuardrailsConfigSchema.default({
    autoHealing: { maxAttempts: 2, temperature: 0.1 },
  }),
  finops: FinOpsConfigSchema.default({
    storeType: "memory",
    storagePath: "./data/cost-ledger.ndjson",
    pricingOverrides: {},
  }),
  stream: StreamConfigSchema.default({
    storeType: "memory",
    taskTtlMs: 3600000,
    heartbeatIntervalMs: 15000,
  }),
  mcp: McpConfigSchema.default({
    defaultTimeoutMs: 30000,
    maxPoolSize: 5,
    reconnect: { maxRetries: 3, delayMs: 1000 },
  }),
  telemetry: TelemetryConfigSchema.default({
    enabled: true,
    sampleRate: 1.0,
    exporter: "console",
  }),
});

export type HarnessConfig = DeepPartial<z.input<typeof HarnessConfigSchema>>;
export type ResolvedHarnessConfig = z.output<typeof HarnessConfigSchema>;
