import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  auditApprovalRules,
  evaluateApprovalRule,
  findApprovalRuleById,
  type AppApprovalRuleJson,
} from "@ginkgolab/app-sdk";
import type { AppClientContract, AppToolApprovalRule } from "@ginkgolab/app-sdk";
import {
  buildClientProjection,
  resetProjectionApprovalWarningsForTesting,
} from "./clientProjection";
import { assertAppHandshake, type HandshakeManifestData } from "./appHandshake";
import {
  matchesApprovalRule,
  resetApprovalRuleWarningsForTesting,
} from "./approvalRules";

/**
 * approval DSL 三形态一致性测试矩阵（TASK-119 / RFC-2 Q6.1）。
 *
 * 三形态：
 * - **dev workspace**：源码全量契约（规则可携带 condition 函数态，deprecated）；
 * - **install**：安装/升级校验面收到的纯数据 manifest（HandshakeManifestData）；
 * - **seed**：种子清单（与 install 同构的纯 JSON 形态）。
 *
 * 矩阵断言：
 * 1. 同一 rule JSON（数据面）在 dev/install/seed 三形态下 evaluator 判定一致；
 * 2. condition 函数态在三形态的处置分化：dev 运行兼容（宿主求值）/ install 结构化
 *    拒绝 + 升级指引 / 投影显式拒绝（不再静默退化为「全量拦截」）；
 * 3. 无效 pattern 三形态拒绝断言：install 拒装（F4.3 不降级）/ 投影丢弃 + 告警 /
 *    服务端 evaluator fail-closed（G6 升格口径）；
 * 4. Q6.1 词汇同一性：policy.approvalRuleId ↔ rules[].id 双向可解析。
 */

// ── 形态模拟 ──────────────────────────────────────────────────────────────

/** dev workspace 形态：源码声明的全量契约（函数态存活） */
const devForm = (rules: AppToolApprovalRule[]): AppClientContract["approvalRules"] => rules;

/** install/seed 形态：纯数据 JSON（序列化往返证明可承载面） */
const jsonForm = (rules: AppToolApprovalRule[]): AppApprovalRuleJson[] =>
  auditApprovalRules(JSON.parse(JSON.stringify(rules)) as unknown[]).data;

/** install 握手输入（mock/legacy 通道同构：manifest 携带 approvalRules 声明） */
const handshakeInput = (rules: AppToolApprovalRule[]): HandshakeManifestData => ({
  id: "acme",
  name: "Acme 应用",
  version: "1.0.0",
  engines: { platform: ">=0.3.0 <0.4.0" },
  clientAbi: 2,
  permissions: ["workspace.read"],
  approvalRules: rules,
});

const handshakeConfig = { apps: [] } as Parameters<typeof assertAppHandshake>[1];
/** 安装握手默认选项：声明权限已确认（矩阵聚焦审批规则校验本身，屏蔽权限差量 409） */
const handshakeOptions = { acknowledgedPermissions: ["workspace.read"] as const };

// ── 共享夹具 ──────────────────────────────────────────────────────────────

/** 同一份规则 JSON（三形态一致性断言的输入；app-general 高危命令规则同构） */
const SHARED_RULE_JSON: AppApprovalRuleJson = {
  id: "acme.high-risk-command",
  toolName: "run_command",
  riskLevel: "danger",
  title: "高危终端命令审批",
  argsMatch: {
    field: "command",
    pattern: "\\brm\\s+-[rf]{1,2}\\b|\\bgit\\s+reset\\s+--hard\\b",
    flags: "i",
  },
  defaultRejectFeedback: "已拒绝执行高危命令",
};

const probeArgsList = [
  { command: "rm -rf dist" },
  { command: "GIT RESET --HARD" },
  { command: "npm test" },
  {},
  undefined,
] as const;

