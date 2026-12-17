import { describe, it, expect } from "vitest";
import { extractQueryRows } from "./queryRows";

describe("extractQueryRows 工具结果行数组协议解析", () => {
  it("顶层数组（非空且全为 plain object）原样返回", () => {
    const rows = [{ a: 1 }, { a: 2 }];
    expect(extractQueryRows(rows)).toEqual(rows);
  });

  it("常见包裹键按顺序取第一个有效行数组", () => {
    expect(extractQueryRows({ rows: [{ id: 1 }] })).toEqual([{ id: 1 }]);
    expect(extractQueryRows({ data: [{ id: 2 }] })).toEqual([{ id: 2 }]);
    expect(extractQueryRows({ items: [{ id: 3 }] })).toEqual([{ id: 3 }]);
    expect(extractQueryRows({ list: [{ id: 4 }] })).toEqual([{ id: 4 }]);
    expect(extractQueryRows({ records: [{ id: 5 }] })).toEqual([{ id: 5 }]);
    expect(extractQueryRows({ results: [{ id: 6 }] })).toEqual([{ id: 6 }]);
  });

  it("空数组/标量/含非对象元素/嵌套数组均返回 null", () => {
    expect(extractQueryRows([])).toBeNull();
    expect(extractQueryRows({ rows: [] })).toBeNull();
    expect(extractQueryRows([1, 2, 3])).toBeNull();
    expect(extractQueryRows(["a"])).toBeNull();
    expect(extractQueryRows([[1, 2]])).toBeNull();
    expect(extractQueryRows(42)).toBeNull();
    expect(extractQueryRows("rows")).toBeNull();
    expect(extractQueryRows(null)).toBeNull();
    expect(extractQueryRows(undefined)).toBeNull();
    expect(extractQueryRows({ rows: "not-array" })).toBeNull();
  });

  it("多个包裹键并存时跳过无效值取下一个有效键", () => {
    expect(
      extractQueryRows({ rows: [], data: [{ ok: true }], items: [{ x: 1 }] })
    ).toEqual([{ ok: true }]);
  });

  it("数组元素混入原始值时拒绝整组", () => {
    expect(extractQueryRows([{ a: 1 }, "x"])).toBeNull();
    expect(extractQueryRows({ data: [{ a: 1 }, null] })).toBeNull();
  });
});
