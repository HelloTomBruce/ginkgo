import { describe, it, expect } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { buildDesignPrompt } from "./prompt";

describe("buildDesignPrompt 设计系统产物格式契约", () => {
  it("明确要求 v3 files 索引、列表格式 tokens.json，并禁止 DTCG 映射", () => {
    const prompt = buildDesignPrompt({
      mode: "build",
      locale: "zh-CN",
    } as AppServerContext);
    expect(prompt).toContain("design_system_init");
    expect(prompt).toContain("design_system_check");
    expect(prompt).toContain('"layout": "files"');
    expect(prompt).toContain("createdOnFiles");
    expect(prompt).toContain("project/tokens.json");
    expect(prompt).toContain("禁止 DTCG");
    expect(prompt).toContain("design_system_serve");
  });
});
