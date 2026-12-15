import { describe, it, expect, beforeEach } from "vitest";
import {
  clearPackageResolutionCacheForTesting,
  resolvePackageRoot,
} from "./packageResolution";

describe("resolvePackageRoot 服务端包定位", () => {
  beforeEach(() => {
    clearPackageResolutionCacheForTesting();
  });

  // hyperframes 的消费方（app-video）已迁出至 ginkgo-apps 单仓——平台仓内
  // 不再有该依赖（外仓同款定位行为由 ginkgo-apps 的 app-video 测试覆盖）。
  // 平台仓仅存的 hyperframes 实例在 dev 存储根 plugins 树（repo-local plugins）。
  const hyperframesAvailable = (() => {
    try {
      return Boolean(require.resolve("hyperframes/package.json", { paths: [process.cwd()] }));
    } catch {
      return false;
    }
  })();

  it("锚定 workspace 应用包依赖（hyperframes）并返回其 package.json", () => {
    if (!hyperframesAvailable) return; // app-video 迁出后平台仓无此依赖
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
    if (!hyperframesAvailable) return; // app-video 迁出后平台仓无此依赖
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
