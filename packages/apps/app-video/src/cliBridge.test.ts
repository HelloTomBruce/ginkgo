import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  HYPERFRAMES_FLOOR,
  HYPERFRAMES_SPEC,
  isNodeSupported,
  isVersionAtLeast,
  parseVersion,
  resolveCliBin,
  resolveHyperframesRoot,
} from "./cliBridge";

describe("版本契约常量", () => {
  it("spec 带下限 pin（防命中低于安全线的旧 npx 缓存）", () => {
    expect(HYPERFRAMES_SPEC).toBe("hyperframes@^0.10.17");
    expect(HYPERFRAMES_FLOOR).toBe("0.10.17");
  });
});

describe("hyperframes 依赖树解析", () => {
  it("能从应用包依赖树解析到 hyperframes CLI（版本不低于安全下限）", () => {
    const root = resolveHyperframesRoot();
    expect(root).toBeTruthy();
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root!, "package.json"), "utf-8")
    ) as { name?: string; version?: string };
    expect(pkg.name).toBe("hyperframes");
    expect(isVersionAtLeast(pkg.version ?? "0.0.0", HYPERFRAMES_FLOOR)).toBe(true);
    expect(resolveCliBin()).toBeTruthy();
  });
});

describe("isVersionAtLeast（三段式数值比较）", () => {
  it.each([
    ["25.0.0", "22.19.0", true],
    ["22.19.0", "22.19.0", true],
    ["22.18.5", "22.19.0", false],
    ["22.19.1", "22.19.0", true],
    // 字典序陷阱：0.9.87 < 0.10.17 必须按数值判定
    ["0.9.87", "0.10.17", false],
    ["0.10.18", "0.10.17", true],
    ["10.0.0", "9.0.0", true],
    ["0.10.17", "0.10.17", true],
  ])("%s ≥ %s → %j", (version, floor, expected) => {
    expect(isVersionAtLeast(version, floor)).toBe(expected);
  });
});

describe("parseVersion", () => {
  it("从混合输出中提取 semver（容错 npx 安装日志）", () => {
    expect(parseVersion("HyperFrames CLI 0.10.18\nready")).toBe("0.10.18");
    expect(parseVersion("0.10.18-beta.1")).toBe("0.10.18-beta.1");
    expect(parseVersion("no version here")).toBeUndefined();
  });
});

describe("isNodeSupported（渲染栈硬门槛）", () => {
  it("满足 ≥22.19 与不满足的边界", () => {
    expect(isNodeSupported("v25.0.0").ok).toBe(true);
    expect(isNodeSupported("v22.19.0").ok).toBe(true);
    expect(isNodeSupported("v22.18.5").ok).toBe(false);
    expect(isNodeSupported("v18.0.0").ok).toBe(false);
  });

  it("detail 带实测值与要求值（供 remediation 文案）", () => {
    const r = isNodeSupported("v22.18.5");
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("22.18.5");
    expect(r.detail).toContain("22.19.0");
  });

  it("无法解析的版本串按不满足处理", () => {
    expect(isNodeSupported("weird").ok).toBe(false);
  });
});
