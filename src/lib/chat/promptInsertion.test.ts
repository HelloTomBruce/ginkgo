import { describe, it, expect } from "vitest";
import { mergePromptIntoInput } from "./promptInsertion";

describe("mergePromptIntoInput", () => {
  it("默认模式直接覆盖原有输入", () => {
    expect(mergePromptIntoInput("已有主题", "新推荐语句")).toBe("新推荐语句");
    expect(mergePromptIntoInput("已有主题", "新推荐语句", { append: false })).toBe(
      "新推荐语句"
    );
  });

  it("append=true 且原输入为空时直接返回片段", () => {
    expect(mergePromptIntoInput("", "[预设] 示例", { append: true })).toBe("[预设] 示例");
    expect(mergePromptIntoInput("   \n ", "[预设] 示例", { append: true })).toBe(
      "[预设] 示例"
    );
  });

  it("append=true 时在已有输入末尾空行追加，保留用户主题", () => {
    expect(
      mergePromptIntoInput("帮我做一份 Q3 产品汇报\n", "[预设] A", { append: true })
    ).toBe("帮我做一份 Q3 产品汇报\n\n[预设] A");
  });

  it("append=true 且命中 replacePrefix 时就地替换同前缀段落并保留其余输入", () => {
    const initial = "帮我做一份 Q3 产品汇报\n\n[标签：旧模板]\n旧参数\n\n补充数据说明";
    const merged = mergePromptIntoInput(initial, "[标签：新模板]\n新参数", {
      append: true,
      replacePrefix: "[标签：",
    });
    expect(merged).toBe("帮我做一份 Q3 产品汇报\n\n[标签：新模板]\n新参数\n\n补充数据说明");
  });
});