beforeEach(() => {
  resetApprovalRuleWarningsForTesting();
  resetProjectionApprovalWarningsForTesting();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── 矩阵 1：同一 rule JSON 三形态 evaluator 判定一致 ─────────────────────

describe("矩阵 1 · 同一 rule JSON 三形态 evaluator 判定一致", () => {
  const evaluateAll = (rules: AppApprovalRuleJson[]) =>
    probeArgsList.map((args) =>
      evaluateApprovalRule(rules[0], "run_command", args as Record<string, unknown>)
    );

  it("dev / install / seed 形态各自审计后求值，判定逐 probe 相等", () => {
    const dev = evaluateAll(auditApprovalRules(devForm([SHARED_RULE_JSON])).data);
    const install = evaluateAll(jsonForm([SHARED_RULE_JSON]));
    const seed = evaluateAll(jsonForm([SHARED_RULE_JSON])); // seed 与 install 同构纯 JSON
    expect(dev).toEqual(install);
    expect(dev).toEqual(seed);

    // 判定本体语义抽查：命中/未命中/参数缺省三分支与宿主渲染面既有语义一致
    expect(dev.map((decision) => decision.intercept)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(dev[0].reason).toBe("args-match-hit");
    expect(dev[2].reason).toBe("args-match-miss");
    expect(dev[4].reason).toBe("args-field-absent");
  });

  it("与宿主渲染面（matchesApprovalRule）的数据态判定一致（两面同源）", () => {
    const rule = SHARED_RULE_JSON as AppToolApprovalRule;
    probeArgsList.forEach((args, index) => {
      expect(
        matchesApprovalRule(rule, "run_command", args as Record<string, unknown>)
      ).toBe(evaluateApprovalRule(SHARED_RULE_JSON, "run_command", args as Record<string, unknown>).intercept);
      void index;
    });
  });

  it("纯 JSON 规则跨 JSON.parse(JSON.stringify) 往返无损（install/seed 承载面证明）", () => {
    const roundTripped = JSON.parse(JSON.stringify(SHARED_RULE_JSON)) as AppApprovalRuleJson;
    probeArgsList.forEach((args) => {
      expect(
        evaluateApprovalRule(roundTripped, "run_command", args as Record<string, unknown>)
      ).toEqual(evaluateApprovalRule(SHARED_RULE_JSON, "run_command", args as Record<string, unknown>));
    });
  });

  it("无条件声明规则（全量拦截语义）三形态一致", () => {
    const unconditional: AppApprovalRuleJson = {
      toolName: "write_file",
      riskLevel: "warning",
      title: "核心文件覆写确认",
    };
    for (const rules of [
      auditApprovalRules(devForm([unconditional])).data,
      jsonForm([unconditional]),
    ]) {
      expect(evaluateApprovalRule(rules[0], "write_file", { path: "x" })).toEqual({
        intercept: true,
        reason: "unconditional-rule",
      });
    }
  });
});

// ── 矩阵 2：condition 函数态的形态分化处置 ───────────────────────────────

describe("矩阵 2 · condition 函数态：dev 兼容 / install 拒绝 + 指引 / 投影显式拒绝", () => {
  const conditionOnlyRule: AppToolApprovalRule = {
    id: "acme.legacy-condition",
    toolName: "run_command",
    riskLevel: "danger",
    title: "旧条件声明（函数态）",
    condition: (args) => String(args.command ?? "").includes("rm"),
  };

  it("dev 形态：workspace 运行仍兼容（宿主求值 condition 优先，deprecated 保留）", () => {
    const audit = auditApprovalRules(devForm([conditionOnlyRule]));
    expect(audit.conditionForm).toHaveLength(1);
    expect(audit.data).toHaveLength(0); // 不进数据面（不可序列化）
    // dev 运行面（宿主唯一求值实现，未改动）继续按 condition 判定：
    expect(matchesApprovalRule(conditionOnlyRule, "run_command", { command: "rm -rf x" })).toBe(true);
    expect(matchesApprovalRule(conditionOnlyRule, "run_command", { command: "ls" })).toBe(false);
  });

  it("install 形态：安装握手结构化拒绝 + argsMatch 升级指引（不降级安装）", () => {
    const verdict = assertAppHandshake(
      handshakeInput([conditionOnlyRule]),
      handshakeConfig,
      handshakeOptions
    );
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.code).toBe("install_failed");
    expect(verdict.approvalIssues?.[0]?.code).toBe("condition-not-serializable");
    expect(verdict.approvalIssues?.[0]?.severity).toBe("reject");
    expect(verdict.message).toContain("argsMatch");
    expect(verdict.message).toContain("安装期拒绝不降级");
  });

  it("投影形态：显式拒绝（丢弃 + 告警指引），不再静默退化为全量拦截壳", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      approvalRules: [conditionOnlyRule],
    });
    // 规则不进投影（旧行为 = 留下无条件壳 → 客户端全量拦截；已消除）
    const projected = projection.approvalRules ?? [];
    expect(projected).toHaveLength(0);
    const degradedShell = projected.find(
      (rule) => !rule.argsMatch && typeof rule.condition !== "function"
    );
    expect(degradedShell).toBeUndefined();
    // 显式告警 + 升级指引
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("condition");
    expect(String(warn.mock.calls[0]?.[0])).toContain("argsMatch");
  });

  it("condition+argsMatch 并存：install/投影面以 argsMatch 为权威（数据面存活）", () => {
    const dualRule: AppToolApprovalRule = {
      ...conditionOnlyRule,
      id: "acme.dual-form",
      argsMatch: { field: "command", pattern: "\\bgit\\s+push\\b" },
    };
    // install：argsMatch 合法 → 不拒绝（condition 仅 dev 运行兼容）
    expect(assertAppHandshake(handshakeInput([dualRule]), handshakeConfig, handshakeOptions).ok).toBe(true);
    // 投影：数据面 = argsMatch，判定与 dev condition 语义分轨（JSON 形态权威面）
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      approvalRules: [dualRule],
    });
    expect(projection.approvalRules).toHaveLength(1);
    expect(projection.approvalRules?.[0]?.argsMatch).toEqual({
      field: "command",
      pattern: "\\bgit\\s+push\\b",
    });
    expect(evaluateApprovalRule(projection.approvalRules![0], "run_command", { command: "git push --force" })).toEqual({
      intercept: true,
      reason: "args-match-hit",
    });
  });
});

