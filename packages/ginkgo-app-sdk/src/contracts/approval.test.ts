import { describe, it, expect } from "vitest";
import {
  evaluateApprovalRule,
  auditApprovalRules,
  compileApprovalPattern,
  findApprovalRuleById,
  matchApprovalRuleForTool,
  type AppApprovalRuleJson,
} from "./approval";
import type { AppToolApprovalRule } from "./client";

/**
 * approval DSL 纯 JSON 收敛（TASK-119 / RFC-2 Q6.1）词汇冻结断言：
 * - evaluator：argsMatch JSON 判定，异常 fail-closed 拦截并带 reason（G6 服务端口径）；
 * - audit：四面共用分类器（data / conditionForm / issues），reject 级 = 安装期拒绝不降级；
 * - findApprovalRuleById：policy.approvalRuleId ↔ rules[].id 双向可解析。
 */

const jsonRule = (over: Partial<AppApprovalRuleJson>): AppApprovalRuleJson => ({
  toolName: "run_command",
  riskLevel: "danger",
  title: "高危命令审批",
  ...over,
});

describe("evaluateApprovalRule（服务端口径：异常 fail-closed）", () => {
  it("工具名不匹配 → 放行 tool-not-matched；通配 * 辖任意工具", () => {
    expect(evaluateApprovalRule(jsonRule({}), "write_file", {})).toEqual({
      intercept: false,
      reason: "tool-not-matched",
    });
    expect(evaluateApprovalRule(jsonRule({ toolName: "*" }), "write_file", {}).intercept).toBe(
      true
    );
  });

  it("无条件声明 → 全量拦截（unconditional-rule，声明语义）", () => {
    expect(evaluateApprovalRule(jsonRule({}), "run_command", { command: "ls" })).toEqual({
      intercept: true,
      reason: "unconditional-rule",
    });
  });

  it("argsMatch 命中 / 未命中 / 参数缺省 三分支 reason 明确", () => {
    const rule = jsonRule({
      argsMatch: { field: "command", pattern: "\\brm\\s+-[rf]{1,2}\\b", flags: "i" },
    });
    expect(evaluateApprovalRule(rule, "run_command", { command: "rm -rf dist" })).toEqual({
      intercept: true,
      reason: "args-match-hit",
    });
    expect(evaluateApprovalRule(rule, "run_command", { command: "npm test" })).toEqual({
      intercept: false,
      reason: "args-match-miss",
    });
    // 参数缺省 = 规则不适用（既有语义），非 fail-open 声明
    expect(evaluateApprovalRule(rule, "run_command", {})).toEqual({
      intercept: false,
      reason: "args-field-absent",
    });
    expect(evaluateApprovalRule(rule, "run_command", undefined)).toEqual({
      intercept: false,
      reason: "args-field-absent",
    });
  });

  it("非法 pattern → fail-closed 拦截并带 reason（G6 反转：服务端闸异常=拦截）", () => {
    const decision = evaluateApprovalRule(
      jsonRule({ argsMatch: { field: "command", pattern: "([" } }),
      "run_command",
      { command: "ls" }
    );
    expect(decision.intercept).toBe(true);
    expect(decision.reason).toBe("fail-closed-invalid-pattern");
    expect(decision.detail).toContain("pattern 编译失败");
  });

  it("形状残缺规则 → fail-closed 拦截（invalid-rule）", () => {
    expect(
      evaluateApprovalRule(jsonRule({ toolName: "" }), "run_command", { command: "ls" })
        .reason
    ).toBe("fail-closed-invalid-rule");
    expect(
      evaluateApprovalRule(
        jsonRule({ argsMatch: { field: "", pattern: "." } }),
        "run_command",
        { command: "ls" }
      ).reason
    ).toBe("fail-closed-invalid-rule");
  });

  it("g / y 标志被剥离（逐次求值无 lastIndex 状态）；越界 flags 拒绝", () => {
    const rule = jsonRule({ argsMatch: { field: "command", pattern: "rm", flags: "gi" } });
    expect(evaluateApprovalRule(rule, "run_command", { command: "rm x" }).intercept).toBe(true);
    expect(evaluateApprovalRule(rule, "run_command", { command: "rm x" }).intercept).toBe(true);
    expect(compileApprovalPattern("a", "ims").ok).toBe(true);
    expect(compileApprovalPattern("a", "dx").ok).toBe(false);
  });
});

