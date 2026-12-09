import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 运行期健康自检三分支（依赖纯 mock，零 spawn / 零文件系统）：
 * 1. 全就绪 → ready / healthy；
 * 2. hyperframes 依赖缺失（版本读不到）→ missing_deps + 重装指引；
 * 3. 版本低于安全下限 → missing_deps + 升级指引。
 *
 * ffmpeg / browser 按设计只降级不阻断（缺失 → notes 提示 CLI 自动下载）。
 * mock 面：cliBridge 的版本读取与下限比较、probes 的三个探测函数——
 * health 模块对这两处是纯消费，mock 后即全分支可控。
 */
const versionMock = vi.fn<() => import("../cliBridge").HyperframesVersionResult>();
const atLeastMock = vi.fn<(version: string, floor: string) => boolean>();
vi.mock("../cliBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cliBridge")>();
  return {
    ...actual,
    readHyperframesVersion: () => versionMock(),
    isVersionAtLeast: (v: string, floor: string) => atLeastMock(v, floor),
  };
});

const nodeMock = vi.fn();
const ffmpegMock = vi.fn();
const browserMock = vi.fn();
vi.mock("./probes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./probes")>();
  return {
    ...actual,
    probeNode: () => nodeMock(),
    probeFfmpeg: () => ffmpegMock(),
    probeBrowser: () => browserMock(),
  };
});

const { checkVideoHealth } = await import("./health");
const { HYPERFRAMES_FLOOR } = await import("../cliBridge");

describe("checkVideoHealth 三分支", () => {
  beforeEach(() => {
    versionMock.mockReset();
    atLeastMock.mockReset();
    // 默认环境面全绿（硬门槛只测 hyperframes/Node 的组合语义）
    nodeMock.mockReturnValue({ ok: true, detail: "v22.19.0", version: { major: 22, minor: 19, patch: 0 } });
    ffmpegMock.mockResolvedValue({ ok: true, detail: "ffmpeg 7.1" });
    browserMock.mockResolvedValue({ ok: true, detail: "Chrome 138" });
    atLeastMock.mockImplementation(() => true);
  });

  it("全就绪 → ready / healthy + 版本 note，无 missing/remediation", async () => {
    versionMock.mockReturnValue({ ok: true, version: "0.10.23" });
    const r = await checkVideoHealth();
    expect(r.status).toBe("ready");
    expect(r.healthy).toBe(true);
    expect(r.missingCapabilities).toBeUndefined();
    expect(r.remediationGuide).toBeUndefined();
    expect(r.message).toContain("0.10.23");
  });

  it("hyperframes 依赖缺失（not-installed）→ missing_deps + 重装指引", async () => {
    versionMock.mockReturnValue({ ok: false, reason: "not-installed" });
    const r = await checkVideoHealth();
    expect(r.status).toBe("missing_deps");
    expect(r.healthy).toBe(false);
    expect(r.missingCapabilities).toContain("cli:hyperframes");
    expect(r.remediationGuide).toContain("重新安装");
  });

  it("hyperframes 依赖损坏（unreadable）→ missing_deps + 重装指引（不与「未安装」混淆，missingCapabilities 无重复项）", async () => {
    versionMock.mockReturnValue({ ok: false, reason: "unreadable" });
    const r = await checkVideoHealth();
    expect(r.status).toBe("missing_deps");
    expect(r.missingCapabilities).toContain("cli:hyperframes");
    // T0-3 回归锁：修复前同条件写两遍 → missing 重复推入
    expect(r.missingCapabilities).toHaveLength(1);
    expect(r.remediationGuide).toContain("package.json 不可读");
    expect(r.remediationGuide).not.toContain("未找到 hyperframes");
  });

  it("版本低于安全下限 → missing_deps + 升级指引（附实测版本）", async () => {
    versionMock.mockReturnValue({ ok: true, version: "0.10.9" });
    // 注意：版本比较不能用字符串 >=（"0.10.9" > "0.10.17" 字典序为真）——
    // 直接按用例语义给出「低于下限」的判定结果
    atLeastMock.mockImplementation(() => false);
    const r = await checkVideoHealth();
    expect(r.status).toBe("missing_deps");
    expect(r.missingCapabilities).toContain("cli:hyperframes");
    expect(r.remediationGuide).toContain("0.10.9");
    expect(r.remediationGuide).toContain("升级");
  });

  it("ffmpeg / browser 缺失只降级不阻断（仍 ready）", async () => {
    versionMock.mockReturnValue({ ok: true, version: "0.10.23" });
    ffmpegMock.mockResolvedValue({ ok: false, detail: "PATH 中无 ffmpeg" });
    browserMock.mockResolvedValue({ ok: false, detail: "未发现本机浏览器" });
    const r = await checkVideoHealth();
    expect(r.status).toBe("ready");
    expect(r.healthy).toBe(true);
    expect(r.message).toContain("自动下载静态构建");
    expect(r.message).toContain("Chrome for Testing");
  });

  it("导出面：安全下限常量与 health 同源（cliBridge 单点）", () => {
    expect(HYPERFRAMES_FLOOR).toBe("0.10.17");
  });
});
