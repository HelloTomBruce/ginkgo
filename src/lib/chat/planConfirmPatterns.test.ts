import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setLocale, setOutputLocale } from "@/i18n";
import { resolvePlanConfirmPatterns } from "./planConfirmPatterns";

/** i18n 评审 D1：patterns 属输出语言轴——匹配点按当前输出语言实时解析 */

const PC = {
  patterns: ["请确认", "默认短语"],
  patternsByOutputLocale: {
    "en-US": ["please confirm", "confirm the plan"],
    "zh-CN": ["请确认", "确认方案"],
  },
  label: "确认",
  actionPrompt: "go",
};

beforeEach(() => {
  setLocale("zh-CN");
  setOutputLocale(null);
});
afterEach(() => setOutputLocale(null));

describe("resolvePlanConfirmPatterns", () => {
  it("无 planConfirm → 空数组", () => {
    expect(resolvePlanConfirmPatterns(undefined)).toEqual([]);
  });

  it("回落：无 patternsByOutputLocale 时用 patterns", () => {
    expect(resolvePlanConfirmPatterns({ ...PC, patternsByOutputLocale: undefined })).toEqual([
      "请确认",
      "默认短语",
    ]);
  });

  it("输出语言轴：setOutputLocale(en-US) → 取 en 覆盖（界面语言不参与）", () => {
    setOutputLocale("en-US");
    expect(resolvePlanConfirmPatterns(PC)).toEqual(["please confirm", "confirm the plan"]);
  });

  it("输出语言未设置 → 跟随界面语言（setLocale en-US → en 覆盖）", () => {
    setLocale("en-US");
    expect(resolvePlanConfirmPatterns(PC)).toEqual(["please confirm", "confirm the plan"]);
  });

  it("空数组 = 显式关闭该语言匹配（nullish 语义，不回落 patterns）", () => {
    setOutputLocale("en-US");
    const explicitOff = { ...PC, patternsByOutputLocale: { "en-US": [] } };
    expect(resolvePlanConfirmPatterns(explicitOff)).toEqual([]);
  });

  it("输出语言无该语言覆盖 → 回落 patterns（不猜测近似语言）", () => {
    setOutputLocale("en-US");
    const noEnCoverage = { ...PC, patternsByOutputLocale: { "zh-CN": ["请确认"] } };
    expect(resolvePlanConfirmPatterns(noEnCoverage)).toEqual(["请确认", "默认短语"]);
  });
});
