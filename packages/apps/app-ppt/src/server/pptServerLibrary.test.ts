import { describe, it, expect } from "vitest";
import { renderComponentKitDocumentation } from "@ginkgolab/components/server";
import { z } from "zod";
import { pptServerLibrary } from "./pptServerLibrary";
import { pptLibrary } from "../client/pptLibrary";
import { buildPptSystemPrompt } from "../prompt";

/**
 * 双面一致性：ppt 的 Schema 面（服务端 Prompt/校验）与 React 面（浏览器渲染）
 * 必须描述同一组组件、同一份 props——否则 Prompt 文档与真实渲染会漂移。
 */
describe("ppt UiSpec 双面库一致性", () => {
  it("两面组件名集合一致（Root + SlideThumbnails）", () => {
    const serverNames = (pptServerLibrary as unknown as { components: Record<string, unknown> })
      .components;
    const clientNames = (pptLibrary as unknown as { components: Record<string, unknown> })
      .components;
    expect(Object.keys(serverNames).sort()).toEqual(Object.keys(clientNames).sort());
  });

  it("两面共用同一份 props 定义（字段集合与顺序一致）", () => {
    const pick = (lib: unknown) =>
      Object.entries((lib as { components: Record<string, { props: z.ZodTypeAny }> }).components)
        .map(([name, def]) => {
          const shape = (def.props as z.ZodObject<z.ZodRawShape>).shape;
          return [name, Object.keys(shape)] as const;
        })
        .sort(([a], [b]) => a.localeCompare(b));
    expect(pick(pptServerLibrary)).toEqual(pick(pptLibrary));
  });

  it("组件文档由 Schema 面自动生成（含位置参数签名）", () => {
    const doc = renderComponentKitDocumentation(pptServerLibrary);
    expect(doc).toContain("SlideThumbnails");
    // 签名顺序 = props 声明顺序 = DSL 位置参数顺序
    expect(doc).toMatch(
      /SlideThumbnails\(canvas, typeScale, palette, slides, titles\?, scale\?, style\?\)/
    );
    // Root 在语法规则里单独解释，不应出现在 kit 文档中
    expect(doc).not.toMatch(/^- \*\*Root/m);
  });

  it("build + confirm 档 prompt 含自动生成的组件文档与 spec-first 预览指引", () => {
    const prompt = buildPptSystemPrompt({ mode: "build", confirm: true } as never);
    expect(prompt).toContain("SlideThumbnails(canvas, typeScale, palette, slides");
    // 草稿预览调用形态（全模式）+ previewDsl 权威预览（execute 专属）双通道并存
    expect(prompt).toContain("按位置传参");
    expect(prompt).toContain("previewDsl");
    expect(prompt).toContain("权威预览");
    // 动态参数值表仍在（style 相关，无法由 schema 生成）
    expect(prompt).toContain("参数表");
  });
});
