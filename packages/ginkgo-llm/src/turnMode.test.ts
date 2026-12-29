import { describe, expect, it } from "vitest";
import { mergeAuthoritativeTurn, normalizeTurn } from "./turnMode";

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

/**
 * 来源 C：会话态合议（elevate-only）。
 * 方向收口是安全属性：会话权威态至多把「请求 plan（无 confirm）」提升为 build
 * （事故形态：旧链路丢确认语义）；降档永不采信（PUT 时延竞态保护）。
 */
describe("mergeAuthoritativeTurn（来源 C：会话态合议，elevate-only）", () => {
  it("请求 plan（无 confirm）+ 权威 build → 提升 build（事故形态）", () => {
    expect(
      mergeAuthoritativeTurn({ mode: "plan", confirm: false }, { mode: "build", confirm: false }),
    ).toEqual({ mode: "build", confirm: false });
  });

  it("降档永不采信：请求 build + 权威 plan → 维持 build（PUT 时延竞态保护）", () => {
    expect(
      mergeAuthoritativeTurn({ mode: "build", confirm: false }, { mode: "plan", confirm: false }),
    ).toEqual({ mode: "build", confirm: false });
  });

  it("confirm 轮不吃合议（confirm 蕴含 build，语义独立）", () => {
    expect(
      mergeAuthoritativeTurn({ mode: "build", confirm: true }, { mode: "build", confirm: false }),
    ).toEqual({ mode: "build", confirm: true });
    // normalizeTurn 保证 confirm 轮必为 build+confirm（plan+confirm 互斥在归一层收敛）；
    // merge 不重复归一职责：即使收到异常形态也原样透传（不伪造 confirm 语义）
    expect(
      mergeAuthoritativeTurn({ mode: "plan", confirm: true }, { mode: "build", confirm: false }),
    ).toEqual({ mode: "plan", confirm: true });
  });

  it("权威与请求一致 / 权威缺省 → 原样返回", () => {
    expect(
      mergeAuthoritativeTurn({ mode: "plan", confirm: false }, { mode: "plan", confirm: false }),
    ).toEqual({ mode: "plan", confirm: false });
    expect(mergeAuthoritativeTurn({ mode: "build", confirm: false }, undefined)).toEqual({
      mode: "build",
      confirm: false,
    });
  });
});
