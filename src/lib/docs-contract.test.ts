import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 文档站契约投影守卫：docs/.vitepress/theme/contract-dark-bridge.css 必须与
 * 平台契约 theme.css 的暗色块逐字同步。
 *
 * 背景：产品暗色跟随系统（media query），文档站外观由 VitePress 的 .dark class
 * 驱动——同一份暗色值需要两个触发器。theme.css 是唯一事实来源，桥接文件是机械
 * 投影；改 theme.css 暗色块而忘了重投影时，这里会红。
 */

const THEME_CSS = path.resolve(
  __dirname,
  "../../packages/ginkgo-components/src/styles/theme.css"
);
const BRIDGE_CSS = path.resolve(
  __dirname,
  "../../docs/.vitepress/theme/contract-dark-bridge.css"
);

/** 抽取声明对（token → 值），注释与空白不参与比较 */
async function declarationsOf(file: string, selectorPattern: RegExp): Promise<Map<string, string>> {
  const css = await fs.readFile(file, "utf8");
  const m = css.match(selectorPattern);
  if (!m) return new Map();
  const map = new Map<string, string>();
  const decl = /--[\w-]+:\s*([^;]+);/g;
  let d: RegExpExecArray | null;
  while ((d = decl.exec(m[0])) !== null) {
    const sep = d[0].indexOf(":");
    map.set(d[0].slice(0, sep).trim(), d[1].trim());
  }
  return map;
}

describe("文档站暗色桥接与平台契约同步", () => {
  it("contract-dark-bridge.css 与 theme.css 暗色块逐声明一致", async () => {
    const source = await declarationsOf(THEME_CSS, /@media \(prefers-color-scheme: dark\)[\s\S]*?\n\}/);
    const bridge = await declarationsOf(BRIDGE_CSS, /html\.dark \{[\s\S]*?\n\s*\}/);

    expect(bridge.size, "桥接文件为空——投影生成失败").toBeGreaterThan(0);

    const missing: string[] = [];
    const drifted: string[] = [];
    for (const [name, value] of source) {
      if (!bridge.has(name)) missing.push(name);
      else if (bridge.get(name) !== value)
        drifted.push(`${name}: 契约=${value} 桥接=${bridge.get(name)}`);
    }
    const extra: string[] = [];
    for (const name of bridge.keys()) {
      if (!source.has(name)) extra.push(name);
    }

    const problems = [
      missing.length ? `桥接缺失 ${missing.length} 项：${missing.join(", ")}` : "",
      drifted.length ? `值漂移：\n${drifted.join("\n")}` : "",
      extra.length ? `桥接多出 ${extra.length} 项（契约已删但投影残留）：${extra.join(", ")}` : "",
    ].filter(Boolean);

    expect(
      problems,
      `暗色桥接与契约脱钩。请改 theme.css 后重新生成桥接文件（复制暗色块，:root → html.dark）：\n${problems.join("\n")}`
    ).toEqual([]);
  });
});
