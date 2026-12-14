import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * AI SDK 防腐层守卫（批次 F-1）：本包内**只有 src/ai/** 允许 `from "ai"`。
 *
 * 为什么（W8）：ai SDK 大版本升级是消息模型+流式协议的破坏性重写。收敛后升级
 * 只改 src/ai/ 适配器与两个流式调用点——此前 17 个文件直接 import，每次升级
 * 都是全仓手术（2026-12 评审）。
 *
 * 例外：`@ai-sdk/*`（provider 包）不在此列——providers/factory 动态选择协议
 * 实现，mock 也按 provider 名（handler.test）；它们是**另一个**被防腐的边界，
 * 升级 provider 包同样只触碰 providers/factory。
 */

const SRC = path.resolve(__dirname, "..", "src");
const ADAPTER = path.join(SRC, "ai");

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("AI SDK 防腐层：src/ai/ 是唯一的 from \"ai\" 出口", () => {
  it("adapter 外不得直接 import \"ai\"", () => {
    const offenders = collect(SRC)
      .filter((f) => !f.startsWith(ADAPTER))
      .filter((f) => fs.readFileSync(f, "utf-8").includes('from "ai"'))
      .map((f) => path.relative(SRC, f));
    expect(
      offenders,
      `以下文件绕过防腐层直接 import "ai"——改从 "${path.relative(SRC, ADAPTER)}" 导入：\n` +
        offenders.join("\n")
    ).toEqual([]);
  });

  it("adapter 存在且导出项目类型名（升级不改调用方的锚点）", () => {
    const text = fs.readFileSync(path.join(ADAPTER, "index.ts"), "utf-8");
    for (const name of ["LlmMessage", "LlmTool", "LlmLanguageModel"]) {
      expect(text).toContain(name);
    }
  });
});
