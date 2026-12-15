import { describe, it, expect, beforeEach } from "vitest";
import {
  clearPackageResolutionCacheForTesting,
  resolvePackageRoot,
} from "./packageResolution";

describe("resolvePackageRoot 服务端包定位", () => {
  beforeEach(() => {
    clearPackageResolutionCacheForTesting();
  });

  it("锚定 workspace 应用包依赖（hyperframes）并返回其 package.json", () => {
    const resolved = resolvePackageRoot("hyperframes", {
      from: "@ginkgolab/app-video",
    });
    expect(resolved).toBeTruthy();
    expect(resolved?.packageName).toBe("hyperframes");
    expect(resolved?.packageJson.endsWith("package.json")).toBe(true);
    expect(["from-anchor", "module-anchor", "workspace", "plugin-home"]).toContain(
      resolved?.strategy
    );
  });

  it("不指定锚定时也能定位非提升依赖（dev 打包兜底）", () => {
    const resolved = resolvePackageRoot("hyperframes");
    expect(resolved).toBeTruthy();
    expect(["from-anchor", "module-anchor", "workspace"]).toContain(
      resolved?.strategy
    );
  });

  it("定位 workspace 包自身（@ginkgolab/diagram）", () => {
    const resolved = resolvePackageRoot("@ginkgolab/diagram");
    expect(resolved).toBeTruthy();
    expect(resolved?.root).toContain("ginkgo-diagram");
  });

  it("未知包与非法包名返回 undefined", () => {
    expect(resolvePackageRoot("@ginkgolab/no-such-package-xyz")).toBeUndefined();
    expect(resolvePackageRoot("../escape")).toBeUndefined();
  });
});
