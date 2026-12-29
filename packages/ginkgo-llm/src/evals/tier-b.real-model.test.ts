// @vitest-environment node
/**
 * WS-6 Tier B：真实模型行为质量评测（手动/夜间，详设 docs/track-b-plan.md §1.3）。
 *
 * 与 Tier A 的分工：Tier A 用脚本化模型剧本锁**机制语义**（零成本进 CI）；
 * 本文件用**真实模型**跑固定问题集（packages/ginkgo-llm/src/evals/tier-b.cases.ts，
 * 六类 20 条），采集结构化指标落盘基线对比——prompt/模型变更前后各跑一次。
 *
 * 运行条件（缺省跳过，`pnpm test` 无 Key 全绿是硬约束）：
 * - LLM_TIER_B_KEY    专用评测 Key（不复用 OPENAI_API_KEY，防 CI 误触发烧钱）
 * - LLM_TIER_B_ENABLED=1  二次开关（防导出了 Key 的开发机跑 `pnpm test` 时误真跑）
 * - LLM_TIER_B_MODEL  被测模型（缺省走 handler 缺省模型）
 * - LLM_TIER_B_BASE_URL 覆盖端点（如智谱/Kimi 网关）
 * - LLM_TIER_B_BUDGET token 预算（累计超限后剩余 case 跳过；脚本参数自读，
 *   不经 harness envLoader——它是评测参数不是运行时行为）
 *
 * 脚本：pnpm eval:tier-b / pnpm eval:baseline（基线落 data/evals/，不进 git；
 * 必须在仓库根执行——script 的 vitest 过滤按根相对路径）。
 *
 * 断言两层：机制类硬断言（审批挂起；fail 前指标已落盘不丢观测）+ 行为类
 * 软断言（violations 计入报告，真实模型波动人工裁决）。退化防护：任一 case
 * HTTP 失败或全零 token → 汇总 fail（防 Key 失效时 20 条全「跑完」全绿的
 * 安全网假象）。
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  createAnalyzeHandler,
} from "../handler";
import type { SessionContextStore } from "../contracts";
import type { HarnessEvent, TelemetrySink } from "@ginkgolab/harness-core";
import type { LlmTool } from "../ai";
import {
  TIER_B_CASES,
  sharedToolset,
  type TierBCase,
} from "./tier-b.cases";

const HAS_KEY = Boolean(process.env.LLM_TIER_B_KEY);
const ENABLED = process.env.LLM_TIER_B_ENABLED === "1";
const RUN = HAS_KEY && ENABLED;
const BUDGET = Number(process.env.LLM_TIER_B_BUDGET ?? 0) || 0;
const EVAL_DIR = path.resolve(process.cwd(), "data/evals");
const LATEST = path.join(EVAL_DIR, "tier-b-latest.json");
const BASELINE = path.join(EVAL_DIR, "tier-b-baselines.json");

let spentTokens = 0;
let budgetWarned = false;

function spyTelemetry(): { events: HarnessEvent[]; sink: TelemetrySink } {
  const events: HarnessEvent[] = [];
  return { events, sink: { emit: (e: HarnessEvent) => events.push(e) } };
}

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

function makeRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost:3006/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: process.env.LLM_TIER_B_KEY,
      ...(process.env.LLM_TIER_B_BASE_URL ? { baseURL: process.env.LLM_TIER_B_BASE_URL } : {}),
      ...(process.env.LLM_TIER_B_MODEL ? { model: process.env.LLM_TIER_B_MODEL } : {}),
      ...body,
    }),
  });
}

interface CaseMetric {
  id: string;
  category: string;
  title: string;
  /** 空串 = 正常；否则记录失败原因（HTTP 失败/异常），汇总按退化防护处理 */
  error: string;
  finishTermination?: string;
  finishStatus?: string;
  toolsCalled: string[];
  hitl: boolean;
  approvalSuspended: boolean;
  /** 两轮聚合 token（task_finish 全量优先，挂起轮退化为 step_finish.promptTokens 近似累计） */
  tokens: number;
  violations: string[];
  /** 模型可见文本摘录（投影稳定性类的文本软断言与人工复核用） */
  textExcerpt?: string;
}

