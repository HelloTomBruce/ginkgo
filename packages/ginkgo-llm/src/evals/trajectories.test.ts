// @vitest-environment node
/**
 * WS-6 Tier A:离线轨迹回归(零 LLM 成本,进 CI 门禁)。
 *
 * 用脚本化的「模型行为剧本」驱动 handler 全链路,断言 harness 的机制语义:
 * 工具调用序列、终态类型、单步 token 锚点、上下文投影、注入信封与不变量门。
 * 断线重连轨迹由 handler.test.ts「流重连」用例锁定,此处不重复。
 *
 * 真实模型的行为质量评估见同目录 tier-b.real-model.test.ts
 * (pnpm eval:tier-b,手动/夜间,需 LLM_TIER_B_KEY,无 Key 自动跳过)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createAnalyzeHandler,
  type SessionContextStore,
} from "../handler";
import type { LlmTool } from "../ai";
import type { HarnessEvent, TelemetrySink } from "@ginkgolab/harness-core";
import { jsonSchema, streamText, generateText } from "../ai";
import type { AppToolApprovalRule } from "@ginkgolab/app-sdk";

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: vi.fn(() => {
    const provider = vi.fn(() => ({}));
    (provider as unknown as { chat: unknown }).chat = vi.fn(() => ({}));
    return provider;
  }),
}));
vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: vi.fn(() => vi.fn(() => ({}))),
}));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    streamText: vi.fn(),
    generateText: vi.fn(),
  };
});

function makeRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost:3006/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function spyTelemetry(): { events: HarnessEvent[]; sink: TelemetrySink } {
  const events: HarnessEvent[] = [];
  return { events, sink: { emit: (e) => events.push(e) } };
}

/** 内存会话上下文仓（审批挂起/恢复轨迹共用；updateContext 为增量合并语义） */
function makeSessionStore(): {
  sessions: SessionContextStore;
  store: Map<string, Record<string, unknown>>;
} {
  const store = new Map<string, Record<string, unknown>>();
  return {
    store,
    sessions: {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    },
  };
}

/** 最小应用工具 stub:单工具,execute 返回脚本化结果(不触碰真实连接) */
function stubAppTools(toolResult: unknown): Record<string, LlmTool> {
  return {
    src1_query: {
      description: "查询",
      inputSchema: jsonSchema({ type: "object", properties: {} }),
      execute: async () => toolResult,
    },
  };
}

interface StepScript {
  text?: string;
  toolCalls?: string[];
  finishReason: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

interface TrajectoryResult {
  text: string;
  args: Record<string, unknown>;
  events: HarnessEvent[];
}

/**
 * 轨迹驱动器:按剧本依次回调 onStepFinish(可触发真实工具 execute)、
 * 可选显式 finish_task、最后 onFinish——单次 streamText mock 覆盖全轨迹。
 */
async function runTrajectory(opts: {
  body?: Record<string, unknown>;
  appTools?: Record<string, LlmTool>;
  sessions?: SessionContextStore;
  steps: StepScript[];
  invokeTools?: boolean;
  finishUsage?: { inputTokens?: number; outputTokens?: number };
  callFinishTask?: { status: "completed" | "insufficient_data" | "blocked"; summary?: string };
  /** 额外 handler 选项（A1 工具审批门等接缝的轨迹驱动入口） */
  resolveApprovalRules?: (appId: string) => Promise<AppToolApprovalRule[] | undefined>;
}): Promise<TrajectoryResult> {
  const { events, sink } = spyTelemetry();
  let captured: Record<string, unknown> = {};

  vi.mocked(streamText).mockImplementationOnce((handlerOpts: unknown) => {
    const o = handlerOpts as {
      tools?: Record<string, { execute?: (a: unknown, c: unknown) => Promise<unknown> }>;
      onStepFinish?: (s: unknown) => void;
      onFinish?: (u: unknown) => void;
    };
    captured = o as Record<string, unknown>;
    return {
      // 必须同步:真实 SDK 把流错误吞成 error chunk(永不 reject),
      // handler 消费 toUIMessageStream 的对象流——mock 同步完成剧本回调后
      // 立即关闭流,execute 才能在首个 await 前拿到全部事件。
      // 工具 execute 与 finish_task 的副作用均在首个 await 前完成,void 调用即可
      toUIMessageStream: () =>
        new ReadableStream({
          start(controller) {
            for (const step of opts.steps) {
              if (opts.invokeTools) {
                for (const name of step.toolCalls ?? []) {
                  const t = o.tools?.[name];
                  if (t?.execute) void t.execute({}, {});
                }
              }
              o.onStepFinish?.({
                stepType: step.toolCalls?.length ? "tool-result" : "text",
                toolCalls: (step.toolCalls ?? []).map((n) => ({ toolName: n })),
                finishReason: step.finishReason,
                text: step.text ?? "",
                usage: step.usage,
              });
            }
            if (opts.callFinishTask) {
              void o.tools?.finish_task?.execute?.(opts.callFinishTask, {});
            }
            o.onFinish?.({ usage: opts.finishUsage });
            controller.close();
          },
        }),
    } as never;
  });

  const appTools = opts.appTools ?? stubAppTools({ rows: [{ a: 1 }] });
  const POST = createAnalyzeHandler({
    resolveAppTools: async () => appTools,
    sessions: opts.sessions,
    telemetry: sink,
    ...(opts.resolveApprovalRules
      ? { resolveApprovalRules: opts.resolveApprovalRules }
      : {}),
  });
  const res = await POST(
    makeRequest({ messages: [], apiKey: "k", sessionId: "sess_eval", ...opts.body })
  );
  const text = await res.text();
  return { text, args: captured, events };
}

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "OPENAI_API_KEY",
  "LLM_API_KEY",
  "OPENAI_MODEL",
  "LLM_MODEL",
  "OPENAI_BASE_URL",
  "LLM_BASE_URL",
  "LLM_MAX_STEPS",
  "LLM_TASK_TOKEN_BUDGET",
  "LLM_MAX_CONCURRENT_TASKS",
  "LLM_TASK_TIMEOUT_MS",
  "LLM_TOOL_APPROVAL",
];

