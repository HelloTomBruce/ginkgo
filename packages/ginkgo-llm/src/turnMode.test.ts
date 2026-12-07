import { describe, expect, it } from "vitest";
import { normalizeTurn } from "./turnMode";

/**
 * 轮次语义归一契约（P1）：
 * - 只有两个档位：plan / build；
 * - `confirm` 是"本轮由确认动作发起"的来源标记，只认严格 true；
 * - 旧客户端值 `direct` / `execute` 在传输层收敛，SDK 类型不再暴露。
 */
describe("normalizeTurn", () => {
  it("plan → plan（不带 confirm）", () => {
    expect(normalizeTurn("plan", undefined)).toEqual({ mode: "plan", confirm: false });
  });

  it("build / 缺省 / 非法值 → build", () => {
    expect(normalizeTurn("build", undefined)).toEqual({ mode: "build", confirm: false });
    expect(normalizeTurn(undefined, undefined)).toEqual({ mode: "build", confirm: false });
    expect(normalizeTurn("whatever", undefined)).toEqual({ mode: "build", confirm: false });
  });

  it("旧值 direct 等价于 build", () => {
    expect(normalizeTurn("direct", undefined)).toEqual({ mode: "build", confirm: false });
  });

  it("旧值 execute 等价于 build + confirm", () => {
    expect(normalizeTurn("execute", undefined)).toEqual({ mode: "build", confirm: true });
  });

  it("build 透传 body.confirm", () => {
    expect(normalizeTurn("build", true)).toEqual({ mode: "build", confirm: true });
    expect(normalizeTurn(undefined, true)).toEqual({ mode: "build", confirm: true });
  });

  it("plan 与 confirm 互斥：confirm 蕴含 build", () => {
    expect(normalizeTurn("plan", true)).toEqual({ mode: "build", confirm: true });
  });

  it("confirm 只认严格 true（truthy 字符串/数字不生效）", () => {
    expect(normalizeTurn("build", "true")).toEqual({ mode: "build", confirm: false });
    expect(normalizeTurn("build", 1)).toEqual({ mode: "build", confirm: false });
    expect(normalizeTurn("build", null)).toEqual({ mode: "build", confirm: false });
  });
});
