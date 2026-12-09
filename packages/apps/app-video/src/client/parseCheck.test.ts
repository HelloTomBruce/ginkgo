/**
 * parseCheck 纯函数直测（DP3 拆分红利）：横幅截取、深遍历收集、
 * 严重级从键名/元素字段/hint 三路推导。
 */
import { describe, expect, it } from "vitest";
import { parseCheck } from "./parseCheck";

describe("parseCheck", () => {
  it("空/无 JSON 主体 → null", () => {
    expect(parseCheck("")).toBeNull();
    expect(parseCheck("no braces here")).toBeNull();
    expect(parseCheck("{broken")).toBeNull();
  });

  it("横幅行容错：截取首个 { 到末个 } 的 JSON 主体", () => {
    const r = parseCheck(
      'hyperframes check v0.10.23\n{"errors":[{"ruleId":"no-composition","message":"缺合成","fix":"添加 index.html"}],"warnings":[]}\ndone.'
    );
    expect(r!.findings).toHaveLength(1);
    // errors 数组键名 → error hint；ruleId 命中；fix 字段透传
    expect(r!.findings[0]).toEqual({
      rule: "no-composition",
      message: "缺合成",
      fix: "添加 index.html",
      severity: "error",
    });
  });

  it("严重级推导序：元素 warn 标注 > 键名 hint；warnings 数组默认 warning", () => {
    const r = parseCheck(
      JSON.stringify({
        warnings: [
          { rule: "soft-fps", message: "帧率偏高" }, // 无 severity → 键名 hint warning
          { rule: "odd-crop", message: "裁切异常", severity: "warning" }, // warn 标注
        ],
        errors: [{ code: "missing-font", message: "缺字体" }],
      })
    );
    expect(r!.findings[0]).toMatchObject({ rule: "soft-fps", severity: "warning" });
    expect(r!.findings[1]).toMatchObject({ rule: "odd-crop", severity: "warning" });
    // errors 键名 hint → error
    expect(r!.findings[2]).toMatchObject({ rule: "missing-font", severity: "error" });
  });

  it("修复指引字段容错：fix/hint/remediation/suggestion 任一命中", () => {
    const r = parseCheck(
      JSON.stringify({ violations: [{ rule: "a", message: "m", suggestion: "改一下" }] })
    );
    expect(r!.findings[0].fix).toBe("改一下");
    expect(r!.findings[0].severity).toBe("error"); // violations 键名 → error
  });

  it("空 findings → 空 finding 列表（非 null，Tab 走全绿分支）", () => {
    const r = parseCheck('{"errors":[],"warnings":[]}');
    expect(r).toEqual({ findings: [] });
  });
});
