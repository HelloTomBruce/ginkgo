// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CONTRACT_ALLOWLIST,
  HEAVY_DEP_ALLOWLIST,
  RUNTIME_SUPPLIED_L2,
  isRuntimeSuppliedAllowed,
} from "./contractAllowlist";

/**
 * 契约白名单守卫（docs/plugin-dependency-isolation-design.md §4.3）：
 * - RUNTIME_SUPPLIED_L2 并入 CONTRACT_ALLOWLIST（同一事实来源，防漂移）；
 * - 两个白名单不相交（契约包 ≠ 重依赖）；
 * - 审计实测补充的条目在册（M1/M2，防回退）。
 */
describe("contractAllowlist 白名单守卫", () => {
  it("RUNTIME_SUPPLIED_L2 ⊆ CONTRACT_ALLOWLIST（并入同一集合，无第二份名单）", () => {
    for (const name of RUNTIME_SUPPLIED_L2) {
      expect(CONTRACT_ALLOWLIST.has(name)).toBe(true);
    }
  });

  it("CONTRACT 与 HEAVY 不相交", () => {
    for (const name of HEAVY_DEP_ALLOWLIST) {
      expect(CONTRACT_ALLOWLIST.has(name)).toBe(false);
    }
  });

  it("审计补充条目在册：M1（diagram / lang-core）与 M2（过渡期 ai / ajv）", () => {
    expect(CONTRACT_ALLOWLIST.has("@ginkgolab/diagram")).toBe(true);
    expect(CONTRACT_ALLOWLIST.has("@openuidev/lang-core")).toBe(true);
    expect(CONTRACT_ALLOWLIST.has("ai")).toBe(true);
    // 已发布 0.4.2 app-general 产物仍外部 import ajv；新版发版后移除
    expect(CONTRACT_ALLOWLIST.has("ajv")).toBe(true);
    expect(CONTRACT_ALLOWLIST.has("ajv-formats")).toBe(true);
  });

  it("重依赖白名单：dsh-browser-view / playwright-core", () => {
    expect(HEAVY_DEP_ALLOWLIST.has("dsh-browser-view")).toBe(true);
    expect(HEAVY_DEP_ALLOWLIST.has("playwright-core")).toBe(true);
  });

  it("isRuntimeSuppliedAllowed：并集判定；白名单外一律 false（phantom 闸门）", () => {
    expect(isRuntimeSuppliedAllowed("react")).toBe(true);
    expect(isRuntimeSuppliedAllowed("dsh-browser-view")).toBe(true);
    expect(isRuntimeSuppliedAllowed("lodash")).toBe(false);
    expect(isRuntimeSuppliedAllowed("chalk")).toBe(false);
    expect(isRuntimeSuppliedAllowed("@ginkgolab/web")).toBe(false); // 内联面，不经闭包投影
  });
});
