import { describe, expect, it } from "vitest";
import {
  CAPABILITY_CATALOG,
  findCatalogEntry,
  groupCatalogByKind,
  type CapabilityKind,
} from "./capabilityCatalog";
import {
  KNOWN_APP_CAPABILITIES,
  PLATFORM_PROVIDED_CAPABILITIES,
} from "./capabilities";

/**
 * 结构不变量守卫（运行时）。
 *
 * 键集合相等性（catalog 条目 name = 契约 keyof）由 type-level 断言承担
 * （capabilityCatalog.ts 内 IsEqual/AssertTrue，typecheck 强制）；
 * 本文件守卫运行时可判的结构：唯一 id / 词汇合法 / 引用完整 / 词表同步。
 */

const KINDS: readonly CapabilityKind[] = [
  "client-slot",
  "server-seam",
  "lifecycle",
  "manifest-field",
  "platform-capability",
  "permission",
  "runtime-injection",
];

describe("CAPABILITY_CATALOG 结构不变量", () => {
  it("条目数量符合契约面（24 client + 18 server + 4 lifecycle + 15 manifest + 8 perm + 14 cap + 8 runtime）", () => {
    const groups = groupCatalogByKind();
    expect(groups["client-slot"]).toHaveLength(24);
    // server-seam 18：TASK-117/118 增 server.actionPolicies（RFC-2 F4.9 执行策略映射）
    expect(groups["server-seam"]).toHaveLength(18);
    expect(groups.lifecycle).toHaveLength(4);
    expect(groups["manifest-field"]).toHaveLength(15);
    expect(groups.permission).toHaveLength(8);
    expect(groups["platform-capability"]).toHaveLength(14);
    // runtime-injection 8：TASK-125 增 runtime.AppResolutionContext.warn（DEC-1798185079292④ 契约化）
    expect(groups["runtime-injection"]).toHaveLength(8);
    expect(CAPABILITY_CATALOG).toHaveLength(24 + 18 + 4 + 15 + 8 + 14 + 8);
  });

  it("id 全局唯一且与 name 一一对应", () => {
    const ids = CAPABILITY_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    // id 词形：<kind 前缀>.<name>
    for (const entry of CAPABILITY_CATALOG) {
      expect(entry.id).toMatch(/^[a-z]+\..+/);
      expect(entry.id.endsWith(entry.name)).toBe(true);
    }
  });

  it("每条都有 summary 与 guideRef（可发现性的最小信息量）", () => {
    for (const entry of CAPABILITY_CATALOG) {
      expect(entry.summary.length).toBeGreaterThan(0);
      expect(entry.guideRef.length).toBeGreaterThan(0);
      expect(["stable", "experimental"]).toContain(entry.stability);
      expect(KINDS).toContain(entry.kind);
    }
  });

  it("platform-capability 条目与 KNOWN_APP_CAPABILITIES 词表同步", () => {
    const groups = groupCatalogByKind();
    const names = groups["platform-capability"].map((e) => e.name);
    expect(names).toEqual([...KNOWN_APP_CAPABILITIES]);
    // platformProvided 标记与 PLATFORM_PROVIDED_CAPABILITIES 一致
    for (const entry of groups["platform-capability"]) {
      expect(entry.platformProvided).toBe(
        (PLATFORM_PROVIDED_CAPABILITIES as readonly string[]).includes(
          entry.name
        )
      );
    }
  });

  it("findCatalogEntry 命中与未命中", () => {
    expect(findCatalogEntry("server.getTools")?.kind).toBe("server-seam");
    expect(findCatalogEntry("client.WorkspaceComponent")?.kind).toBe(
      "client-slot"
    );
    expect(findCatalogEntry("perm.shell.execute")?.kind).toBe("permission");
    expect(findCatalogEntry("no.such.entry")).toBeUndefined();
  });

  it("groupCatalogByKind 覆盖全部 kind 且无遗漏条目", () => {
    const groups = groupCatalogByKind();
    const total = Object.values(groups).reduce(
      (sum, list) => sum + list.length,
      0
    );
    expect(total).toBe(CAPABILITY_CATALOG.length);
  });
});