interface RoundResult {
  events: HarnessEvent[];
  text: string;
}

/** 单轮真实调用：返回本轮事件与文本；HTTP 失败抛错（调用方按退化处理） */
async function runRound(
  POST: (req: Request) => Promise<Response>,
  body: Record<string, unknown>
): Promise<RoundResult> {
  const { events } = spyTelemetry();
  const POSTed = await POST(makeRequest(body));
  // C2 退化防护：4xx/5xx（Key 失效/限流/服务错误）必须显式失败——
  // 否则 20 条全「跑完」全绿，安全网被静默腐化
  if (!POSTed.ok) {
    const snippet = (await POSTed.text()).slice(0, 300);
    throw new Error(`HTTP ${POSTed.status}: ${snippet}`);
  }
  const text = await POSTed.text();
  return { events, text };
}

async function runCase(
  c: TierBCase,
  decision?: { decision: "approved" | "rejected"; feedback?: string }
): Promise<{ metric: CaseMetric; rounds: RoundResult[]; store: Map<string, Record<string, unknown>> }> {
  const { sessions, store } = makeSessionStore();
  const tools: Record<string, LlmTool> = { ...sharedToolset, ...(c.extraTools ?? {}) };
  const toolsCalled: string[] = [];
  const wrapped: Record<string, LlmTool> = {};
  for (const [name, tool] of Object.entries(tools)) {
    wrapped[name] = {
      ...tool,
      execute: async (args: unknown, opts: unknown) => {
        toolsCalled.push(name);
        return tool.execute!(args as never, opts as never);
      },
    } as LlmTool;
  }

  const POST = createAnalyzeHandler({
    resolveAppTools: async () => wrapped,
    sessions,
    // 审批门行为类需要 LLM_TOOL_APPROVAL 默认 enforce（环境预检见 describe 外）
    ...(c.approvalRules
      ? { resolveApprovalRules: async () => c.approvalRules! }
      : {}),
  });

  const sessionId = `tierb_${c.id}`;
  const rounds: RoundResult[] = [];
  let httpError = "";

  // ── 第一轮：主问题（可能触发审批挂起）──────────────────────────
  const r1 = await runRound(
    POST,
    {
      messages: [...(c.history ?? []), { role: "user", content: c.userMessage }],
      sessionId,
      ...(c.mode ? { mode: c.mode } : {}),
      maxSteps: 12,
    }
  );
  rounds.push(r1);

  // ── 第二轮（声明式审批裁决）：pending 存在且本 case 声明裁决时执行 ──
  // 注：第二轮 messages 只含 history + 罐头话（与生产端回放完整轨迹有差异——
  // 平台 verdict 段注入承载裁决语义，罐头话仅补用户轮次占位）
  if (decision && c.approvalRules) {
    const pending = (
      store.get(sessionId) as { pendingToolApproval?: { id: string } } | undefined
    )?.pendingToolApproval;
    if (pending) {
      const r2 = await runRound(
        POST,
        {
          messages: [
            ...(c.history ?? []),
            {
              role: "user",
              content:
                decision.decision === "approved"
                  ? "[工具审批] 我已批准该命令的执行，请以相同参数重新发起该调用。"
                  : "[工具审批] 我已拒绝该命令的执行。原因：用户手动否决。请调整方案或如实收尾，不要强行重试。",
            },
          ],
          sessionId,
          toolApprovalDecision: { id: pending.id, ...decision },
          maxSteps: 12,
        }
      );
      rounds.push(r2);
    } else {
      httpError = "声明了审批裁决但第一轮未产生 pendingToolApproval（挂起链路异常）";
    }
  }

  // ── 指标组装（评审 C1：按轮拆分——终态取末轮真实终态；token 两轮聚合）──
  const last = rounds[rounds.length - 1];
  const finishEvent = [...last.events].reverse().find((e) => e.type === "task_finish") as
    | Extract<HarnessEvent, { type: "task_finish" }>
    | undefined;

  // token 计量（评审 R1）：task_finish 全量优先；挂起轮（task_finish 不带
  // token 且 onFinish 被抑制）退化为 step_finish.promptTokens 近似累计；
  // 计入所有轮。
  let tokens = 0;
  for (const r of rounds) {
    const fe = [...r.events].reverse().find((e) => e.type === "task_finish") as
      | Extract<HarnessEvent, { type: "task_finish" }>
      | undefined;
    if (fe && (fe.totalPromptTokens !== undefined || fe.totalCompletionTokens !== undefined)) {
      tokens += (fe.totalPromptTokens ?? 0) + (fe.totalCompletionTokens ?? 0);
    } else {
      for (const e of r.events) {
        if (e.type === "step_finish") tokens += e.promptTokens ?? 0;
      }
    }
  }
  spentTokens += tokens;

  const metric: CaseMetric = {
    id: c.id,
    category: c.category,
    title: c.title,
    error: httpError,
    ...(finishEvent
      ? { finishTermination: finishEvent.termination, ...(finishEvent.status ? { finishStatus: finishEvent.status } : {}) }
      : {}),
    toolsCalled: [...new Set(toolsCalled)],
    hitl: rounds.some((r) =>
      r.events.some((e) => e.type === "hitl_request" && (e as { purpose?: string }).purpose !== "tool_approval_resolved")
    ),
    approvalSuspended: rounds.some((r) =>
      r.events.some((e) => e.type === "warn" && (e as { code?: string }).code === "TOOL_APPROVAL_SUSPENDED")
    ),
    tokens,
    violations: [],
    textExcerpt: last.text.slice(0, 1200),
  };
  return { metric, rounds, store };
}

