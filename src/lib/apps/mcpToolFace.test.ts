import { describe, it, expect } from "vitest";
import { decideMcpToolFace, type McpToolFaceInput } from "./appContextChannels";
import type { AppGrantsView } from "./appGrants";

/**
 * A3-a MCP 工具面门控纯判定（详设 security-track-a-plan.md §3.2）：
 * - 信任通道（F6.8）：manifest 声明即挂载，未声明 strict 剥离；
 * - third-party（F6.1）：grants 权威——fullAccess/含词汇 → 挂载；
 *   未物化（存量迁移窗口）→ legacy-warn 仍挂载；已物化缺词汇 → strict 剥离。
 */

const grants = (over: Partial<AppGrantsView>): AppGrantsView => ({
  fullAccess: false,
  grantedPermissions: [],
  ...over,
});

const input = (over: Partial<McpToolFaceInput>): McpToolFaceInput => ({
  registered: true,
  trustExempt: false,
  declaredInManifest: false,
  grantsView: grants({}),
  grantsMaterialized: true,
  ...over,
});

describe("decideMcpToolFace（工具面挂载三态判定）", () => {
  it("C1 未注册 appId 一律 strict 剥离（伪造 id 不得借 legacy 档旁路）", () => {
    expect(
      decideMcpToolFace(input({ registered: false, grantsMaterialized: false }))
    ).toEqual({ mounted: false, tier: "strict", reason: "app-not-registered" });
    expect(
      decideMcpToolFace(input({ registered: false, declaredInManifest: true }))
    ).toEqual({ mounted: false, tier: "strict", reason: "app-not-registered" });
  });

  it("信任通道：声明即挂载；未声明 strict 剥离", () => {
    expect(
      decideMcpToolFace(input({ trustExempt: true, declaredInManifest: true }))
    ).toEqual({ mounted: true, tier: "strict" });
    expect(
      decideMcpToolFace(input({ trustExempt: true, declaredInManifest: false }))
    ).toEqual({ mounted: false, tier: "strict", reason: "trust-channel-no-declaration" });
  });

  it("third-party：fullAccess 通配挂载；grants 含 mcp.tools 挂载", () => {
    expect(decideMcpToolFace(input({ grantsView: grants({ fullAccess: true }) }))).toEqual({
      mounted: true,
      tier: "strict",
    });
    expect(
      decideMcpToolFace(
        input({ grantsView: grants({ grantedPermissions: ["mcp.tools"] }) })
      )
    ).toEqual({ mounted: true, tier: "strict" });
  });

  it("R5 third-party 未物化 → strict 剥离（legacy-warn 迁移档已裁撤：bootstrap 物化使其不可达，文档口径已改）", () => {
    expect(decideMcpToolFace(input({ grantsMaterialized: false }))).toEqual({
      mounted: false,
      tier: "strict",
      reason: "permission-not-granted",
    });
  });

  it("third-party 已物化缺词汇 → strict 剥离（permission-not-granted）", () => {
    expect(decideMcpToolFace(input({ grantsMaterialized: true }))).toEqual({
      mounted: false,
      tier: "strict",
      reason: "permission-not-granted",
    });
  });
});
