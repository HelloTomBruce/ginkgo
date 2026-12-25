import type { HarnessConfig } from "./types";

function parsePositiveInt(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const num = parseInt(val, 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function parseNonNegativeInt(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const num = parseInt(val, 10);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function parseNumber(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const num = parseFloat(val);
  return Number.isFinite(num) ? num : undefined;
}

function parseBoolean(val: string | undefined): boolean | undefined {
  if (!val) return undefined;
  const lower = val.trim().toLowerCase();
  if (lower === "true" || lower === "1") return true;
  if (lower === "false" || lower === "0") return false;
  return undefined;
}

function parseCsv(val: string | undefined): string[] | undefined {
  if (!val) return undefined;
  const items = val.split(",").map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/**
 * 解析 fallback 模型链 env 值（key 参数化，用于告警消息定位具体变量）。
 *
 * 标准格式为 JSON 字符串数组（如 `["model-a","model-b"]`），与
 * providers/resilience.ts 的 fallback 链语义一致；历史遗留的 CSV
 * 逗号分隔写法（如 `model-a,model-b`，旧 HARNESS_FALLBACK_MODELS 语义）
 * @deprecated 兼容解析并告警提示迁移；以 `[` 开头但 JSON 解析失败或
 * 形态非法的值告警并忽略（按未配置处理，不阻断主请求）。
 */
function parseJsonStringArray(
  key: string,
  val: string | undefined
): string[] | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (!trimmed.startsWith("[")) {
    // 存量 CSV 值（deprecated）：兼容旧部署的逗号分隔写法，提示迁移 JSON 数组
    const csvItems = parseCsv(trimmed);
    if (csvItems) {
      console.warn(
        `[harness-config] 环境变量 ${key} 的逗号分隔（CSV）写法已废弃，请改用 JSON 数组格式（如 '["model-a","model-b"]'）；本次已按 CSV 兼容解析`
      );
    }
    return csvItems;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      Array.isArray(parsed) &&
      parsed.every((item) => typeof item === "string")
    ) {
      return parsed as string[];
    }
  } catch {
    // 落到下方告警
  }
  console.warn(
    `[harness-config] 环境变量 ${key} 的值需为 JSON 数组格式的字符串（如 '["model-a","model-b"]'），该值已被忽略`
  );
  return undefined;
}

/**
 * 已声明但运行时尚未接线的 env 键（与 config/types.ts 的 UNIMPLEMENTED_CONFIG_PATHS
 * 及各字段 @unimplemented JSDoc 对应）。检测到设置时 console.warn 提示
 * 「调参无效」，避免用户误以为配置已生效而排查无果。
 */
const UNIMPLEMENTED_ENV_KEYS: Record<string, string> = {
  HARNESS_CONCURRENCY_MAX: "pipeline.concurrency.maxConcurrent 未接线",
  CONCURRENCY_MAX: "pipeline.concurrency.maxConcurrent 未接线",
  HARNESS_CONCURRENCY_TIMEOUT_MS: "pipeline.concurrency.queueTimeoutMs 未接线",
  HARNESS_MCP_MAX_POOL_SIZE: "mcp.maxPoolSize 未接线",
  HARNESS_TELEMETRY_SAMPLE_RATE: "telemetry.sampleRate 未接线",
  HARNESS_OTEL_ENDPOINT:
    "telemetry.otelEndpoint 未接线（otelSink 尚未接入装配面）",
  OTEL_EXPORTER_OTLP_ENDPOINT:
    "telemetry.otelEndpoint 未接线（otelSink 尚未接入装配面）",
};

/** 未接线 env 告警（所有环境生效，非 dev 特有）：对设置了未接线 env 的场景告警（每次解析都检查，便于测试与长驻进程诊断） */
function warnUnimplementedEnv(env: Record<string, string | undefined>): void {
  for (const [key, hint] of Object.entries(UNIMPLEMENTED_ENV_KEYS)) {
    if (env[key]) {
      console.warn(
        `[harness-config] 环境变量 ${key} 已解析但当前运行时未消费（${hint}），调参无效；详见 config/types.ts 的 UNIMPLEMENTED_CONFIG_PATHS`
      );
    }
  }
  // checkpointerType 特例：仅非 memory 取值是未实现的（memory 即现行行为）
  const checkpointer = env.HARNESS_GRAPH_CHECKPOINTER;
  if (checkpointer && checkpointer !== "memory") {
    console.warn(
      `[harness-config] HARNESS_GRAPH_CHECKPOINTER=${checkpointer} 尚未实现（仅有 InMemoryCheckpointer），运行时按 memory 行为执行`
    );
  }
}

function parseEnum<T extends string>(
  val: string | undefined,
  allowed: readonly T[]
): T | undefined {
  if (val && (allowed as readonly string[]).includes(val)) {
    return val as T;
  }
  return undefined;
}

const CHECKPOINTER_TYPES = ["memory", "redis", "file"] as const;
const FINOPS_STORE_TYPES = ["memory", "ndjson", "redis"] as const;
const STREAM_STORE_TYPES = ["memory", "file", "redis"] as const;
const TELEMETRY_EXPORTERS = ["console", "otel", "none"] as const;

/**
 * 从环境变量（默认 process.env）中提取并解析 Harness 配置对象。
 *
 * env 命名规范：一律以 `HARNESS_*` 为准。历史遗留的 `LLM_*` 与标准 env 名
 * （REDIS_URL / OTEL_EXPORTER_OTLP_ENDPOINT 等）作为**兼容别名**继续读取，
 * 其中与 resilience 相关的旧名已 @deprecated——新部署请使用 HARNESS_RESILIENCE_*：
 * - LLM_MAX_RETRIES          → HARNESS_RESILIENCE_MAX_RETRIES
 * - LLM_REQUEST_TIMEOUT_MS   → HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS
 * - LLM_FALLBACK_MODELS      → HARNESS_RESILIENCE_FALLBACK_MODELS
 *
 * fallback 模型链三个变量（HARNESS_RESILIENCE_FALLBACK_MODELS /
 * HARNESS_FALLBACK_MODELS / LLM_FALLBACK_MODELS）的值兼容两种格式：
 * JSON 字符串数组为标准写法；存量 CSV 逗号分隔（如 `a,b`）@deprecated
 * 兼容解析并在运行时告警提示迁移（详见 parseJsonStringArray）。
 */
export function loadHarnessConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): HarnessConfig {
  warnUnimplementedEnv(env);

  const redisUrl = env.HARNESS_REDIS_URL || env.REDIS_URL;

  const config: HarnessConfig = {
    pipeline: {
      concurrency: {
        maxConcurrent: parsePositiveInt(
          env.HARNESS_CONCURRENCY_MAX || env.CONCURRENCY_MAX
        ),
        queueTimeoutMs: parseNonNegativeInt(
          env.HARNESS_CONCURRENCY_TIMEOUT_MS
        ),
      },
      credentialGuard: {
        allowedHosts: parseCsv(env.HARNESS_CREDENTIAL_ALLOWED_HOSTS),
        requireApiKey: parseBoolean(env.HARNESS_REQUIRE_API_KEY),
      },
      tenantQuota: {
        defaultDailyBudgetUsd: parseNumber(
          env.HARNESS_TENANT_DAILY_BUDGET_USD
        ),
        defaultTokenLimit: parsePositiveInt(
          env.HARNESS_TENANT_TOKEN_LIMIT
        ),
        windowMs: parsePositiveInt(
          env.HARNESS_TENANT_QUOTA_WINDOW_MS
        ),
      },
    },

    graph: {
      maxSteps: parsePositiveInt(
        env.HARNESS_GRAPH_MAX_STEPS || env.LLM_MAX_STEPS
      ),
      recursionLimit: parsePositiveInt(
        env.HARNESS_GRAPH_RECURSION_LIMIT
      ),
      checkpointerType: parseEnum(
        env.HARNESS_GRAPH_CHECKPOINTER,
        CHECKPOINTER_TYPES
      ),
    },

    resilience: {
      // 单次模型请求超时：与 providers/resilience.ts 的 requestTimeoutMs 同源。
      // HARNESS_RESILIENCE_TIMEOUT_MS / LLM_TIMEOUT_MS 为历史旧名（deprecated 兼容）
      timeoutMs: parsePositiveInt(
        env.HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS ||
          env.HARNESS_RESILIENCE_TIMEOUT_MS || // deprecated 旧名
          env.LLM_REQUEST_TIMEOUT_MS || // deprecated 兼容别名
          env.LLM_TIMEOUT_MS // deprecated 兼容别名
      ),
      // LLM_MAX_RETRIES 为 deprecated 兼容别名；0 合法（禁用重试），故用 non-negative 解析
      maxRetries: parseNonNegativeInt(
        env.HARNESS_RESILIENCE_MAX_RETRIES || env.LLM_MAX_RETRIES
      ),
      initialDelayMs: parseNonNegativeInt(
        env.HARNESS_RESILIENCE_INITIAL_DELAY_MS
      ),
      maxDelayMs: parsePositiveInt(
        env.HARNESS_RESILIENCE_MAX_DELAY_MS
      ),
      backoffFactor: parseNumber(
        env.HARNESS_RESILIENCE_BACKOFF_FACTOR
      ),
      // fallback 链统一 JSON 数组语义（与 resilience.ts 直读格式一致）；
      // 旧 HARNESS_FALLBACK_MODELS（CSV 语义）与 LLM_FALLBACK_MODELS 均为 deprecated 兼容
      fallbackModels:
        parseJsonStringArray(
          "HARNESS_RESILIENCE_FALLBACK_MODELS",
          env.HARNESS_RESILIENCE_FALLBACK_MODELS
        ) ??
        parseJsonStringArray(
          "HARNESS_FALLBACK_MODELS",
          env.HARNESS_FALLBACK_MODELS
        ) ??
        parseJsonStringArray("LLM_FALLBACK_MODELS", env.LLM_FALLBACK_MODELS),
    },

    guardrails: {
      autoHealing: {
        maxAttempts: parseNonNegativeInt(
          env.HARNESS_AUTO_HEALING_MAX_ATTEMPTS
        ),
        temperature: parseNumber(
          env.HARNESS_AUTO_HEALING_TEMPERATURE
        ),
      },
    },

    finops: {
      storeType: parseEnum(
        env.HARNESS_FINOPS_STORE_TYPE || env.LLM_COST_STORE,
        FINOPS_STORE_TYPES
      ),
      storagePath: env.HARNESS_FINOPS_STORAGE_PATH || env.LLM_COST_STORE_PATH,
      redisUrl,
    },

    stream: {
      storeType: parseEnum(
        env.HARNESS_STREAM_STORE_TYPE || env.LLM_TASK_STORE,
        STREAM_STORE_TYPES
      ),
      taskTtlMs: parsePositiveInt(
        env.HARNESS_STREAM_TASK_TTL_MS
      ),
      fileStoreDir: env.HARNESS_STREAM_FILE_DIR || env.LLM_TASK_STORE_DIR,
      redisUrl,
      heartbeatIntervalMs: parsePositiveInt(
        env.HARNESS_STREAM_HEARTBEAT_MS
      ),
    },

    mcp: {
      defaultTimeoutMs: parsePositiveInt(
        env.HARNESS_MCP_TIMEOUT_MS
      ),
      maxPoolSize: parsePositiveInt(
        env.HARNESS_MCP_MAX_POOL_SIZE
      ),
      reconnect: {
        maxRetries: parseNonNegativeInt(
          env.HARNESS_MCP_RECONNECT_MAX_RETRIES
        ),
        delayMs: parseNonNegativeInt(
          env.HARNESS_MCP_RECONNECT_DELAY_MS
        ),
      },
    },

    telemetry: {
      enabled: parseBoolean(
        env.HARNESS_TELEMETRY_ENABLED
      ),
      sampleRate: parseNumber(
        env.HARNESS_TELEMETRY_SAMPLE_RATE
      ),
      exporter: parseEnum(
        env.HARNESS_TELEMETRY_EXPORTER,
        TELEMETRY_EXPORTERS
      ),
      otelEndpoint:
        env.HARNESS_OTEL_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT,
    },
  };

  return cleanUndefined(config);
}

/** 深度清理对象中的 undefined 属性，确保安全合并 */
function cleanUndefined<T>(obj: T): T {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return obj;
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const cleaned = cleanUndefined(value);
      if (Object.keys(cleaned).length > 0) {
        result[key] = cleaned;
      }
    } else {
      result[key] = value;
    }
  }
  return result as T;
}
