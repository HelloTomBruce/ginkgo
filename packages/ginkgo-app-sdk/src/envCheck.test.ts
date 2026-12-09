import { describe, expect, it } from "vitest";
import { aggregateEnvCheckStatus, buildEnvCheckReport } from "./envCheck";
import { defineApp } from "./define";
import type { AppPackageDefinition, EnvCheckItem } from "./types";

const item = (overrides: Partial<EnvCheckItem>): EnvCheckItem => ({
  id: "probe",
  title: "探针",
  status: "ready",
  required: false,
  ...overrides,
});

describe("aggregateEnvCheckStatus", () => {
  it("全部 ready → ready", () => {
    expect(
      aggregateEnvCheckStatus([item({ status: "ready" }), item({ id: "b", status: "ready" })])
    ).toBe("ready");
  });

  it("degraded 项 → degraded（可继续）", () => {
    expect(aggregateEnvCheckStatus([item({ status: "degraded" })])).toBe("degraded");
  });

  it("非 required missing → degraded（黄色提示不阻断）", () => {
    expect(aggregateEnvCheckStatus([item({ status: "missing", required: false })])).toBe(
      "degraded"
    );
  });

  it("required + missing → missing_deps（红色强提示）", () => {
    expect(aggregateEnvCheckStatus([item({ status: "missing", required: true })])).toBe(
      "missing_deps"
    );
  });

  it("missing_deps 优先级高于 degraded", () => {
    expect(
      aggregateEnvCheckStatus([
        item({ id: "a", status: "degraded" }),
        item({ id: "b", status: "missing", required: true }),
      ])
    ).toBe("missing_deps");
  });

  it("空报告 → ready", () => {
    expect(aggregateEnvCheckStatus([])).toBe("ready");
  });

  it("重复 id 容忍语义：聚合按 status 逐项判定，不受 id 重复影响（唯一性由应用自律，见 EnvCheckItem.id 契约）", () => {
    // 底座不去重：id 唯一性是应用侧契约义务，重复只影响 UI 键控/审计，
    // 不影响聚合真值。此用例钉住该容忍语义，防止未来误加去重改变行为。
    expect(
      aggregateEnvCheckStatus([
        item({ id: "dup", status: "ready" }),
        item({ id: "dup", status: "missing", required: true }),
      ])
    ).toBe("missing_deps");
  });
});

describe("buildEnvCheckReport", () => {
  it("按聚合规则组装报告，meta 不影响 status，items 为副本", () => {
    const items = [
      item({ id: "node", status: "ready", detail: "v25.0.0" }),
      item({ id: "ffmpeg", status: "degraded", remediationGuide: "brew install ffmpeg" }),
    ];
    const report = buildEnvCheckReport(items, { durationMs: 12 });
    expect(report.status).toBe("degraded");
    expect(report.items).toEqual(items);
    expect(report.items).not.toBe(items);
    expect(report.meta).toEqual({ durationMs: 12 });
  });
});

describe("AppServerContract.checkEnvironment", () => {
  const basePackage = {
    manifest: { id: "video", name: "视频创作工坊", description: "对话式生成视频", icon: "Clapperboard" },
    client: { welcomeMessage: "你好！", presetQueries: [] },
  };

  it("声明 checkEnvironment 的应用包形态合法且可执行", async () => {
    const pkg: AppPackageDefinition = defineApp({
      ...basePackage,
      server: {
        requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "video_render"],
        checkEnvironment: async () =>
          buildEnvCheckReport([
            item({ id: "node-version", title: "Node.js 版本", status: "ready", required: true, detail: "v25.0.0" }),
            item({ id: "cli", title: "HyperFrames CLI", status: "ready", required: true }),
          ]),
      },
    });
    const report = await pkg.server.checkEnvironment?.({
      configDir: "/tmp/config",
    });
    expect(report?.status).toBe("ready");
    expect(report?.items).toHaveLength(2);
  });

  it("零回归：未声明 checkEnvironment 的应用包不受影响", () => {
    const pkg: AppPackageDefinition = defineApp({
      ...basePackage,
      server: { requiredCapabilities: ["workspace_sandbox"] },
    });
    expect(pkg.server.checkEnvironment).toBeUndefined();
    expect(pkg.server.healthCheck).toBeUndefined();
  });
});
