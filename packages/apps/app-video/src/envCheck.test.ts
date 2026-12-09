import { describe, expect, it } from "vitest";
import { aggregateEnvCheckStatus } from "@ginkgolab/app-sdk";
import {
  checkVideoEnvironment,
  nodeVersionItem,
} from "./envCheck";

describe("浅探测单项（纯函数部分）", () => {
  it("nodeVersionItem：required 且按渲染栈硬门槛判定", () => {
    const item = nodeVersionItem();
    expect(item.id).toBe("node-version");
    expect(item.required).toBe(true);
    expect(["ready", "missing"]).toContain(item.status);
  });
});

describe("checkVideoEnvironment（安装期入口）", () => {
  it("返回 4 项报告（node/CLI/ffmpeg/浏览器），聚合态与 sdk 规则一致，耗时随附", async () => {
    const report = await checkVideoEnvironment();
    expect(report.items.map((i) => i.id)).toEqual([
      "node-version",
      "hyperframes-dep",
      "ffmpeg",
      "browser",
    ]);
    // 聚合规则单一事实来源：应用侧组装结果必须与 sdk 纯函数一致
    expect(report.status).toBe(aggregateEnvCheckStatus(report.items));
    expect(report.meta?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("浅探测纪律：ffmpeg/browser 缺失只降级（required=false）", async () => {
    const report = await checkVideoEnvironment();
    for (const item of report.items) {
      if (item.id === "ffmpeg" || item.id === "browser") {
        expect(item.required).toBe(false);
      }
    }
  });
});
