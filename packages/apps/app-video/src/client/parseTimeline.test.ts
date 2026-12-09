/**
 * parseTimeline 纯函数直测（DP3 拆分红利）：容错深遍历、语义命名、TTL 兜底。
 */
import { describe, expect, it } from "vitest";
import { parseTimeline } from "./parseTimeline";

describe("parseTimeline", () => {
  it("空/非法输出 → null（Tab 回落原始 JSON）", () => {
    expect(parseTimeline("")).toBeNull();
    expect(parseTimeline("  \n")).toBeNull();
    expect(parseTimeline("not json")).toBeNull();
    expect(parseTimeline("{}")).toBeNull(); // 无 clip
  });

  it("不锁定顶层结构：深遍历收集带 start/end 的对象", () => {
    const r = parseTimeline(
      JSON.stringify({
        metadata: { version: 2 },
        tracks: [
          { clips: [{ start: 0, end: 3, name: "index" }] },
          { scenes: [{ absStart: 3, absEnd: 7.5, file: "compositions/scene-1.html", trackIndex: 2 }] },
        ],
      })
    );
    expect(r).not.toBeNull();
    expect(r!.clips).toHaveLength(2);
    expect(r!.total).toBe(7.5);
    // 文件名美化：去前缀/后缀，index → 主时间线
    expect(r!.clips[0]).toMatchObject({ label: "主时间线", start: 0, end: 3, lane: 1 });
    expect(r!.clips[1]).toMatchObject({ label: "scene-1", start: 3, end: 7.5, lane: 2 });
  });

  it("服务端标签优先（composition-id · 标题文案）", () => {
    const r = parseTimeline(
      JSON.stringify({ clips: [{ start: 0, end: 2, file: "index" }] }),
      { index: "主时间线 · 产品介绍" }
    );
    expect(r!.clips[0].label).toBe("主时间线 · 产品介绍");
  });

  it("非法 clip（end<=start / 非数值）被跳过，无名 clip 回落默认文案", () => {
    const r = parseTimeline(
      JSON.stringify({
        a: { start: 5, end: 5 }, // end == start → 跳过
        b: { start: "x", end: 9 }, // 非数值 → 跳过
        c: { start: 1, end: 4 },
      })
    );
    expect(r!.clips).toHaveLength(1);
    // 无任何命名字段的 clip → 默认文案 "clip"（原实现契约）
    expect(r!.clips[0].label).toBe("clip");
  });
});
