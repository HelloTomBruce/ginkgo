import { describe, it, expect } from "vitest";
import { designInstallPackage } from "./install";

/**
 * 安装形态客户端契约的**安全回归**（与 general 同款）：全局设计系统/画板
 * 覆盖审批必须以可序列化形态随定义交付，否则安装形态静默失去 HITL。
 */
describe("design install 定义", () => {
  it("client 为纯数据（无组件 / 无函数引用）", () => {
    const client = designInstallPackage.client as unknown as Record<string, unknown>;
    expect(client.WorkspaceComponent).toBeUndefined();
    expect(client.resolvePresetQueries).toBeUndefined();
  });

  it("设计系统全局文件写入审批随安装定义交付，且条件可序列化", () => {
    const rules = designInstallPackage.client.approvalRules ?? [];
    const rule = rules.find((item) => item.toolName === "write_file");
    expect(rule, "write_file 审批规则缺失").toBeDefined();
    expect(rule?.condition).toBeUndefined();
    expect(rule?.argsMatch).toEqual(
      expect.objectContaining({ field: "path", pattern: "design-system\\.json|canvas\\.json" })
    );
  });
});
