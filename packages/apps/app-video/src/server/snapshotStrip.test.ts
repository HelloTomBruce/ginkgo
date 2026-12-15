import { describe, expect, it } from "vitest";
import { extractWindows, sampleKeyframeTimes } from "./tools";

/** 确定性关键帧采样（同一输入永远同一组时刻） */
describe("extractWindows（timeline JSON 深遍历）", () => {
  it("收集 absStart/absEnd 窗口，忽略非数值项", () => {
    const tl = {
      clips: [
        { absStart: 0, absEnd: 6, name: "s1" },
        { absStart: 6, absEnd: 14, name: "s2" },
        { garbage: true },
      ],
      duration: 14,
    };
    const wins = extractWindows(JSON.stringify(tl));
    expect(wins).toEqual([
      { start: 0, end: 6 },
      { start: 6, end: 14 },
    ]);
  });

  it("非法 JSON / 空 clip → 空数组", () => {
    expect(extractWindows("not json")).toEqual([]);
    expect(extractWindows("{}")).toEqual([]);
  });
});

describe("sampleKeyframeTimes（中点 + 黄金点，去重截断）", () => {
  it("每个 clip 产出中点与黄金点", () => {
    const times = sampleKeyframeTimes(
      [
        { start: 0, end: 6 },
        { start: 6, end: 14 },
      ],
      20
    );
    // clip1: 3 与 3.71；clip2: 10 与 10.94
    expect(times).toContain(3);
    expect(times).toContain(3.71);
    expect(times).toContain(10);
    expect(times).toContain(10.94);
  });

  it("同一输入永远同一组时刻（确定性）", () => {
    const wins = [
      { start: 0, end: 30 },
      { start: 30, end: 60 },
    ];
    expect(sampleKeyframeTimes(wins)).toEqual(sampleKeyframeTimes(wins));
  });

  it("去重：相邻采样点间隔 < 0.4s 被合并", () => {
    // 极窄 clip：中点与黄金点几乎重合，且与相邻 clip 采样点密集
    const times = sampleKeyframeTimes(
      [
        { start: 0, end: 0.3 },
        { start: 0.3, end: 0.6 },
        { start: 0.6, end: 0.9 },
      ],
      20
    );
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(0.4);
    }
  });

  it("max 截断：超出上限均匀丢弃（保序保前段）", () => {
    const wins = Array.from({ length: 20 }, (_, i) => ({ start: i * 2, end: i * 2 + 2 }));
    const times = sampleKeyframeTimes(wins, 6);
    expect(times).toHaveLength(6);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

import { extractTimelineDuration, sampleEvenTimes } from "./tools";

describe("root timeline 兜底采样", () => {
  it("从 timeline.duration 读取总时长（tracks 为空也可用）", () => {
    expect(
      extractTimelineDuration(JSON.stringify({ timeline: { duration: 30, tracks: [] } }))
    ).toBe(30);
    expect(extractTimelineDuration("not json")).toBeUndefined();
    expect(extractTimelineDuration(JSON.stringify({ timeline: { duration: 0 } }))).toBeUndefined();
  });

  it("无 clip 窗口时按总时长确定性均匀采样", () => {
    const times = sampleEvenTimes(30, 6);
    expect(times).toHaveLength(6);
    expect(times[0]).toBeGreaterThanOrEqual(0);
    expect(times[times.length - 1]).toBeLessThanOrEqual(30);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(sampleEvenTimes(30, 6)).toEqual(times);
    expect(sampleEvenTimes(0, 6)).toEqual([]);
  });
});