describe("auditApprovalRules（四面共用分类器）", () => {
  it("纯 JSON 规则进 data 且原样（id/toolName/argsMatch 保留）", () => {
    const rule = jsonRule({
      id: "general.high-risk-command",
      argsMatch: { field: "command", pattern: "\\bkill\\b" },
      defaultRejectFeedback: "已拒绝",
    });
    const audit = auditApprovalRules([rule]);
    expect(audit.data).toEqual([rule]);
    expect(audit.conditionForm).toHaveLength(0);
    expect(audit.issues).toHaveLength(0);
  });

  it("condition+argsMatch 并存 → data 面 = argsMatch（condition 剥离），conditionForm 记录", () => {
    const rule = {
      toolName: "run_command",
      riskLevel: "danger",
      title: "t",
      condition: () => true,
      argsMatch: { field: "command", pattern: "rm" },
    } satisfies AppToolApprovalRule;
    const audit = auditApprovalRules([rule]);
    expect(audit.data).toHaveLength(1);
    expect(audit.data[0]).not.toHaveProperty("condition");
    expect(audit.data[0].argsMatch).toEqual({ field: "command", pattern: "rm" });
    expect(audit.conditionForm).toHaveLength(1);
    expect(audit.issues).toHaveLength(0);
  });

  it("仅 condition 函数态 → reject 级 + 升级指引（不进 data）", () => {
    const audit = auditApprovalRules([
      { toolName: "run_command", riskLevel: "danger", title: "t", condition: () => true },
    ]);
    expect(audit.data).toHaveLength(0);
    expect(audit.conditionForm).toHaveLength(1);
    expect(audit.issues).toHaveLength(1);
    expect(audit.issues[0].severity).toBe("reject");
    expect(audit.issues[0].code).toBe("condition-not-serializable");
    expect(audit.issues[0].message).toContain("argsMatch");
    expect(audit.issues[0].message).toContain("迁移");
  });

  it("非法 pattern / 形状残缺 / 重复 id → reject 级问题（安装期拒绝不降级 F4.3）", () => {
    const audit = auditApprovalRules([
      jsonRule({ argsMatch: { field: "command", pattern: "([" } }),
      { toolName: "", riskLevel: "danger", title: "t" },
      jsonRule({ riskLevel: "extreme" as never }),
      jsonRule({ id: "dup" }), // 合法规则本体（重复对的第一个）→ 进 data
      jsonRule({ id: "dup" }), // 重复者 → reject，不进 data
    ]);
    expect(audit.data).toHaveLength(1);
    expect(audit.issues.map((issue) => issue.code)).toEqual([
      "invalid-args-match",
      "invalid-shape",
      "invalid-shape",
      "duplicate-id",
    ]);
    expect(audit.issues.every((issue) => issue.severity === "reject")).toBe(true);
    expect(audit.issues.find((issue) => issue.code === "duplicate-id")?.message).toContain("唯一");
  });

  it("词汇外字段 → warn 级（放行 + 告警，向前兼容）", () => {
    const audit = auditApprovalRules([
      { ...jsonRule({}), legacyHint: "x" } as unknown as AppToolApprovalRule,
    ]);
    expect(audit.data).toHaveLength(1);
    expect(audit.issues).toHaveLength(1);
    expect(audit.issues[0]).toMatchObject({ code: "unknown-field", severity: "warn" });
  });

  it("非数组 / 非对象条目容错（不抛错，逐条 reject）", () => {
    expect(auditApprovalRules(undefined)).toEqual({ data: [], conditionForm: [], issues: [] });
    const audit = auditApprovalRules(["nope", null, 42]);
    expect(audit.data).toHaveLength(0);
    expect(audit.issues).toHaveLength(3);
    expect(audit.issues.every((issue) => issue.code === "invalid-shape")).toBe(true);
  });
});

describe("findApprovalRuleById（Q6.1 双向可解析）", () => {
  const rules: AppToolApprovalRule[] = [
    jsonRule({ id: "general.high-risk-command", argsMatch: { field: "command", pattern: "a" } }),
    jsonRule({}),
  ];
  it("policy.approvalRuleId → 命中唯一规则；悬空引用 → undefined", () => {
    expect(findApprovalRuleById(rules, "general.high-risk-command")?.toolName).toBe(
      "run_command"
    );
    expect(findApprovalRuleById(rules, "missing")).toBeUndefined();
    expect(findApprovalRuleById(undefined, "x")).toBeUndefined();
  });
});

