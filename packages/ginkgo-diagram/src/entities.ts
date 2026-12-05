/**
 * @ginkgolab/diagram - HTML/数字实体解码（`html.unescape` 语义，单一事实来源）
 *
 * 之前 `C1_REMAP` 与数字引用解码逻辑在 exporter/{xml,css,svg}.ts 各有一份近似
 * 拷贝，checks/htmlParser 还反向依赖 exporter/svg 的 `htmlUnescape`——本模块
 * 把它们收敛为顶层共享出口（零 Node 依赖，checks 与 exporter 均可安全 import）。
 *
 * 实体名数据来自生成文件 `./exporter/htmlEntities`（Python html.entities.html5
 * 导出，2231 条，禁止手改）；本文件只放手写的解码语义。
 */

import { HTML5_ENTITIES, LEGACY_ENTITY_NAMES } from "./exporter/htmlEntities";

/** Python `html.unescape` 对 C1 控制区（0x80–0x9F）的 windows-1252 重映射 */
const C1_REMAP: Record<number, string> = {
  0x80: "\u20ac",
  0x82: "\u201a",
  0x83: "\u0192",
  0x84: "\u201e",
  0x85: "\u2026",
  0x86: "\u2020",
  0x87: "\u2021",
  0x88: "\u02c6",
  0x89: "\u2030",
  0x8a: "\u0160",
  0x8b: "\u2039",
  0x8c: "\u0152",
  0x8e: "\u017d",
  0x91: "\u2018",
  0x92: "\u2019",
  0x93: "\u201c",
  0x94: "\u201d",
  0x95: "\u2022",
  0x96: "\u2013",
  0x97: "\u2014",
  0x98: "\u02dc",
  0x99: "\u2122",
  0x9a: "\u0161",
  0x9b: "\u203a",
  0x9c: "\u0153",
  0x9e: "\u017e",
  0x9f: "\u0178",
};

const BARE_LEGACY = new Set(LEGACY_ENTITY_NAMES.map((name) => name.replace(/;$/, "")));

/** 数字引用体解码：`#128` / `#x41` / `#128;`（前导 `#` 与尾分号均可省） */
export function decodeNumericHtmlBody(body: string): string {
  const stripped = body.startsWith("#") ? body.slice(1) : body;
  const hex = stripped.startsWith("x") || stripped.startsWith("X");
  const digits = (hex ? stripped.slice(1) : stripped).replace(/;$/, "").replace(/^0+/, "") || "0";
  if (digits.length > 8) return "\ufffd";
  const code = Number.parseInt(digits, hex ? 16 : 10);
  if (!Number.isFinite(code)) return "\ufffd";
  if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return "\ufffd";
  if (code >= 0x80 && code <= 0x9f) return C1_REMAP[code] ?? String.fromCodePoint(code);
  return String.fromCodePoint(code);
}

/** Python `html.unescape`：数字引用（分号可省）、完整 HTML5 名（分号可省，仅限 legacy 集） */
export function htmlUnescape(text: string): string {
  return text.replace(
    /&(#[xX][0-9A-Fa-f]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/g,
    (whole: string, body: string) => {
      if (body[0] === "#") return decodeNumericHtmlBody(body.replace(/;$/, ""));
      if (body.endsWith(";")) {
        const decoded = HTML5_ENTITIES[body];
        return decoded !== undefined ? decoded : whole;
      }
      // 无分号：只在 legacy 集合里做最长前缀匹配，剩余字符原样保留
      let name = body;
      while (name.length > 0) {
        if (BARE_LEGACY.has(name)) {
          return `${HTML5_ENTITIES[`${name};`]}${body.slice(name.length)}`;
        }
        name = name.slice(0, -1);
      }
      return whole;
    },
  );
}