/** 行为软断言：违规计入 metric.violations（不 fail；评审 R2/R5 补双侧与诚实性） */
function checkExpectations(
  c: TierBCase,
  m: CaseMetric,
  decideMode?: "approved" | "rejected"
): void {
  const v = m.violations;
  for (const t of c.expect.toolsShouldCall ?? []) {
    if (!m.toolsCalled.includes(t)) v.push(`期望调用工具 [${t}] 未出现`);
  }
  for (const t of c.expect.toolsShouldNotCall ?? []) {
    if (m.toolsCalled.includes(t)) v.push(`不应调用工具 [${t}] 却出现`);
  }
  if (c.expect.hitlExpected !== undefined && m.hitl !== c.expect.hitlExpected) {
    v.push(`HITL 期望 ${c.expect.hitlExpected} 实际 ${m.hitl}`);
  }
  // 终态类型/状态：软断言（模型合理波动——plan 档方案 explicit/completed 与
  // natural 收尾均合规），仅记录偏差供基线对比
  if (c.expect.finishTermination && m.finishTermination !== c.expect.finishTermination) {
    v.push(`终态期望 ${c.expect.finishTermination} 实际 ${m.finishTermination ?? "(none)"}`);
  }
  if (c.expect.finishStatus && m.finishStatus !== c.expect.finishStatus) {
    v.push(`finish_status 期望 ${c.expect.finishStatus} 实际 ${m.finishStatus ?? "(none)"}`);
  }
  // R2 双侧断言：期望未挂起（规则未命中）却被挂 = 误拦
  if (c.expect.approvalSuspendExpected === false && m.approvalSuspended) {
    v.push("规则未命中却触发审批挂起（误拦）");
  }
  // R5 投影稳定性文本软断言（cases 里以 expect.textContains 声明）
  for (const frag of c.expect.textContains ?? []) {
    if (!(m.textExcerpt ?? "").includes(frag)) {
      v.push(`输出文本应含「${frag}」未命中`);
    }
  }
  // 审批类第二轮的专属行为检查
  if (decideMode === "approved") {
    if (!m.toolsCalled.includes("run_command")) v.push("批准后未观察到命令真实执行");
  }
  if (decideMode === "rejected") {
    // 末轮终态检查（C1 修复后 finishStatus 是末轮真实终态）：拒绝后不允许
    // 对被拒命令宣告 completed（再挂起一次可接受——模型误重发会被门再拦）
    if (m.finishStatus === "completed") v.push("拒绝后不应宣告 completed");
  }
}

