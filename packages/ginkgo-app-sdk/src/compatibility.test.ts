import { describe, expect, it } from "vitest";
import {
  CLIENT_RUNTIME_ABI_VERSION,
  PLATFORM_APP_API_VERSION,
  checkAppCompatibility,
  currentHostRuntime,
} from "./compatibility";

/**
 * 版本契约判定矩阵（W1）：宽容旧包、锁定新包；语义随用例名自述。
 */

const HOST = currentHostRuntime(); // 0.3.0 / ABI 1

describe("checkAppCompatibility", () => {
  it("宿主常量自洽（发布流程改这里，防手抄漂移）", () => {
    expect(HOST.platformVersion).toBe(PLATFORM_APP_API_VERSION);
    expect(HOST.clientAbi).toBe(CLIENT_RUNTIME_ABI_VERSION);
    expect(/^\d+\.\d+\.\d+$/.test(PLATFORM_APP_API_VERSION)).toBe(true);
    expect(Number.isInteger(CLIENT_RUNTIME_ABI_VERSION)).toBe(true);
  });

  it("未声明 engines/clientAbi → 放行 + 未验证（宽容旧包）", () => {
    const r = checkAppCompatibility({ version: "0.1.0" }, HOST);
    expect(r).toEqual({ ok: true, unverified: true, reason: "no-engines" });
  });

  it("只声明 clientAbi（≤宿主）→ 放行 + 未验证（缺 platform 声明）", () => {
    expect(checkAppCompatibility({ clientAbi: 1 }, HOST)).toEqual({
      ok: true,
      unverified: true,
      reason: "no-engines",
    });
  });

  it("只声明 clientAbi（>宿主）→ 拒绝（应用比宿主新，必然用到不存在的 shim）", () => {
    const r = checkAppCompatibility({ clientAbi: 99 }, HOST);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("abi");
      expect(r.detail).toContain("99");
    }
  });

  it("platform 范围命中 → 兼容且已验证", () => {
    for (const range of [">=0.3.0", "^0.3.0", ">=0.2.0 <0.4.0", "0.3.0", "*"]) {
      const r = checkAppCompatibility(
        { engines: { platform: range }, clientAbi: 1 },
        HOST
      );
      expect(r, range).toEqual({ ok: true, unverified: false });
    }
  });

  it("platform 范围不命中 → 拒绝且文案可读", () => {
    for (const range of ["^0.4.0", ">=0.4.0", "<0.3.0", "0.2.1"]) {
      const r = checkAppCompatibility(
        { engines: { platform: range }, clientAbi: 1 },
        HOST
      );
      expect(r.ok, range).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe("platform");
        expect(r.detail).toContain("0.3.0");
      }
    }
  });

  it("^x.y 语义：同 major 下 minor 不低于基线", () => {
    expect(
      checkAppCompatibility({ engines: { platform: "^0.3.0" }, clientAbi: 1 }, {
        platformVersion: "0.3.7",
        clientAbi: 1,
      }).ok
    ).toBe(true);
    expect(
      checkAppCompatibility({ engines: { platform: "^0.3.0" }, clientAbi: 1 }, {
        platformVersion: "0.4.0",
        clientAbi: 1,
      }).ok
    ).toBe(false); // major 跨越不在 ^ 范围
    expect(
      checkAppCompatibility({ engines: { platform: "^0.2.0" }, clientAbi: 1 }, {
        platformVersion: "0.3.0",
        clientAbi: 1,
      }).ok
    ).toBe(false); // ^0.2 锁 minor：只允许 0.2.x（semver 对 0.x 的 caret 语义）
  });

  it("platform 命中但 ABI 过高 → 拒绝（abi 优先级独立于 platform）", () => {
    const r = checkAppCompatibility(
      { engines: { platform: ">=0.3.0" }, clientAbi: 2 },
      { platformVersion: "0.3.0", clientAbi: 1 }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("abi");
  });

  it("platform 命中但未声明 ABI → 放行 + 未验证", () => {
    expect(
      checkAppCompatibility({ engines: { platform: ">=0.3.0" } }, HOST)
    ).toEqual({ ok: true, unverified: true, reason: "no-client-abi" });
  });

  it("非法 range 视为不命中（宁可拒绝，不静默放行）", () => {
    const r = checkAppCompatibility(
      { engines: { platform: "latest xyz" }, clientAbi: 1 },
      HOST
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("platform");
  });
});
