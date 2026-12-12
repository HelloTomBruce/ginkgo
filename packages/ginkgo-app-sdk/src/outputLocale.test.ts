import { describe, it, expect } from "vitest";
import { outputLanguageInstruction, resolveOutputLocale } from "./outputLocale";

/**
 * 输出语言指令（docs/i18n-plan.md §5 第三条轴）。
 * 关键不变量：中文（含缺省）返回空串——应用既有中文 prompt 行为逐字节不变。
 */
describe("resolveOutputLocale", () => {
  it("outputLocale 覆盖优先于界面语言", () => {
    expect(resolveOutputLocale({ locale: "zh-CN", outputLocale: "en-US" })).toBe("en-US");
  });

  it("未覆盖时跟随界面语言", () => {
    expect(resolveOutputLocale({ locale: "en-US" })).toBe("en-US");
  });

  it("都未携带时缺省中文", () => {
    expect(resolveOutputLocale({})).toBe("zh-CN");
  });
});

describe("outputLanguageInstruction", () => {
  it("中文（含缺省）返回空串：既有 prompt 零变化", () => {
    expect(outputLanguageInstruction({})).toBe("");
    expect(outputLanguageInstruction({ locale: "zh-CN" })).toBe("");
    expect(outputLanguageInstruction({ locale: "zh-TW" })).toBe("");
  });

  it("英文输出明确的语言约束", () => {
    const instruction = outputLanguageInstruction({ locale: "en-US" });
    expect(instruction).toContain("## Output language");
    expect(instruction).toContain("English");
    expect(instruction).toContain("en-US");
  });

  it("outputLocale 覆盖生效", () => {
    const instruction = outputLanguageInstruction({ locale: "zh-CN", outputLocale: "en-US" });
    expect(instruction).toContain("English");
  });

  it("未知语言标签回落标签本身（不抛错）", () => {
    const instruction = outputLanguageInstruction({ locale: "xx-YY" });
    expect(instruction).toContain("xx-YY");
  });
});
