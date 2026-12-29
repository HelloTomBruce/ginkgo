import { describe, it, expect } from "vitest";
import {
  simulateToolGate,
  simulateApprovalMatch,
  createMockAppStorage,
  createMockServerContext,
} from "./testing";
import type { AppToolApprovalRule } from "./contracts/client";

/**
 * C4 门禁语义桩（详设 docs/track-c-plan.md §4）：三桩与宿主执法同源
 * （L0 filterToolsByPermission / matchApprovalRuleForTool），锁定模拟语义
 * 供应用单测快速反馈。
 */

const tools = {
  sql_query: { name: "sql_query" },
  run_command: { name: "run_command" },
  undeclared: { name: "undeclared" },
};
const toolPermissions = {
  sql_query: "datasources.read" as const,
  run_command: "shell.execute" as const,
};

describe("simulateToolGate（default-deny 剥离语义模拟）", () => {
  it("grants 全授权 → 幸存已映射工具；未映射工具按 policy-missing 剥离", () => {
    const r = simulateToolGate({
      tools,
      toolPermissions,
      grants: { fullAccess: true, grantedPermissions: [] },
    });
    expect(Object.keys(r.tools).sort()).toEqual(["run_command", "sql_query"]);
    expect(r.stripped.undeclared.reason).toBe("policy-missing");
  });

  it("grants 有限：已映射但未授权 → permission-not-granted", () => {
    const r = simulateToolGate({
      tools,
      toolPermissions,
      grants: { grantedPermissions: ["shell.execute"] },
    });
    expect(r.tools.run_command).toBeDefined();
    expect(r.tools.sql_query).toBeUndefined();
    expect(r.stripped.sql_query.reason).toBe("permission-not-granted");
  });

  it("grants 空 → 全剥（fail-closed）", () => {
    const r = simulateToolGate({
      tools,
      toolPermissions,
      grants: { grantedPermissions: [] },
    });
    expect(Object.keys(r.tools)).toEqual([]);
    expect(Object.keys(r.stripped)).toHaveLength(3);
  });
});

describe("simulateApprovalMatch（审批求值语义模拟）", () => {
  const rules: AppToolApprovalRule[] = [
    {
      toolName: "run_command",
      riskLevel: "danger",
      title: "命令审批",
      argsMatch: { field: "command", pattern: "\\brm\\s", flags: "i" },
    },
  ];

  it("argsMatch 命中 → 拦截；未命中 → 放行（与宿主审批门同源）", () => {
    expect(
      simulateApprovalMatch(rules, "run_command", { command: "rm -rf x" })?.decision.intercept
    ).toBe(true);
    expect(
      simulateApprovalMatch(rules, "run_command", { command: "ls" })?.decision.intercept
    ).toBe(false);
    expect(simulateApprovalMatch(rules, "write_file", {})).toBeUndefined();
  });
});

describe("createMockAppStorage（内存版私有存储）", () => {
  it("get/set/update 增量合并语义与真实通道一致", async () => {
    const storage = createMockAppStorage();
    const notes = storage.collection<Array<{ text: string }>>("notes");
    expect(await notes.get()).toBeUndefined();
    await notes.set([{ text: "a" }]);
    const next = await notes.update((prev) => [...(prev ?? []), { text: "b" }]);
    expect(next).toHaveLength(2);
    expect(await notes.get()).toHaveLength(2);
    // collection 间隔离
    expect(await storage.collection<unknown>("other").get()).toBeUndefined();
  });
});

describe("既有桩回归（C4 未破坏）", () => {
  it("createMockServerContext 仍可用", () => {
    const ctx = createMockServerContext({ mode: "plan" });
    expect(ctx.mode).toBe("plan");
  });
});
