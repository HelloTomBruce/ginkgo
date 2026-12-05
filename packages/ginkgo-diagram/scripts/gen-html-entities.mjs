#!/usr/bin/env node
/**
 * 生成 `src/exporter/htmlEntities.ts`。
 *
 * 数据来源是 Python 标准库的 `html.entities.html5`（2231 条，含 106 个可省略分号的
 * legacy 名）——上游 `export_svg.py` 依赖它把 HTML 引用规范化为 XML 安全文本。
 * 这里把它导出成 TS 常量，运行时零依赖、无需 Python。
 *
 * 用法：node scripts/gen-html-entities.mjs [--check]
 *   --check  只校验现有文件是否与数据源一致（CI 用），不一致退出码 1。
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, "..", "src", "exporter", "htmlEntities.ts");
const check = process.argv.includes("--check");

const PYTHON_DUMP = `
import json, html.entities as he
print(json.dumps(he.html5, ensure_ascii=True, separators=(",", ":")))
`;

let raw;
try {
  raw = execFileSync("python3", ["-c", PYTHON_DUMP], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
} catch (error) {
  console.error("需要 python3 才能生成实体表（仅生成期依赖，运行期不需要）");
  throw error;
}

const entities = JSON.parse(raw);
const entries = Object.entries(entities);
const lines = entries.map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)},`);
const legacy = entries.filter(([name]) => !name.endsWith(";")).length;

const content = `/**
 * @ginkgolab/diagram - HTML5 命名实体表（生成文件，请勿手改）
 *
 * 由 Python 标准库 \`html.entities.html5\` 导出，共 ${entries.length} 条（含 ${legacy} 个可省略分号的 legacy 名）。
 * 上游 \`export_svg.py\` 依赖它把 HTML 实体规范化为 XML 安全的 5 个实体 + 数字引用。
 *
 * 重新生成：\`node scripts/gen-html-entities.mjs\`
 */

export const HTML5_ENTITIES: Record<string, string> = {
${lines.join("\n")}
};

/** 可省略分号的 legacy 名（按长度降序，供正则交替使用，避免 \`&notin\` 被读成 \`&not\`） */
export const LEGACY_ENTITY_NAMES: readonly string[] = Object.keys(HTML5_ENTITIES)
  .filter((name) => !name.endsWith(";"))
  .sort((a, b) => b.length - a.length);
`;

if (check) {
  const current = readFileSync(target, "utf8");
  if (current !== content) {
    console.error("htmlEntities.ts 与 Python 数据源不一致，请重新运行 node scripts/gen-html-entities.mjs");
    process.exit(1);
  }
  console.log(`htmlEntities.ts 与数据源一致（${entries.length} 条）`);
} else {
  writeFileSync(target, content, "utf8");
  console.log(`已写入 ${target}（${entries.length} 条，其中 legacy ${legacy} 条）`);
}
