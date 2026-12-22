#!/usr/bin/env node
/**
 * 生成外仓插件 UI 的工具类安全清单（globals.css 的 @source inline 区块）。
 *
 * 为什么需要：宿主 Tailwind 的扫描面只有 base src + packages/ginkgo-components/src
 * （见 src/app/globals.css 的 @source）。dev-link 接入的外仓应用（ginkgo-apps）
 * 源码不在扫描面——其组件用到的工具类如果 base 里没有任何文件引用，就不会生成，
 * 页面上表现为 padding/尺寸类全部失效（2026-12-22 dev-link 实测：标题区/工作台
 * header 左右 padding 全丢）。
 *
 * 修复机制：把外仓 UI 用到的工具类写入 `src/app/plugin-safelist.txt`（一行一类），
 * globals.css 经 `@source "./plugin-safelist.txt"` 注册扫描——文本文件扫描是
 * Tailwind 核心机制，@tailwindcss/turbopack 与 CLI 一视同仁。
 * （注：`@source inline("...")` 在 @tailwindcss/turbopack 集成下会被静默忽略
 *   ——独立 CLI 探针可生成、宿主构建不生成，2026-12-22 实测，故不采用。）
 * 本脚本扫描外仓源码里的 className/cn() 字符串、抽取候选 token、幂等重写清单。
 *
 * 用法：pnpm gen:plugin-safelist
 *   - 外仓目录默认取 <repo>/../ginkgo-apps，可用 GINKGO_APPS_DIR 覆盖；
 *   - 外仓缺失时脚本原样保留现有区块并告警退出（base-only 机器不受影响）。
 *
 * 纪律：外仓新增/修改样式后需重跑本脚本并提交 globals.css 变更；
 *       生成区勿手改（重生成会覆盖）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAFELIST_TXT = path.join(REPO_ROOT, "src", "app", "plugin-safelist.txt");

const appsDir =
  process.env.GINKGO_APPS_DIR ?? path.join(REPO_ROOT, "..", "ginkgo-apps", "apps");

/** JS 关键字/明显非类名 token 拒绝清单 */
const NON_CLASS = new Set([
  "const", "let", "var", "return", "function", "if", "else", "for", "while",
  "import", "export", "from", "default", "class", "extends", "new", "typeof",
  "await", "async", "try", "catch", "throw", "switch", "case", "break",
  "continue", "of", "in", "this", "null", "undefined", "true", "false",
  "string", "number", "boolean", "void", "never", "unknown", "any", "as",
  "interface", "type", "enum", "implements", "public", "private", "protected",
  "readonly", "static", "declare", "namespace", "satisfies", "keyof", "infer",
  "is", "asserts", "abstract", "override",
]);

/** 候选 token 形态过滤：类名是 lower-kebab/变体/任意值 的受限字符集 */
function looksLikeClass(token) {
  if (token.length < 2 || token.length > 64) return false;
  if (NON_CLASS.has(token)) return false;
  if (token.includes("${") || token.includes("`")) return false;
  if (token.includes("=") || token.endsWith(":")) return false; // 表单残留
  if (/^(rgba|url)\(/.test(token)) return false;
  if (/^\d/.test(token)) return false; // 纯数值/数值开头（截断残片）
  if (/[,;]/.test(token)) return false; // 逗号/分号（多数为文案残片）
  // 类名不含空格已是前提；拒绝明显的 TS/路径形态
  if (/^[A-Z_]/.test(token)) return false;
  if (token.includes("/") && !token.includes("[") && !/\b(hover|focus|md|sm|lg|xl)\b/.test(token)) {
    // 含斜杠但既非任意值也非变体嵌套（如 import 路径）→ 排除
    if (!/^(hover|focus|active|disabled|group|peer|dark|sm|md|lg|xl|2xl|data|aria)[:.]/.test(token.split("/")[0])) return false;
  }
  return /^[a-z0-9][a-z0-9:\[\]\/\(\)%\.,#\-=_]*$/.test(token);
}

/** 从一行源码里抽取类 token（只看 className/cn 相关行，控制误报） */
function tokensFromLine(line) {
  if (!/className|clsx\(|\bcn\(/.test(line)) return [];
  const cleaned = line.replace(/\$\{[^}]*\}/g, " "); // 模板表达式 → 空格
  const parts = cleaned.split(/["'`\s]+/).filter(Boolean);
  return parts.filter(looksLikeClass);
}

function walk(dir, exts, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "__tests__") continue;
      walk(full, exts, out);
    } else if (exts.some((e) => entry.name.endsWith(e)) && !entry.name.includes(".test.")) {
      out.push(full);
    }
  }
}

function collectClasses() {
  const set = new Set();
  const files = [];
  for (const app of fs.existsSync(appsDir) ? fs.readdirSync(appsDir) : []) {
    const src = path.join(appsDir, app, "src");
    if (fs.existsSync(src)) walk(src, [".ts", ".tsx"], files);
  }
  if (files.length === 0) {
    console.warn(`[gen-plugin-safelist] 外仓源码缺失（${appsDir}）——保留现有安全清单不变`);
    return null;
  }
  for (const file of files) {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      for (const token of tokensFromLine(line)) set.add(token);
    }
  }
  return [...set].sort();
}

const classes = collectClasses();
if (classes === null) process.exit(0);

fs.writeFileSync(SAFELIST_TXT, classes.join("\n") + "\n");
console.log(
  `[gen-plugin-safelist] ${classes.length} 个工具类 → src/app/plugin-safelist.txt（来源: ${appsDir}）`
);
