import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAppLogger } from "./logger";

/** S4 应用日志：NDJSON 行格式 / 级别字段 / appId 非法拒绝 / 落点 */

let testHome: string;

beforeEach(async () => {
  testHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-app-logger-"));
  process.env.GINKGO_HOME = testHome;
});

afterEach(async () => {
  delete process.env.GINKGO_HOME;
  await fs.rm(testHome, { recursive: true, force: true }).catch(() => {});
});

const readLines = async (file: string) =>
  (await fs.readFile(file, "utf-8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("createAppLogger", () => {
  it("appId 非法拒绝", () => {
    expect(() => createAppLogger({ appId: "../evil" })).toThrow(/appId 非法/);
    expect(() => createAppLogger({ appId: "" })).toThrow(/appId 非法/);
  });

  it("info/warn/error → NDJSON 行（ts/level/appId/msg），data 可选", async () => {
    const logger = createAppLogger({ appId: "general" });
    logger.info("启动完成");
    logger.warn("配置缺失", { key: "apiKey" });
    logger.error("失败", { code: 500 });
    // 串行链：轮询等写完
    const file = path.join(testHome, "logs", "apps", "general.log");
    let lines: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 20 && lines.length < 3; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      lines = await readLines(file).catch(() => []);
    }
    expect(lines).toHaveLength(3);
    expect(lines[0].level).toBe("info");
    expect(lines[0].appId).toBe("general");
    expect(lines[1].data).toEqual({ key: "apiKey" });
    expect(lines[2].level).toBe("error");
  });

  it("落点 <home>/logs/apps/<appId>.log 且每行可独立 JSON.parse（NDJSON 完整性）", async () => {
    const logger = createAppLogger({ appId: "app_x" });
    for (let i = 0; i < 50; i += 1) {
      logger.info(`line-${i}`);
    }
    const file = path.join(testHome, "logs", "apps", "app_x.log");
    let lines: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 30 && lines.length < 50; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      lines = await readLines(file).catch(() => []);
    }
    expect(lines).toHaveLength(50);
    expect(lines[49].msg).toBe("line-49");
  });
});
