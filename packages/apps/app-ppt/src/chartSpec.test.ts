import { describe, it, expect } from "vitest";
import {
  validateSlideChart,
  chartSeriesOf,
  CHART_LAYOUT_TYPES,
  type SlideChartSpec,
} from "./chartSpec";

/**
 * chart 布局逐类型校验：11 种类型的合法夹具全通过 + 关键非法形态给出可自修文案。
 * 旧三型（bar/line/pie）的错误文案逐字保留（compileDeck 向后兼容锁依赖）。
 */

function errs(chart: SlideChartSpec): string[] {
  const errors: string[] = [];
  validateSlideChart(chart, "第 2 页", errors);
  return errors;
}

const VALID: SlideChartSpec[] = [
  { type: "bar", labels: ["A", "B"], values: [1, 2] },
  { type: "bar", labels: ["A", "B"], series: [{ name: "2024", values: [1, 2] }, { name: "2025", values: [3, 4] }] },
  { type: "stacked-bar", labels: ["A", "B"], series: [{ name: "线上", values: [1, 2] }, { name: "线下", values: [2, 1] }] },
  { type: "line", labels: ["A", "B"], values: [5, 3] },
  { type: "area", labels: ["A", "B", "C"], values: [1, 3, 2] },
  { type: "combo", labels: ["A", "B", "C"], series: [{ name: "销量", values: [3, 5, 2] }, { name: "增速", values: [8, 6, 9] }] },
  { type: "pie", labels: ["甲", "乙"], values: [60, 40] },
  { type: "donut", labels: ["甲", "乙"], values: [60, 40] },
  { type: "scatter", points: [{ x: 1, y: 2 }, { x: 3, y: 5 }] },
  { type: "gauge", value: 72 },
  { type: "gauge", value: 18, min: 10, max: 30 },
  { type: "heatmap", rows: ["华东", "华南"], columns: ["Q1", "Q2"], matrix: [[1, 5], [3, 7]] },
  { type: "table", tableColumns: ["项目", "状态"], tableRows: [["交付", "完成"], ["验收", "进行中"]] },
];

describe("validateSlideChart 逐类型校验", () => {
  it("11 种类型的合法夹具全部通过", () => {
    expect(CHART_LAYOUT_TYPES).toHaveLength(11);
    for (const chart of VALID) {
      expect(errs(chart), `类型 ${chart.type} 应通过校验`).toEqual([]);
    }
  });

  it("非法 type 给出全量类型清单文案", () => {
    expect(errs({ type: "treemap" } as unknown as SlideChartSpec)[0]).toContain("type 仅支持");
    expect(errs({ type: "treemap" } as unknown as SlideChartSpec)[0]).toContain("gauge");
  });

  it("旧三型等长破坏：文案逐字保留（向后兼容锁）", () => {
    expect(errs({ type: "bar", labels: ["A"], values: [1, 2] })).toEqual([
      "第 2 页（chart）labels 与 values 必须为等长非空数组且 values 全为数值",
    ]);
  });

  it("values 与 series 同时存在：以 series 为准的歧义提示", () => {
    expect(
      errs({
        type: "bar",
        labels: ["A", "B"],
        values: [1, 2],
        series: [{ values: [1, 2] }, { values: [3, 4] }],
      })[0]
    ).toContain("以 series 为准，请移除冗余 values");
  });

  it("stacked-bar：序列不足或长度不齐给可自修文案", () => {
    expect(errs({ type: "stacked-bar", labels: ["A"], values: [1] })[0]).toContain("至少两个 series");
    const e = errs({
      type: "stacked-bar",
      labels: ["A", "B"],
      series: [{ name: "x", values: [1] }, { name: "y", values: [2, 3] }],
    });
    expect(e[0]).toContain("series 各序列必须与 labels 等长");
  });

  it("stacked-bar：负值堆叠被约束（HTML/PPTX 渲染语义不一致）", () => {
    const e = errs({
      type: "stacked-bar",
      labels: ["A", "B"],
      series: [{ name: "盈", values: [3, 5] }, { name: "亏", values: [-2, 1] }],
    });
    expect(e[0]).toContain("非负");
    expect(e[0]).toContain("改用 bar 多序列或 combo");
    // 正值堆叠不受影响
    expect(
      errs({
        type: "stacked-bar",
        labels: ["A", "B"],
        series: [{ name: "a", values: [3, 5] }, { name: "b", values: [2, 1] }],
      })
    ).toEqual([]);
  });

  it("chartSeriesOf：多序列缺省名统一为「系列 N」（HTML 图例与 PPTX 图例同源）", () => {
    const named = chartSeriesOf({
      type: "bar",
      labels: ["A"],
      series: [{ name: "2024", values: [1] }, { values: [2] }],
    });
    expect(named.map((s) => s.name)).toEqual(["2024", "系列 2"]);
    const single = chartSeriesOf({ type: "bar", labels: ["A"], values: [1] });
    expect(single[0].name).toBe("系列 1");
  });

  it("combo：需恰好两个 series 且首柱次线", () => {
    expect(errs({ type: "combo", labels: ["A"], series: [{ values: [1] }] })[0]).toContain(
      "恰好两个 series"
    );
  });

  it("scatter：点位不足或非数值给字段级文案", () => {
    expect(errs({ type: "scatter", points: [{ x: 1, y: 2 }] })[0]).toContain("≥2 项");
    expect(
      errs({ type: "scatter", points: [{ x: 1, y: 2 }, { x: Number.NaN, y: 3 }] })[0]
    ).toContain("有限数值");
  });

  it("gauge：缺 value / 越界给区间文案", () => {
    expect(errs({ type: "gauge" })[0]).toContain("缺 value");
    expect(errs({ type: "gauge", value: 120 })[0]).toContain("value 需在 [min, max] 区间内");
    expect(errs({ type: "gauge", value: 5, min: 10, max: 5 })[0]).toContain("max 必须大于 min");
  });

  it("heatmap：形状不匹配与行列超预算分别给文案", () => {
    expect(
      errs({ type: "heatmap", rows: ["华东", "华南"], columns: ["Q1", "Q2"], matrix: [[1, 5]] })[0]
    ).toContain("rows×columns 形状");
    expect(
      errs({
        type: "heatmap",
        rows: Array.from({ length: 13 }, (_v, i) => `r${i}`),
        columns: ["Q1"],
        matrix: Array.from({ length: 13 }, () => [1]),
      })[0]
    ).toContain("行列数超出预算");
  });

  it("table：行数超限与列数不齐给文案", () => {
    expect(errs({ type: "table", tableColumns: ["A"], tableRows: [] })[0]).toContain(
      "tableRows 每行须为与 tableColumns 等长的字符串数组（1-12 行）"
    );
    expect(
      errs({ type: "table", tableColumns: ["A", "B"], tableRows: [["只有一格"]] })[0]
    ).toContain("1-12 行");
  });
});
