import { describe, it, expect, vi, afterEach } from "vitest";
import {
  DEFAULT_HARNESS_CONFIG,
  loadHarnessConfigFromEnv,
  resolveHarnessConfig,
  HarnessConfigSchema,
  UNIMPLEMENTED_CONFIG_PATHS,
} from "./index";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Harness-Core 分层配置体系", () => {
  it("DEFAULT_HARNESS_CONFIG 提供合规安全的内建基线", () => {
    expect(DEFAULT_HARNESS_CONFIG.pipeline.concurrency.maxConcurrent).toBe(10);
    expect(DEFAULT_HARNESS_CONFIG.graph.maxSteps).toBe(25);
    expect(DEFAULT_HARNESS_CONFIG.resilience.timeoutMs).toBe(30000);
    expect(DEFAULT_HARNESS_CONFIG.resilience.maxRetries).toBe(3);
    expect(DEFAULT_HARNESS_CONFIG.guardrails.autoHealing.maxAttempts).toBe(2);
    expect(DEFAULT_HARNESS_CONFIG.finops.storeType).toBe("memory");
    expect(DEFAULT_HARNESS_CONFIG.stream.storeType).toBe("memory");
    expect(DEFAULT_HARNESS_CONFIG.mcp.defaultTimeoutMs).toBe(30000);
    expect(DEFAULT_HARNESS_CONFIG.telemetry.enabled).toBe(true);
  });

  it("loadHarnessConfigFromEnv 正确提取 HARNESS_* 环境变量及平滑兼容 LLM_*", () => {
    const env = {
      LLM_MAX_STEPS: "35",
      HARNESS_RESILIENCE_MAX_RETRIES: "4",
      HARNESS_FALLBACK_MODELS: '["gpt-4o","claude-3-5-sonnet"]',
      HARNESS_AUTO_HEALING_MAX_ATTEMPTS: "5",
      LLM_COST_STORE: "redis",
      HARNESS_REDIS_URL: "redis://cluster:6379",
      HARNESS_MCP_TIMEOUT_MS: "45000",
      HARNESS_TELEMETRY_ENABLED: "false",
    };

    const parsed = loadHarnessConfigFromEnv(env);

    expect(parsed.graph?.maxSteps).toBe(35);
    expect(parsed.resilience?.maxRetries).toBe(4);
    expect(parsed.resilience?.fallbackModels).toEqual(["gpt-4o", "claude-3-5-sonnet"]);
    expect(parsed.guardrails?.autoHealing?.maxAttempts).toBe(5);
    expect(parsed.finops?.storeType).toBe("redis");
    expect(parsed.finops?.redisUrl).toBe("redis://cluster:6379");
    expect(parsed.stream?.redisUrl).toBe("redis://cluster:6379");
    expect(parsed.mcp?.defaultTimeoutMs).toBe(45000);
    expect(parsed.telemetry?.enabled).toBe(false);
  });

  it("resilience 段归一：HARNESS_RESILIENCE_* 新名生效，旧 LLM_* / HARNESS_FALLBACK_MODELS 兼容读取", () => {
    // 新名（正名）优先
    expect(
      loadHarnessConfigFromEnv({
        HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS: "60000",
        HARNESS_RESILIENCE_MAX_RETRIES: "4",
        HARNESS_RESILIENCE_FALLBACK_MODELS: '["new-a"]',
      }).resilience
    ).toMatchObject({ timeoutMs: 60000, maxRetries: 4, fallbackModels: ["new-a"] });

    // 旧 LLM_*（deprecated）兼容读取；LLM_MAX_RETRIES 允许 0（禁用重试）
    expect(
      loadHarnessConfigFromEnv({
        LLM_REQUEST_TIMEOUT_MS: "8000",
        LLM_MAX_RETRIES: "0",
        LLM_FALLBACK_MODELS: '["legacy-a","legacy-b"]',
      }).resilience
    ).toMatchObject({ timeoutMs: 8000, maxRetries: 0, fallbackModels: ["legacy-a", "legacy-b"] });

    // 旧 HARNESS_RESILIENCE_TIMEOUT_MS / HARNESS_FALLBACK_MODELS（deprecated）兼容
    expect(
      loadHarnessConfigFromEnv({
        HARNESS_RESILIENCE_TIMEOUT_MS: "9000",
        HARNESS_FALLBACK_MODELS: '["old-harness"]',
      }).resilience
    ).toMatchObject({ timeoutMs: 9000, fallbackModels: ["old-harness"] });

    // 新旧同时存在：新名胜出
    expect(
      loadHarnessConfigFromEnv({
        HARNESS_RESILIENCE_MAX_RETRIES: "5",
        LLM_MAX_RETRIES: "1",
      }).resilience?.maxRetries
    ).toBe(5);

    // 以 `[` 开头但 JSON 非法：告警并忽略（按未配置处理，不阻断主请求）
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      loadHarnessConfigFromEnv({ HARNESS_RESILIENCE_FALLBACK_MODELS: '["a", bad' })
        .resilience?.fallbackModels
    ).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
  });

  it("fallback 链 CSV 存量值兼容（I-2）：解析成功 + deprecation 告警含变量名，非法 JSON 告警含变量名", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const warnText = (): string =>
      warnSpy.mock.calls.map((args) => args.join(" ")).join("\n");

    // ① 存量 CSV 值：按逗号分隔兼容解析成功（旧部署配置不失效）
    expect(
      loadHarnessConfigFromEnv({ HARNESS_FALLBACK_MODELS: "gpt-4o, claude-3-5-sonnet" })
        .resilience?.fallbackModels
    ).toEqual(["gpt-4o", "claude-3-5-sonnet"]);
    // ② CSV 值触发 deprecation 告警，且消息带上变量名（S-1 key 参数化）
    expect(warnText()).toContain("HARNESS_FALLBACK_MODELS");
    expect(warnText()).toContain("已废弃");
    expect(warnText()).toContain('["model-a","model-b"]');

    warnSpy.mockClear();
    // ③ 非法 JSON（`[` 开头但解析失败）：告警含变量名并忽略
    expect(
      loadHarnessConfigFromEnv({ LLM_FALLBACK_MODELS: "[broken" })
        .resilience?.fallbackModels
    ).toBeUndefined();
    expect(warnText()).toContain("LLM_FALLBACK_MODELS");
    expect(warnText()).not.toContain("已废弃");
  });

  it("未接线配置（@unimplemented）解析透传但带标记：env 设置触发 console.warn，点路径登记在 UNIMPLEMENTED_CONFIG_PATHS", () => {
    // 调研确认的死配置字段：schema 合法存在但运行时零消费
    const unimplementedFields = [
      "pipeline.concurrency.maxConcurrent",
      "pipeline.concurrency.queueTimeoutMs",
      "finops.pricingOverrides",
      "stream.taskTtlMs",
      "stream.heartbeatIntervalMs",
      "mcp.maxPoolSize",
      "telemetry.sampleRate",
      "telemetry.otelEndpoint",
    ];
    for (const path of unimplementedFields) {
      expect(UNIMPLEMENTED_CONFIG_PATHS).toContain(path);
    }
    // checkpointerType 仅 redis/file 两个选项未实现（memory 为现行行为）
    expect(UNIMPLEMENTED_CONFIG_PATHS).toContain("graph.checkpointerType:redis");
    expect(UNIMPLEMENTED_CONFIG_PATHS).toContain("graph.checkpointerType:file");

    // env 设置未接线键：console.warn 提示调参无效，值仍解析透传（不破坏既有部署）
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const parsed = loadHarnessConfigFromEnv({
      HARNESS_CONCURRENCY_MAX: "20",
      HARNESS_MCP_MAX_POOL_SIZE: "9",
      HARNESS_TELEMETRY_SAMPLE_RATE: "0.5",
    });
    const warnText = warnSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(warnText).toContain("HARNESS_CONCURRENCY_MAX");
    expect(warnText).toContain("调参无效");
    expect(parsed.pipeline?.concurrency?.maxConcurrent).toBe(20);
    expect(parsed.mcp?.maxPoolSize).toBe(9);

    // checkpointerType 特例：非 memory 取值单独告警
    warnSpy.mockClear();
    loadHarnessConfigFromEnv({ HARNESS_GRAPH_CHECKPOINTER: "redis" });
    expect(
      warnSpy.mock.calls.map((args) => args.join(" ")).join("\n")
    ).toContain("尚未实现");

    // memory 是现行行为：不告警
    warnSpy.mockClear();
    loadHarnessConfigFromEnv({ HARNESS_GRAPH_CHECKPOINTER: "memory" });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("resolveHarnessConfig 实现 Defaults < Env < UserConfig 三级级联覆盖", () => {
    const mockEnv = {
      HARNESS_RESILIENCE_MAX_RETRIES: "4",
      HARNESS_GRAPH_MAX_STEPS: "30",
    };

    // 用户在运行时仅覆盖 timeoutMs（已接线字段）
    const resolved = resolveHarnessConfig(
      {
        resilience: {
          timeoutMs: 12000,
        },
      },
      mockEnv
    );

    // 1. 来自 Env 覆盖了 Default
    expect(resolved.graph.maxSteps).toBe(30);
    expect(resolved.resilience.maxRetries).toBe(4);

    // 2. 来自 UserConfig 覆盖了 Env 与 Default
    expect(resolved.resilience.timeoutMs).toBe(12000);

    // 3. 未指定的保留 Default
    expect(resolved.guardrails.autoHealing.maxAttempts).toBe(2);
    expect(resolved.finops.storeType).toBe("memory");
  });

  it("非法输入触发 Zod 校验错误", () => {
    expect(() =>
      HarnessConfigSchema.parse({
        pipeline: {
          concurrency: {
            maxConcurrent: -5, // 必须是正数
          },
        },
      })
    ).toThrow();

    expect(() =>
      HarnessConfigSchema.parse({
        finops: {
          storeType: "invalid-store-type", // 非法枚举
        },
      })
    ).toThrow();
  });
});