describe("matchApprovalRuleForTool（工具面审批门数组级求值，A1-a）", () => {
  const toolRule = (over: Partial<AppToolApprovalRule>): AppToolApprovalRule => ({
    toolName: "run_command",
    riskLevel: "danger",
    title: "高危命令审批",
    ...over,
  });

  it("first-match-wins：声明序即优先级；无辖此工具的规则 → undefined", () => {
    const rules: AppToolApprovalRule[] = [
      jsonRule({ argsMatch: { field: "command", pattern: "rm" } }),
      jsonRule({}), // 无条件 = 全量拦截，但 first-match-wins 下不可达
    ];
    const verdict = matchApprovalRuleForTool(rules, "run_command", { command: "npm ci" });
    // 第一条 argsMatch 未命中即裁决（第二条全量规则不参与）
    expect(verdict?.decision).toEqual({ intercept: false, reason: "args-match-miss" });

    expect(matchApprovalRuleForTool(rules, "write_file", {})).toBeUndefined();
    expect(matchApprovalRuleForTool(undefined, "run_command", {})).toBeUndefined();
    expect(matchApprovalRuleForTool([], "run_command", {})).toBeUndefined();
  });

  it("通配 * 辖任意工具（声明序内参与裁决）", () => {
    const rules: AppToolApprovalRule[] = [jsonRule({ toolName: "*" })];
    expect(matchApprovalRuleForTool(rules, "browser_click", {})?.decision).toEqual({
      intercept: true,
      reason: "unconditional-rule",
    });
  });

  it("condition 函数态（dev 形态）：真值 → condition-hit；假值 → condition-miss", () => {
    const rules: AppToolApprovalRule[] = [
      toolRule({ condition: (args) => String(args?.["command"] ?? "").includes("sudo") }),
    ];
    expect(
      matchApprovalRuleForTool(rules, "run_command", { command: "sudo rm x" })?.decision
    ).toEqual({ intercept: true, reason: "condition-hit" });
    expect(
      matchApprovalRuleForTool(rules, "run_command", { command: "ls" })?.decision
    ).toEqual({ intercept: false, reason: "condition-miss" });
  });

  it("condition 抛错 → fail-closed-condition（服务端闸口径；渲染面 fail-open 是有意两面）", () => {
    const rules: AppToolApprovalRule[] = [
      toolRule({
        condition: () => {
          throw new Error("boom");
        },
      }),
    ];
    const verdict = matchApprovalRuleForTool(rules, "run_command", { command: "ls" });
    expect(verdict?.decision.intercept).toBe(true);
    expect(verdict?.decision.reason).toBe("fail-closed-condition");
    expect(verdict?.decision.detail).toContain("boom");
  });

  it("condition 存在但 args undefined → 落 JSON 数据面；args 在场时 condition 优先", () => {
    const rules: AppToolApprovalRule[] = [
      toolRule({
        condition: () => true,
        argsMatch: { field: "command", pattern: "rm" },
      }),
    ];
    // args undefined：条件不可判定 → argsMatch 数据面 → 字段缺省 = 规则不适用
    expect(matchApprovalRuleForTool(rules, "run_command", undefined)?.decision).toEqual({
      intercept: false,
      reason: "args-field-absent",
    });
    // args = {}（truthy）：与渲染面同语义，condition 参与裁决并优先于 argsMatch
    expect(
      matchApprovalRuleForTool(rules, "run_command", {})?.decision
    ).toEqual({ intercept: true, reason: "condition-hit" });
    expect(
      matchApprovalRuleForTool(rules, "run_command", { command: "ls" })?.decision
    ).toEqual({ intercept: true, reason: "condition-hit" });
  });

  it("纯 JSON 规则复用 evaluateApprovalRule（含 pattern 非法 fail-closed）", () => {
    const rules: AppApprovalRuleJson[] = [
      jsonRule({ argsMatch: { field: "command", pattern: "(" } }),
    ];
    const verdict = matchApprovalRuleForTool(rules, "run_command", { command: "ls" });
    expect(verdict?.decision.intercept).toBe(true);
    expect(verdict?.decision.reason).toBe("fail-closed-invalid-pattern");
  });
});