describe("Tier A 轨迹回归（零 LLM 成本）", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.OPENAI_API_KEY = "eval-key";
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.clearAllMocks();
  });

  it("T1 快乐轨迹:工具循环→看板→显式闭环;事件序列与单步锚点符合契约", async () => {
    const dashboard = '看板如下\n```ginkgo\nroot = Root([insight])\ninsight = InsightBox("tip","结论","内容")\n```';
    const { text, args, events } = await runTrajectory({
      steps: [
        { toolCalls: ["src1_query"], finishReason: "tool-calls", usage: { inputTokens: 1000, outputTokens: 100 } },
        { text: dashboard, finishReason: "stop", usage: { inputTokens: 1200, outputTokens: 300 } },
      ],
      invokeTools: true,
      finishUsage: { inputTokens: 2200, outputTokens: 400 },
      callFinishTask: { status: "completed", summary: "分析完成" },
    });

    // 事件序列:run_start → step_finish×2 → tool_result(ok) → task_finish(explicit/completed)
    const kinds = events.map((e) => e.type);
    expect(kinds[0]).toBe("run_start");
    expect(events.filter((e) => e.type === "step_finish")).toHaveLength(2);
    const toolEvent = events.find((e) => e.type === "tool_result") as
      | Extract<HarnessEvent, { type: "tool_result" }>
      | undefined;
    expect(toolEvent).toMatchObject({ tool: "src1_query", ok: true });
    const finishEvent = events.find((e) => e.type === "task_finish") as
      | Extract<HarnessEvent, { type: "task_finish" }>
      | undefined;
    expect(finishEvent).toMatchObject({
      termination: "explicit",
      status: "completed",
      totalPromptTokens: 2200,
      totalCompletionTokens: 400,
    });

    // Data Stream:单步锚点=最后一步实测值;task_finish 恰一次(explicit)
    expect(text).toContain('"promptTokens":1200');
    expect(text.split('"termination":"explicit"')).toHaveLength(2); // 1 次出现
    expect(text).not.toContain('"termination":"natural"');

    // finish_task 正常闭环(有看板证据,不变量门放行)
    expect(String(args.system)).toContain("Untrusted Data Handling");
  });

  it("T2 预算熔断轨迹:超限即 budget_exhausted 恰一次 + provider 中止", async () => {
    const { text, args, events } = await runTrajectory({
      body: { budgetTokens: 10_000 },
      steps: [
        { toolCalls: ["src1_query"], finishReason: "tool-calls", usage: { inputTokens: 400_000, outputTokens: 200_000 } },
        { text: "后续步骤(真实场景中不会发生)", finishReason: "stop", usage: { inputTokens: 400_000, outputTokens: 200_000 } },
      ],
      invokeTools: true,
      finishUsage: { inputTokens: 800_000, outputTokens: 400_000 },
    });

    expect(text.split('"termination":"budget_exhausted"')).toHaveLength(2); // 恰 1 次
    expect(text).not.toContain('"termination":"natural"');
    const combined = (args as { abortSignal?: AbortSignal }).abortSignal;
    expect(combined?.aborted).toBe(true);
    expect(events.some((e) => e.type === "warn" && (e as { code?: string }).code === "BUDGET_EXHAUSTED")).toBe(true);
  });

  it("T3a 投影轨迹:超阈值触发 tool 结果剪枝,保留窗口逐字保留", async () => {
    // 60 条 2KB tool 结果 ≈ 30k tokens,窗口 hint 32k → triggerAt=22.4k,保留窗 8k
    const toolMsg = (i: number) => ({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "src1_query",
          output: {
            type: "text",
            value: `历史查询结果#${i}:` + "x".repeat(2048),
          },
        },
      ],
    });
    const messages = [
      { role: "user", content: "分析一下" },
      ...Array.from({ length: 60 }, (_, i) => toolMsg(i)),
    ];
    const { args, events } = await runTrajectory({
      body: { messages, contextWindow: 32_000, maxTokens: 1024 },
      steps: [{ finishReason: "stop", usage: { inputTokens: 1000 } }],
    });

    const projection = events.find((e) => e.type === "context_projection") as
      | Extract<HarnessEvent, { type: "context_projection" }>
      | undefined;
    expect(projection).toBeDefined();
    expect(projection!.pruned).toBeGreaterThan(0);

    // 发往模型的投影:旧 tool 结果被占位符替换,保留窗口原样
    const sent = (args as { messages?: Array<{ content: unknown }> }).messages ?? [];
    const sentText = JSON.stringify(sent);
    expect(sentText).toContain("已裁剪");
    expect(sentText.length).toBeLessThan(JSON.stringify(messages).length);
  });

  it("T3b 投影轨迹:纯文本长历史触发摘要,system 注入摘要且摘要被缓存", async () => {
    vi.mocked(generateText).mockResolvedValue({
      text: "SUMMARY_SENTINEL_此前已完成渠道 CAC 基础分析",
    } as never);
    const messages = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `第${i}轮讨论:` + "y".repeat(4096),
    }));
    const { args, events } = await runTrajectory({
      body: { messages, contextWindow: 32_000, maxTokens: 1024 },
      steps: [{ finishReason: "stop", usage: { inputTokens: 1000 } }],
    });

    const projection = events.find((e) => e.type === "context_projection") as
      | Extract<HarnessEvent, { type: "context_projection" }>
      | undefined;
    expect(projection?.summarized).toBe(true);

    const system = String((args as { system?: string }).system);
    expect(system).toContain("此前会话摘要");
    expect(system).toContain("SUMMARY_SENTINEL");
    // 发送消息数 < 输入数(摘要覆盖段已移除)
    const sent = (args as { messages?: unknown[] }).messages ?? [];
    expect(sent.length).toBeLessThan(messages.length);
  });

  it("T4 不变量门轨迹:无产出宣告 completed 被门禁拒绝(信封截断由数据源适配器测试锁定)", async () => {
    const hugeResult = "A".repeat(100_000);
    const { events } = await runTrajectory({
      appTools: stubAppTools(hugeResult),
      steps: [
        { toolCalls: ["src1_query"], finishReason: "tool-calls", usage: { inputTokens: 1000 } },
      ],
      invokeTools: true,
      callFinishTask: { status: "completed", summary: "完成" },
      finishUsage: { inputTokens: 1000 },
    });

    // 不变量门:无看板/规划卡宣告 completed 被拒
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "FINV_GATE_REJECTED")
    ).toBe(true);

  });

  it("T5 spike·工具审批挂起三关:命中规则 → 不执行/正常收尾/死锁不计(详设 §7.5 风险1)", async () => {
    let executed = false;
    const store = new Map<string, Record<string, unknown>>();
    const sessions: SessionContextStore = {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    };
    const appTools: Record<string, LlmTool> = {
      run_probe: {
        description: "高危探测工具",
        inputSchema: jsonSchema({
          type: "object",
          properties: { command: { type: "string" } },
        }),
        execute: async () => {
          executed = true;
          return { ok: true };
        },
      },
    };
    const { text, events, args } = await runTrajectory({
      appTools,
      steps: [
        { toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 500, outputTokens: 50 } },
      ],
      invokeTools: true,
      finishUsage: { inputTokens: 500, outputTokens: 50 },
      sessions,
      resolveApprovalRules: async () => [
        // 无条件规则（声明语义）：任何参数命中即挂起——spike 不依赖 args 形状
        { toolName: "run_probe", riskLevel: "danger", title: "高危探测" },
      ],
    });
    // 挂起协议内的 sessions 持久化是 execute 内的 await；流关闭后补一轮事件循环
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 关 A-1（流内交付）：审批卡 data part 下发、工具未真实执行
    expect(executed).toBe(false);
    expect(text).toContain('"type":"tool_approval_requested"');

    // 关 A-2（pending 信封）：审批门向框架返回的挂起结果——真实 SDK 将其写入
    // 消息历史（mock 流不渲染工具输出，故经捕获的包装 execute 直接断言返回值；
    // 该值非 failureLike 是死锁不计与「挂起非失败」语义的载体）
    const tools = (args as { tools?: Record<string, { execute?: (a: unknown, c: unknown) => Promise<unknown> }> })
      .tools as Record<string, { execute: (a: unknown, c: unknown) => Promise<unknown> }>;
    const pendingResult = (await tools.run_probe.execute({}, {})) as { success?: boolean; pending?: boolean };
    expect(pendingResult).toMatchObject({ success: true, pending: true });

    // 关 B（正常收尾）：suspendAbort 通道收尾为 awaiting_human_input，无 error 终态
    expect(text.split('"termination":"awaiting_human_input"')).toHaveLength(2); // 恰 1 次
    expect(text).not.toContain('"termination":"natural"');
    expect(text).not.toContain('"termination":"error"');

    // 关 C（死锁守卫不计）：无熔断遥测，挂起遥测在案
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_DEADLOCK_FUSED")
    ).toBe(false);
    expect(
      events.some(
        (e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_SUSPENDED"
      )
    ).toBe(true);

    // 持久化：pendingToolApproval 落会话通道（恢复链路的数据源）
    const ctx = store.get("sess_eval") as { pendingToolApproval?: { toolName: string } } | undefined;
    expect(ctx?.pendingToolApproval?.toolName).toBe("run_probe");
  });

  it("T1 审批批准→重发放行（白名单即焚）→ 同 run 二次同参重进审批", async () => {
    let executedCount = 0;
    const store = new Map<string, Record<string, unknown>>();
    const sessions: SessionContextStore = {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    };
    const appTools: Record<string, LlmTool> = {
      run_probe: {
        description: "高危探测工具",
        inputSchema: jsonSchema({ type: "object", properties: {} }),
        execute: async () => {
          executedCount += 1;
          return { ok: true };
        },
      },
    };
    const rule: AppToolApprovalRule = { toolName: "run_probe", riskLevel: "danger", title: "高危探测" };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Run 1：无条件规则命中 → 挂起
    await runTrajectory({
      appTools,
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
    });
    await flush();
    const pending = (
      store.get("sess_eval") as { pendingToolApproval?: { id: string; toolName: string } } | undefined
    )?.pendingToolApproval;
    expect(pending?.toolName).toBe("run_probe");

    // Run 2：批准 → verdict 段注入 → 重发两次：第一次白名单放行（真实执行），
    // 第二次同参因白名单即焚重新进审批
    const { args: args2, events: events2 } = await runTrajectory({
      appTools,
      steps: [
        { toolCalls: ["run_probe", "run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } },
      ],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
      body: { toolApprovalDecision: { id: pending!.id, decision: "approved" } },
    });
    await flush();

    // verdict 段（run 状态注记，段序列尾）
    const system2 = String((args2 as { system?: string }).system);
    expect(system2).toContain("Tool Approval:");
    expect(system2).toContain("APPROVED");

    // 恰一次真实执行（即焚：第二次同参重新挂起）
    expect(executedCount).toBe(1);
    const suspensions2 = events2.filter(
      (e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_SUSPENDED"
    );
    expect(suspensions2).toHaveLength(1);

    // 死锁互操作：挂起与批准重发全程零失败计数（无熔断遥测）
    expect(
      events2.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_DEADLOCK_FUSED")
    ).toBe(false);
  });

  it("T2 审批拒绝：REJECTED 结构化注入，重发仍被拦（拒绝不产生白名单）", async () => {
    let executedCount = 0;
    const store = new Map<string, Record<string, unknown>>();
    const sessions: SessionContextStore = {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    };
    const appTools: Record<string, LlmTool> = {
      run_probe: {
        description: "高危探测工具",
        inputSchema: jsonSchema({ type: "object", properties: {} }),
        execute: async () => {
          executedCount += 1;
          return { ok: true };
        },
      },
    };
    const rule: AppToolApprovalRule = { toolName: "run_probe", riskLevel: "danger", title: "高危探测" };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    await runTrajectory({
      appTools,
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
    });
    await flush();
    const pending = (
      store.get("sess_eval") as { pendingToolApproval?: { id: string } } | undefined
    )?.pendingToolApproval;

    const { args: args2 } = await runTrajectory({
      appTools,
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
      body: { toolApprovalDecision: { id: pending!.id, decision: "rejected", feedback: "先别删" } },
    });
    await flush();

    const system2 = String((args2 as { system?: string }).system);
    expect(system2).toContain("REJECTED");
    expect(system2).toContain("先别删");
    // 拒绝后重发仍被拦（拒绝不授予白名单——重发语义由 verdict 段指引）
    expect(executedCount).toBe(0);
  });

  it("T3 求值异常 fail-closed：非法 pattern → 挂起 + EVAL_FAILED 遥测", async () => {
    let executed = false;
    const { sessions } = makeSessionStore();
    const { text, events } = await runTrajectory({
      appTools: {
        run_probe: {
          description: "高危探测工具",
          inputSchema: jsonSchema({ type: "object", properties: {} }),
          execute: async () => {
            executed = true;
            return { ok: true };
          },
        },
      },
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [
        {
          toolName: "run_probe",
          riskLevel: "danger",
          title: "坏正则规则",
          argsMatch: { field: "command", pattern: "(" }, // 编译失败 → L0 fail-closed
        },
      ],
    });

    expect(executed).toBe(false);
    expect(text).toContain('"type":"tool_approval_requested"');
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_EVAL_FAILED")
    ).toBe(true);
  });

  it("T9 无会话通道（评审 C-e）：命中规则 → 结构化拒绝而非死局挂起", async () => {
    let executed = false;
    // 不注入 sessions：挂起无法持久化恢复 → 门必须直接拒绝（不产死卡）
    const { text, events } = await runTrajectory({
      appTools: probeTools(() => {
        executed = true;
      }),
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      resolveApprovalRules: async (): Promise<AppToolApprovalRule[]> => [
        { toolName: "run_probe", riskLevel: "danger", title: "高危探测" },
      ],
    });

    expect(executed).toBe(false);
    expect(text).not.toContain('"type":"tool_approval_requested"');
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_EVAL_FAILED")
    ).toBe(true);
  });

  it("T4 豁免清单：\"*\" 通配规则不辖 finish_task（平台终态工具自带确认语义）", async () => {
    const { events } = await runTrajectory({
      steps: [{ finishReason: "stop", usage: { inputTokens: 100, outputTokens: 10 } }],
      // insufficient_data 无产物证据要求（completed 会触发不变量门转 natural——
      // 那是另一条轨迹的职责，见 T4 原用例）；本轨迹只验证终态工具不经审批门
      callFinishTask: { status: "insufficient_data" },
      finishUsage: { inputTokens: 100, outputTokens: 10 },
      resolveApprovalRules: async () => [
        { toolName: "*", riskLevel: "warning", title: "全量审批" }, // 通配也辖不到平台终态工具
      ],
    });

    const finishEvent = events.find((e) => e.type === "task_finish") as
      | Extract<HarnessEvent, { type: "task_finish" }>
      | undefined;
    expect(finishEvent).toMatchObject({ termination: "explicit", status: "insufficient_data" });
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_SUSPENDED")
    ).toBe(false);
  });

  it("T6 env off（评审 R4）：LLM_TOOL_APPROVAL=off → 门旁路直执行", async () => {
    process.env.LLM_TOOL_APPROVAL = "off";
    let executed = false;
    const { events } = await runTrajectory({
      appTools: {
        run_probe: {
          description: "高危探测工具",
          inputSchema: jsonSchema({ type: "object", properties: {} }),
          execute: async () => {
            executed = true;
            return { ok: true };
          },
        },
      },
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      resolveApprovalRules: async () => [{ toolName: "run_probe", riskLevel: "danger", title: "高危探测" }],
    });

    expect(executed).toBe(true);
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_SUSPENDED")
    ).toBe(false);
    expect(
      events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_DISABLED")
    ).toBe(true);
  });

  it("T7 陈旧裁决（评审 R4）：id 不配对 → 忽略裁决、pending 保留、PENDING 段注入", async () => {
    const store = new Map<string, Record<string, unknown>>();
    const sessions: SessionContextStore = {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    };
    const rule: AppToolApprovalRule = { toolName: "run_probe", riskLevel: "danger", title: "高危探测" };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    await runTrajectory({
      appTools: probeTools(),
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
    });
    await flush();
    const pending = (
      store.get("sess_eval") as { pendingToolApproval?: { id: string } } | undefined
    )?.pendingToolApproval;

    const { args: args2, text: text2 } = await runTrajectory({
      appTools: probeTools(),
      steps: [{ finishReason: "stop", usage: { inputTokens: 100, outputTokens: 10 } }],
      sessions,
      resolveApprovalRules: async () => [rule],
      body: { toolApprovalDecision: { id: `stale-${pending?.id ?? "x"}`, decision: "approved" } },
    });

    const system2 = String((args2 as { system?: string }).system);
    expect(system2).toContain("PENDING [run_probe]");
    expect(system2).not.toContain("APPROVED");
    // pending 保留（未配对的裁决不消费——审批必须显式且匹配）
    expect(
      (store.get("sess_eval") as { pendingToolApproval?: { id: string } }).pendingToolApproval?.id
    ).toBe(pending?.id);
    void text2;
  });

  it("T8 awaiting（评审 R1）：无显式裁决打字回复 → PENDING 段 + 刷新卡重发 + pending 保留", async () => {
    const store = new Map<string, Record<string, unknown>>();
    const sessions: SessionContextStore = {
      async getContext(sessionId) {
        return (store.get(sessionId) ?? {}) as never;
      },
      async updateContext(sessionId, patch) {
        store.set(sessionId, { ...(store.get(sessionId) ?? {}), ...patch });
      },
    };
    const rule: AppToolApprovalRule = { toolName: "run_probe", riskLevel: "danger", title: "高危探测" };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    await runTrajectory({
      appTools: probeTools(),
      steps: [{ toolCalls: ["run_probe"], finishReason: "tool-calls", usage: { inputTokens: 100, outputTokens: 10 } }],
      invokeTools: true,
      sessions,
      resolveApprovalRules: async () => [rule],
    });
    await flush();
    const pending = (
      store.get("sess_eval") as { pendingToolApproval?: { id: string } } | undefined
    )?.pendingToolApproval;

    const { args: args2, text: text2 } = await runTrajectory({
      appTools: probeTools(),
      steps: [{ text: "我先补充一点背景信息", finishReason: "stop", usage: { inputTokens: 100, outputTokens: 10 } }],
      sessions,
      resolveApprovalRules: async () => [rule],
      body: { messages: [{ role: "user", content: "补充背景" }] },
    });

    const system2 = String((args2 as { system?: string }).system);
    expect(system2).toContain("PENDING [run_probe]");
    // R1 刷新卡：同 id 重发（最新消息上保持可裁决，解「打字关卡死锁」）
    expect(text2).toContain('"type":"tool_approval_requested"');
    expect(
      (store.get("sess_eval") as { pendingToolApproval?: { id: string } }).pendingToolApproval?.id
    ).toBe(pending?.id);
  });
});

/** spike/T6-T8 共用的最小探测工具工厂（execute 可计数） */
function probeTools(onExecute?: () => void): Record<string, LlmTool> {
  return {
    run_probe: {
      description: "高危探测工具",
      inputSchema: jsonSchema({ type: "object", properties: {} }),
      execute: async () => {
        onExecute?.();
        return { ok: true };
      },
    },
  };
}
