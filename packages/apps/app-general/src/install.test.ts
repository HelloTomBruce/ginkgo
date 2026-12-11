import { describe, it, expect } from "vitest";
import { generalInstallPackage } from "./install";

/**
 * 安装形态客户端契约的**安全回归**：client 必须是纯数据，且 HITL 审批规则
 * 必须以可序列化形态（argsMatch）随定义交付——函数式 condition 会被
 * `GET /api/apps` 投影剥离，历史实现因此让高危终端命令在种子/安装形态
 * 静默失去审批（Phase 4 回归，本用例固化修复）。
 */
describe("general install 定义", () => {
  it("client 为纯数据（无组件 / 无函数引用）", () => {
    const client = generalInstallPackage.client as unknown as Record<string, unknown>;
    expect(client.WorkspaceComponent).toBeUndefined();
    expect(client.resolvePresetQueries).toBeUndefined();
  });

  it("高危终端命令审批随安装定义交付，且条件可序列化", () => {
    const rules = generalInstallPackage.client.approvalRules ?? [];
    const rule = rules.find((item) => item.toolName === "run_command");
    expect(rule, "run_command 审批规则缺失").toBeDefined();
    expect(rule?.condition).toBeUndefined();
    expect(rule?.argsMatch).toEqual(
      expect.objectContaining({ field: "command" })
    );
    // 序列化往返不丢规则（plugins / HTTP 投影的真实形态）
    const roundTripped = JSON.parse(JSON.stringify(rules)) as typeof rules;
    expect(roundTripped.find((item) => item.toolName === "run_command")?.argsMatch).toBeDefined();
  });
});
