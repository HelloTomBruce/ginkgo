import type { Library } from "@openuidev/lang-core";
import { z } from "zod";

/**
 * 组件 kit 文档生成**机制件**（通用基建，v2 归账 §6 修正回迁留守）：
 * 遍历 Library 的组件定义自动生成 System Prompt 的 Visual Component Kit 段落，
 * 消除各应用 prompt.ts 手工维护组件名/参数/描述的硬编码。
 *
 * **领域指引文案归应用**：`customGuides` 由调用方传入（如 analytics 的
 * DEFAULT_COMPONENT_PROMPT_GUIDES），本包不内置任何应用域组件的指引文案
 * ——缺省空表，组件回落自身 description。
 */

/**
 * 从组件 props 的 Zod Schema 提取方法签名中的参数列表字符串
 * 例如：(title, subtitle?, kpis?, charts?)
 */
export function extractPropsSignature(schema: z.ZodTypeAny): string {
  if (!(schema instanceof z.ZodObject)) {
    return "()";
  }
  const shape = schema.shape as Record<string, z.ZodTypeAny>;
  const params: string[] = [];

  for (const [key, propSchema] of Object.entries(shape)) {
    const isOptional = propSchema.isOptional();
    params.push(isOptional ? `${key}?` : key);
  }

  return `(${params.join(", ")})`;
}

/**
 * 遍历 Library 中的组件定义，自动生成 System Prompt 的 Visual Component Kit 说明段落。
 * 消除 prompt.ts 中手工维护 20+ 组件名、参数和描述的硬编码。
 */
export function renderComponentKitDocumentation(
  library: Library,
  customGuides: Record<string, string> = {}
): string {
  const lines: string[] = [
    "## Visual Component Kit (Dashboard DSL):",
    "You have a rich set of declarative components available:",
  ];

  // 排除 Root 根容器（Root 在 syntax rules 中单独解释）
  for (const [name, def] of Object.entries(library.components)) {
    if (name === "Root") continue;

    const signature = extractPropsSignature(def.props as z.ZodTypeAny);
    const guide = customGuides[name] ?? def.description ?? "";

    lines.push(`- **${name}${signature}**: ${guide}`);
  }

  return lines.join("\n");
}
