import { describe, expect, it } from "vitest";
import { planSandboxRetention, type SandboxDirEntry } from "./storageRetention";

/** 纯函数矩阵：目录按 mtime 判龄 / 数量上限；语义随用例名自述（W5d） */
const now = 1_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function entry(rel: string, ageDays: number): SandboxDirEntry {
  return { rel, abs: `/root/${rel}`, mtimeMs: now - ageDays * DAY };
}

describe("planSandboxRetention", () => {
  it("maxAgeDays：过期目录进计划", () => {
    const plan = planSandboxRetention(
      [entry("analytics/sess-old", 100), entry("analytics/sess-new", 1)],
      { workspaces: { maxAgeDays: 90 } },
      now
    );
    expect(plan.items.map((i) => i.rel)).toEqual(["analytics/sess-old"]);
  });

  it("maxCount：按 mtime 保留最近 N 个，其余进计划", () => {
    const plan = planSandboxRetention(
      [
        entry("analytics/s1", 1),
        entry("analytics/s2", 2),
        entry("general/s3", 3),
      ],
      { workspaces: { maxCount: 2 } },
      now
    );
    expect(plan.items.map((i) => i.rel)).toEqual(["general/s3"]);
  });

  it("未配置 → 空计划（行为零变更）", () => {
    expect(
      planSandboxRetention([entry("a/s", 400)], {}, now).items
    ).toEqual([]);
  });

  it("两个策略命中同一条不重复", () => {
    const plan = planSandboxRetention(
      [entry("a/s-old", 100), entry("a/s-new", 1)],
      { workspaces: { maxAgeDays: 90, maxCount: 1 } },
      now
    );
    expect(plan.items.map((i) => i.rel)).toEqual(["a/s-old"]);
  });

  it("plan 带 scanned 计数（doctor 展示用）", () => {
    const plan = planSandboxRetention(
      [entry("a/s1", 1), entry("a/s2", 2)],
      { workspaces: { maxAgeDays: 90 } },
      now
    );
    expect(plan.scanned).toBe(2);
    expect(plan.items).toEqual([]);
  });
});
