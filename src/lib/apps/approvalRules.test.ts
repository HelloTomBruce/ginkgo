import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AppToolApprovalRule } from "@ginkgolab/app-sdk";
import {
  matchesApprovalRule,
  resetApprovalRuleWarningsForTesting,
} from "./approvalRules";

/**
 * 审批规则求值（宿主唯一实现）：
 * - condition（workspace 源码形态）优先；
 * - argsMatch（可序列化声明）在安装/种子/客户端投影形态下承担同一判定；
 * - 条件求值异常一律「不拦截」降级（审批闸门不能因声明写错而全量弹窗）。
 */

const baseRule = (over: Partial<AppToolApprovalRule>): AppToolApprovalRule => ({
  toolName: "run_command",
  riskLevel: "danger",
  title: "高危命令审批",
  ...over,
});

beforeEach(() => resetApprovalRuleWarningsForTesting());
afterEach(() => vi.restoreAllMocks());

describe("matchesApprovalRule", () => {
  it("工具名不匹配 → 不拦截；通配 * 匹配任意工具", () => {
    expect(matchesApprovalRule(baseRule({}), "write_file", {})).toBe(false);
    expect(matchesApprovalRule(baseRule({ toolName: "*" }), "write_file", {})).toBe(true);
  });

  it("无任何条件声明 → 全量拦截", () => {
    expect(matchesApprovalRule(baseRule({}), "run_command", { command: "ls" })).toBe(true);
  });

  it("argsMatch 命中才拦截（等价于原 condition 语义）", () => {
    const rule = baseRule({
      argsMatch: {
        field: "command",
        pattern: "\\brm\\s+-[rf]{1,2}\\b|\\bgit\\s+reset\\s+--hard\\b",
        flags: "i",
      },
    });
    expect(matchesApprovalRule(rule, "run_command", { command: "rm -rf dist" })).toBe(true);
    expect(matchesApprovalRule(rule, "run_command", { command: "GIT RESET --HARD" })).toBe(true);
    expect(matchesApprovalRule(rule, "run_command", { command: "npm test" })).toBe(false);
    // 参数缺省 = 规则不适用（与 String(args.command || "") 的原语义一致）
    expect(matchesApprovalRule(rule, "run_command", {})).toBe(false);
    expect(matchesApprovalRule(rule, "run_command", undefined)).toBe(false);
  });

  it("condition 优先于 argsMatch（源码形态保留最精确表达）", () => {
    const rule = baseRule({
      condition: () => false,
      argsMatch: { field: "command", pattern: "." },
    });
    expect(matchesApprovalRule(rule, "run_command", { command: "rm -rf /" })).toBe(false);
  });

  it("condition 抛错 → 不拦截且只告警一次（不阻断消息渲染）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rule = baseRule({
      condition: () => {
        throw new Error("boom");
      },
    });
    expect(matchesApprovalRule(rule, "run_command", { command: "x" })).toBe(false);
    expect(matchesApprovalRule(rule, "run_command", { command: "y" })).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("非法正则 → 不拦截（降级而非抛错）", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rule = baseRule({ argsMatch: { field: "command", pattern: "([" } });
    expect(matchesApprovalRule(rule, "run_command", { command: "rm -rf x" })).toBe(false);
  });

  it("g / y 标志被剔除（逐次求值不带 lastIndex 状态）", () => {
    const rule = baseRule({
      argsMatch: { field: "command", pattern: "rm", flags: "gi" },
    });
    expect(matchesApprovalRule(rule, "run_command", { command: "rm x" })).toBe(true);
    expect(matchesApprovalRule(rule, "run_command", { command: "rm x" })).toBe(true);
  });
});
