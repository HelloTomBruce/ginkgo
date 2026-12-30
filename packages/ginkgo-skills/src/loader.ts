/**
 * @ginkgolab/skills · 加载器
 * 从技能目录（约定 ~/.agents/skills/<id>/SKILL.md，与 DSH/Claude agent 技能库
 * 同源同格式）加载技能包。护栏（docs/skills-mechanism-plan.md §2/§5）：
 * - 目录不存在 → 空表零开销（机制整体隐身，回归安全）；
 * - 坏技能（缺 SKILL.md/frontmatter 解析失败）→ 跳过 + warning，不阻塞全量；
 * - skill id 强制标识符规则（路径安全：id 直接用于路径拼接，拒绝目录穿越）；
 * - description 截断 ≤200（目录段是模型必读面，防夹带指令膨胀）；正文 >64KB 截断。
 */
import fs from "node:fs";
import path from "node:path";
import type { LoadSkillsResult, SkillPack } from "./types";

export const SKILL_BODY_MAX = 64 * 1024;
export const SKILL_DESCRIPTION_MAX = 200;
/** skill id 标识符规则：字母/数字开头，字母数字下划线中划线（≤64）——路径拼接安全 */
export const SKILL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const SKILL_FILE = "SKILL.md";

export interface LoadSkillsOptions {
  /** 逐条 warning 回调（调用方接遥测；缺省忽略） */
  onWarning?: (message: string) => void;
}

export function loadSkillsFromDir(dir: string, opts: LoadSkillsOptions = {}): LoadSkillsResult {
  const warnings: string[] = [];
  const warn = (m: string) => {
    warnings.push(m);
    opts.onWarning?.(m);
  };

  // 目录不存在/不是目录 → 空表（不是错误：新机器/未安装技能库 = 机制隐身）
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return { skills: [], warnings };
  }

  const skills: SkillPack[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    warn(`skills dir unreadable: ${err instanceof Error ? err.message : String(err)}`);
    return { skills: [], warnings };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    // id 标识符规则：不合法直接跳过（id 会用于路径拼接与工具参数，必须路径安全）
    if (!SKILL_ID_RE.test(id)) {
      warn(`skill "${id}": 目录名不符合标识符规则，跳过`);
      continue;
    }
    const skillFile = path.join(dir, id, SKILL_FILE);
    if (!fs.existsSync(skillFile)) {
      warn(`skill "${id}": 缺少 ${SKILL_FILE}，跳过`);
      continue;
    }

    let raw: string;
    try {
      raw = fs.readFileSync(skillFile, "utf-8");
    } catch (err) {
      warn(`skill "${id}": 读取失败（${err instanceof Error ? err.message : String(err)}），跳过`);
      continue;
    }

    const parsed = parseFrontmatter(raw);
    if (!parsed.ok) {
      warn(`skill "${id}": frontmatter 解析失败（${parsed.reason}），跳过`);
      continue;
    }

    let body = parsed.body;
    if (body.length > SKILL_BODY_MAX) {
      body = body.slice(0, SKILL_BODY_MAX);
      warn(`skill "${id}": 正文超 ${SKILL_BODY_MAX} 字节，已截断`);
    }

    skills.push({
      id,
      name: parsed.name || id,
      description: parsed.description.slice(0, SKILL_DESCRIPTION_MAX),
      body,
    });
  }

  return { skills, warnings };
}

/** frontmatter 轻量解析：`---` 围栏内按行解析 `key: value`（够用即可，不做完整 YAML） */
function parseFrontmatter(raw: string):
  | { ok: true; name: string; description: string; body: string }
  | { ok: false; reason: string } {
  const normalized = raw.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) {
    return { ok: false, reason: "缺少 frontmatter 围栏" };
  }
  const lines = normalized.split("\n");
  const closeIdx = lines.slice(1).indexOf("---");
  if (closeIdx === -1) {
    return { ok: false, reason: "frontmatter 未闭合" };
  }

  const meta: Record<string, string> = {};
  for (const line of lines.slice(1, closeIdx + 1)) {
    const m = /^([a-zA-Z_-]+)\s*:\s*(.*)$/.exec(line);
    if (m) meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  // description 是目录段文案（模型选型的唯一依据），必须非空
  const description = (meta["description"] ?? "").trim();
  if (!description) {
    return { ok: false, reason: "description 缺失或为空" };
  }

  const body = lines.slice(closeIdx + 2).join("\n").trim();
  return { ok: true, name: (meta["name"] ?? "").trim(), description, body };
}
