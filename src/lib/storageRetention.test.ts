import { describe, expect, it } from "vitest";
import { planRetention } from "./storageRetention";

/** 纯函数矩阵：策略语义 + 永不清默认工作区/外部目录（W5d） */
const now = 1_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function rec(id: string, updatedAt: number, path?: string) {
  return { id, name: id, updatedAt, path };
}

describe("planRetention", () => {
  it("maxAgeDays：过期沙箱进计划；默认工作区与外部目录永不清", () => {
    const plan = planRetention(
      [
        rec("ws_default", now - 400 * DAY), // 默认：永不清
        rec("ws_old", now - 100 * DAY), // 过期
        rec("ws_fresh", now - 1 * DAY),
        rec("ws_mounted", now - 400 * DAY, "/Users/x/my-repo"), // 外部目录：永不清
      ],
      { workspaces: { maxAgeDays: 90 } },
      now
    );
    expect(plan.map((i) => i.id)).toEqual(["ws_old"]);
  });

  it("maxCount：保留最近 N 个沙箱，其余进计划", () => {
    const plan = planRetention(
      [
        rec("ws_default", now),
        rec("ws_1", now - 1 * DAY),
        rec("ws_2", now - 2 * DAY),
        rec("ws_3", now - 3 * DAY),
      ],
      { workspaces: { maxCount: 2 } },
      now
    );
    // 保留最近 2 个候选（ws_1/ws_2），清 ws_3
    expect(plan.map((i) => i.id)).toEqual(["ws_3"]);
  });

  it("未配置 → 空计划（行为零变更）", () => {
    expect(planRetention([rec("ws_old", now - 400 * DAY)], {}, now)).toEqual([]);
  });

  it("两个策略命中同一条不重复", () => {
    const plan = planRetention(
      [rec("ws_old", now - 100 * DAY), rec("ws_1", now - 1 * DAY)],
      { workspaces: { maxAgeDays: 90, maxCount: 1 } },
      now
    );
    expect(plan.map((i) => i.id)).toEqual(["ws_old"]);
  });
});
