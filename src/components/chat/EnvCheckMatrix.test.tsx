import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { EnvCheckMatrix } from "./EnvCheckMatrix";
import type { EnvCheckItem } from "@ginkgolab/app-sdk";

const item = (overrides: Partial<EnvCheckItem>): EnvCheckItem => ({
  id: "probe",
  title: "探针",
  status: "ready",
  required: false,
  ...overrides,
});

describe("EnvCheckMatrix（领域中立校验矩阵）", () => {
  it("全绿：渲染通过横幅与明细项", () => {
    render(
      <EnvCheckMatrix
        report={{
          status: "ready",
          items: [item({ id: "node", title: "Node.js 版本", detail: "v25.0.0" })],
        }}
      />
    );
    expect(screen.getByTestId("env-check-matrix").getAttribute("data-env-status")).toBe("ready");
    expect(screen.getByText("环境校验全部满足")).toBeInTheDocument();
    expect(screen.getByText("Node.js 版本")).toBeInTheDocument();
    expect(screen.getByText("v25.0.0")).toBeInTheDocument();
  });

  it("missing+required：红色阻断文案 + 修复指引", () => {
    render(
      <EnvCheckMatrix
        report={{
          status: "missing_deps",
          items: [
            item({
              id: "cli",
              title: "HyperFrames CLI",
              status: "missing",
              required: true,
              remediationGuide: "重新安装本应用",
            }),
          ],
        }}
      />
    );
    expect(screen.getByTestId("env-check-matrix").getAttribute("data-env-status")).toBe("missing_deps");
    expect(screen.getByText(/环境校验存在缺失项/)).toBeInTheDocument();
    expect(screen.getByText("缺失（建议先修复）")).toBeInTheDocument();
    expect(screen.getByText(/重新安装本应用/)).toBeInTheDocument();
  });

  it("missing 非 required：黄色弱提示「缺失（可继续）」，不阻断安装", () => {
    render(
      <EnvCheckMatrix
        report={{
          status: "degraded",
          items: [
            item({ id: "optional-cli", title: "可选 CLI", status: "missing", required: false }),
          ],
        }}
      />
    );
    expect(screen.getByText("缺失（可继续）")).toBeInTheDocument();
  });

  it("degraded：黄色降级提示", () => {
    render(
      <EnvCheckMatrix
        report={{
          status: "degraded",
          items: [
            item({ id: "ffmpeg", title: "ffmpeg", status: "degraded", detail: "未找到" }),
          ],
        }}
      />
    );
    expect(screen.getByTestId("env-check-matrix").getAttribute("data-env-status")).toBe("degraded");
    expect(screen.getByText(/部分能力降级/)).toBeInTheDocument();
    expect(screen.getByText("降级可用")).toBeInTheDocument();
  });

  it("耗时随附展示", () => {
    render(
      <EnvCheckMatrix report={{ status: "ready", items: [], meta: { durationMs: 55 } }} />
    );
    expect(screen.getByText(/55ms/)).toBeInTheDocument();
  });
});