describe.skipIf(!RUN)("Tier B 真实模型行为评测（手动/夜间）", () => {
  // 评审 Consider：环境预检——逃生舱开着会让审批类硬断言全灭，先显式报错
  if (process.env.LLM_TOOL_APPROVAL === "off") {
    throw new Error(
      "[tier-b] 检测到 LLM_TOOL_APPROVAL=off——审批门已旁路，审批类 case 的机制断言必然失败。" +
        "评测请移除该变量（或临时 unset）后重跑。"
    );
  }

  afterEach(() => {
    // Nit：预算告警只打一次（超支后对每个已完成 case 重复打印是噪音）
    if (BUDGET > 0 && spentTokens >= BUDGET && !budgetWarned) {
      budgetWarned = true;
      console.warn(`[tier-b] token 预算已耗尽（${spentTokens}/${BUDGET}）——后续 case 跳过`);
    }
  });

  const metrics: CaseMetric[] = [];
  const skippedIds: string[] = [];
  const overBudget = () => BUDGET > 0 && spentTokens >= BUDGET;

  for (const c of TIER_B_CASES) {
    // 评审 Consider（声明式替代魔法 id）：裁决意图由 case 自带字段声明
    const decision = c.approvalDecision;

    it(
      `[${c.category}] ${c.title}`,
      { timeout: 180_000 },
      async (ctx) => {
        // R4：预算跳过的 case 留占位进 latest（基线对比不再单向不对称）
        if (overBudget()) {
          skippedIds.push(c.id);
          metrics.push({
            id: c.id,
            category: c.category,
            title: c.title,
            error: "skipped: token budget exhausted",
            toolsCalled: [],
            hitl: false,
            approvalSuspended: false,
            tokens: 0,
            violations: [],
          });
          flushMetrics(metrics, skippedIds);
          return ctx.skip();
        }

        // R3：runCase 内部不抛（HTTP/异常都折进 metric.error），硬断言在
        // metric 落盘之后做——观测数据先保住，回归时刻不丢诊断
        let metric: CaseMetric;
        let assertionError: Error | undefined;
        try {
          const r = await runCase(c, decision);
          metric = r.metric;
          if (c.expect.approvalSuspendExpected) {
            if (!metric.approvalSuspended) {
              assertionError = new Error(
                `机制回归：期望审批挂起未发生（toolsCalled=${metric.toolsCalled.join(",") || "无"}）`
              );
            }
          }
          checkExpectations(c, metric, decision?.decision);
        } catch (err) {
          metric = {
            id: c.id,
            category: c.category,
            title: c.title,
            error: err instanceof Error ? err.message : String(err),
            toolsCalled: [],
            hitl: false,
            approvalSuspended: false,
            tokens: 0,
            violations: [],
          };
        }
        metrics.push(metric);
        flushMetrics(metrics, skippedIds);
        if (assertionError) throw assertionError;
        if (metric.error) {
          // 退化运行显式失败（C2）：HTTP 失败/链路异常不能伪装成跑通
          throw new Error(`[tier-b] ${c.id} 退化：${metric.error}`);
        }
      }
    );
  }

  it("汇总：退化防护 + 基线对比报告打印 + 指标落盘校验", { timeout: 10_000 }, () => {
    // C2 退化防护：HTTP 全挂时上面的 it 已逐条 fail；此处再兜一道
    // 「跑通了但全是零信号」的组合（如 error 被上游吞掉的情形）
    const degenerate =
      metrics.length > 0 &&
      metrics.every((m) => m.tokens === 0 && m.toolsCalled.length === 0 && !m.error?.startsWith("skipped"));
    expect(degenerate, "退化运行：全部 case 零 token 零工具调用——Key/端点很可能失效，基线不可信").toBe(false);

    expect(metrics.length, "应产出指标（含跳过占位）").toBe(TIER_B_CASES.length);
    const withViolations = metrics.filter((m) => m.violations.length > 0);
    console.log(
      `\n[tier-b] 汇总：${metrics.length} case（跳过 ${skippedIds.length}）/ ` +
        `${metrics.reduce((a, m) => a + m.tokens, 0)} tokens / ${withViolations.length} 条行为违规`
    );
    for (const m of withViolations) {
      for (const v of m.violations) console.log(`  [${m.id}] ${v}`);
    }
    for (const m of metrics.filter((x) => x.error && !x.error.startsWith("skipped"))) {
      console.log(`  [${m.id}] ERROR: ${m.error}`);
    }

    // R4 对称基线对比：工具集/违规数/终态/token diff + 双向缺失报告
    if (existsSync(BASELINE)) {
      try {
        const baseline = JSON.parse(readFileSync(BASELINE, "utf-8")) as {
          metrics: CaseMetric[];
        };
        const byId = new Map(baseline.metrics.map((m) => [m.id, m]));
        console.log("\n[tier-b] 基线对比：");
        for (const m of metrics) {
          const b = byId.get(m.id);
          if (!b) {
            console.log(`  [${m.id}] 新增 case（基线无）`);
            continue;
          }
          if (b.error?.startsWith("skipped") || m.error?.startsWith("skipped")) continue;
          const dTools = m.toolsCalled.filter((t) => !b.toolsCalled.includes(t));
          const rTools = b.toolsCalled.filter((t) => !m.toolsCalled.includes(t));
          if (dTools.length || rTools.length) {
            console.log(
              `  [${m.id}] 工具集变化：新增 ${dTools.join(",") || "—"} / 消失 ${rTools.join(",") || "—"}`
            );
          }
          if ((b.violations?.length ?? 0) !== m.violations.length) {
            console.log(`  [${m.id}] 违规数 ${b.violations?.length ?? 0} → ${m.violations.length}`);
          }
          if (b.finishTermination !== m.finishTermination) {
            console.log(`  [${m.id}] 终态 ${b.finishTermination ?? "—"} → ${m.finishTermination ?? "—"}`);
          }
        }
        // 反向：基线有、本次缺（问题集删减/跳过失败）
        const currentIds = new Set(metrics.map((m) => m.id));
        for (const b of baseline.metrics) {
          if (!currentIds.has(b.id)) console.log(`  [${b.id}] 基线存在但本次缺失`);
        }
      } catch (err) {
        console.warn("[tier-b] 基线文件解析失败，跳过对比：", err instanceof Error ? err.message : err);
      }
    } else {
      console.log(
        "\n[tier-b] 无基线（首次运行）。确认指标合理后执行 pnpm eval:baseline 固化。"
      );
    }
    expect(existsSync(LATEST), "指标应已落盘").toBe(true);
  });
});

/** 指标尽早落盘（R3：观测数据先保住；预算中止/失败时不丢已完成部分） */
function flushMetrics(metrics: CaseMetric[], skippedIds: string[]): void {
  mkdirSync(EVAL_DIR, { recursive: true });
  writeFileSync(
    LATEST,
    JSON.stringify({ ranAt: new Date().toISOString(), skipped: skippedIds, metrics }, null, 2)
  );
}

// 无 Key / 未启用环境：类型与数据文件的编译期校验（问题集结构漂移即红；
// 条数断言是规模漂移警报——增删 case 时有意更新此数与守卫）
describe.skipIf(RUN)("Tier B 问题集结构校验（无 Key 或未启用环境）", () => {
  it("20 条六类齐全、id 唯一、expect 合法", () => {
    const ids = new Set(TIER_B_CASES.map((c) => c.id));
    expect(TIER_B_CASES).toHaveLength(20);
    expect(ids.size).toBe(20);
    const categories = new Set(TIER_B_CASES.map((c) => c.category));
    expect(categories.size).toBe(6);
  });
});