// ── 矩阵 3：无效 pattern 三形态拒绝（不降级） ────────────────────────────

describe("矩阵 3 · 无效 pattern：install 拒装 / 投影丢弃告警 / evaluator fail-closed", () => {
  const brokenPatternRule: AppToolApprovalRule = {
    id: "acme.broken-pattern",
    toolName: "run_command",
    riskLevel: "danger",
    title: "非法正则规则",
    argsMatch: { field: "command", pattern: "([" },
  };

  it("install 形态：安装握手结构化拒绝（invalid-args-match），不降级「不拦截」", () => {
    const verdict = assertAppHandshake(
      handshakeInput([brokenPatternRule]),
      handshakeConfig,
      handshakeOptions
    );
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.code).toBe("install_failed");
    expect(verdict.approvalIssues?.[0]?.code).toBe("invalid-args-match");
    expect(verdict.approvalIssues?.[0]?.severity).toBe("reject");
    expect(verdict.message).toContain("pattern 编译失败");
  });

  it("投影形态：该规则失效（丢弃 + 显式告警），不是静默放行也不是全量拦截壳", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      approvalRules: [brokenPatternRule],
    });
    expect(projection.approvalRules ?? []).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("pattern 编译失败");
  });

  it("seed 形态（同构纯 JSON 审计）：reject 级问题 = 种子构建期拒绝依据（不静默放行）", () => {
    // seed 清单按声明原样承载（非法 pattern 是合法 JSON，可被序列化）——审计在消费面分类
    const seedDeclaration = JSON.parse(
      JSON.stringify([brokenPatternRule])
    ) as unknown[];
    const audit = auditApprovalRules(seedDeclaration);
    expect(audit.data).toHaveLength(0);
    expect(audit.issues[0]).toMatchObject({
      code: "invalid-args-match",
      severity: "reject",
    });
  });

  it("服务端 evaluator 口径：非法 pattern 任何 args 下都 fail-closed 拦截并带 reason", () => {
    for (const args of [{ command: "ls" }, {}, undefined]) {
      const decision = evaluateApprovalRule(
        brokenPatternRule,
        "run_command",
        args as Record<string, unknown>
      );
      expect(decision.intercept).toBe(true);
      expect(decision.reason).toBe("fail-closed-invalid-pattern");
    }
  });
});

// ── 矩阵 4：Q6.1 词汇同一性（approvalRuleId ↔ rules[].id 双向可解析） ────

describe("矩阵 4 · Q6.1：approvalRuleId 词汇同一性", () => {
  it("policy.approvalRuleId → 规则 id 双向解析（dev/install/seed 三形态同词汇）", () => {
    const POLICY_APPROVAL_RULE_ID = "acme.high-risk-command"; // ExecutionPolicy.approvalRuleId 引用值
    for (const rules of [
      auditApprovalRules(devForm([SHARED_RULE_JSON as AppToolApprovalRule])).data,
      jsonForm([SHARED_RULE_JSON as AppToolApprovalRule]),
    ]) {
      const resolved = findApprovalRuleById(rules, POLICY_APPROVAL_RULE_ID);
      expect(resolved?.id).toBe(POLICY_APPROVAL_RULE_ID);
      expect(resolved?.toolName).toBe("run_command");
    }
    // 悬空引用 → undefined（执法处置归 policy evaluator 卡，本原语只管解析）
    expect(findApprovalRuleById(jsonForm([SHARED_RULE_JSON as AppToolApprovalRule]), "nope")).toBeUndefined();
  });

  it("重复 id 在 install 形态被结构化拒绝（双向可解析的前提 = 应用内唯一）", () => {
    const verdict = assertAppHandshake(
      handshakeInput([
        SHARED_RULE_JSON as AppToolApprovalRule,
        { ...SHARED_RULE_JSON, toolName: "write_file", title: "另一条" } as AppToolApprovalRule,
      ]),
      handshakeConfig,
      handshakeOptions
    );
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.approvalIssues?.[0]?.code).toBe("duplicate-id");
  });
});
