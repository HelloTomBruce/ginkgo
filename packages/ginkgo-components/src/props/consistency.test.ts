import { describe, it, expect } from "vitest";
import { analyticsLibrary } from "../index";
import { serverLibrary } from "../serverLibrary";
import { renderComponentKitDocumentation } from "../docGenerator";

/**
 * 双面一致性守护：React 面（analyticsLibrary）与 Schema 面（serverLibrary）
 * 必须描述**同一组组件、同一份 props**。
 *
 * 历史上这两面是手工同步的（serverLibrary 手抄 24 个组件的 props），
 * 已经漂移过：DataTable.pageSize 只在 React 面存在，导致模型不知道可以传它。
 * 本测试防止再次发生。
 */
type Lib = { components: Record<string, { props: unknown; description?: string }> };

const client = analyticsLibrary as unknown as Lib;
const server = serverLibrary as unknown as Lib;

describe("组件双面一致性（React 面 vs Schema 面）", () => {
  it("两面组件名集合完全相同", () => {
    expect(Object.keys(server.components).sort()).toEqual(
      Object.keys(client.components).sort()
    );
  });

  it("同一组件的 props 是同一个对象引用（同源，非同构复制）", () => {
    for (const [name, def] of Object.entries(server.components)) {
      expect(
        (client.components[name]?.props as object) === (def.props as object),
        `${name} 的 props 未共用同一引用——两面已分叉`
      ).toBe(true);
    }
  });

  it("doc 生成覆盖全部组件，且签名含全部 props 字段", () => {
    const doc = renderComponentKitDocumentation(serverLibrary);
    for (const [name, def] of Object.entries(server.components)) {
      if (name === "Root") continue; // Root 在语法规则里单独解释
      expect(doc, `${name} 未出现在组件文档`).toContain(`**${name}(`);
      const shape = (def.props as { shape: Record<string, unknown> }).shape;
      const line = doc.split("\n").find((l) => l.includes(`**${name}(`))!;
      for (const field of Object.keys(shape)) {
        expect(line, `${name}.${field} 未出现在签名中`).toContain(field);
      }
    }
  });

  it("已知漂移字段已修复（DataTable.pageSize 两面都有）", () => {
    const shape = (server.components.DataTable.props as { shape: Record<string, unknown> })
      .shape;
    expect(Object.keys(shape)).toContain("pageSize");
  });
});
