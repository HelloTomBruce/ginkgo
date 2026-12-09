import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runHyperframes } from "../cliBridge";

/**
 * 工程变量（data-composition-variables）读取/校验/写回——纯函数集合。
 *
 * 变量是 HyperFrames 工程自声明的可调参数（index.html 根合成或场景文件的
 * `<html>`/根元素属性）：`data-composition-variables='[{id,type,label,default}]'`，
 * 场景内经 data-var-text / var(--id) / getVariables() 消费。工作台「变量」Tab
 * 据此生成表单，用户改值后**确定性写回 default 字段**（零 LLM 往返）。
 *
 * 安全边界（G2b 承诺「写回限变量值，不碰工程结构」）：
 * - 文件路径必须收敛在工程目录内的 .html（resolveSafeProjectFile 防穿越）；
 * - 写回只替换目标变量的 default 字段，其余字节（结构/样式/绑定）一律不动；
 * - 值按声明类型校验（number 范围 / color hex / boolean / enum 选项 / maxLength），
 *   非法值拒绝落盘。
 */

export type CompositionVariableType = "string" | "number" | "color" | "boolean" | "enum";

export interface CompositionVariable {
  id: string;
  type?: CompositionVariableType;
  label?: string;
  default?: unknown;
  /** string 面约束 */
  placeholder?: string;
  maxLength?: number;
  /** number 面约束 */
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** enum 面约束 */
  options?: { value: string; label?: string }[];
}

/** 一组变量声明：工程内某文件的一处 data-composition-variables 属性 */
export interface VariableGroup {
  /** 工程内相对路径（正斜杠） */
  file: string;
  /** 所属合成 id（属性所在元素向上就近推导；缺省回落文件内第一个） */
  compositionId?: string;
  vars: CompositionVariable[];
}

/** 属性正则：单引号或双引号包裹的 JSON 数组（HTML 属性不跨行断言，宽进） */
const ATTR_RE = /data-composition-variables\s*=\s*(["'])((?:(?!\1)[\s\S])*)\1/g;
/** 合成 id（同元素或祖先声明；取属性出现位置之前最近的） */
const CID_RE = /data-composition-id\s*=\s*(["'])([^"']+)\1/g;
/** 写回大小护栏：单文件 HTML 上限（防巨型文件误处理） */
export const MAX_HTML_BYTES = 2 * 1024 * 1024;
/** 单文件变量声明处上限 */
export const MAX_ATTR_OCCURRENCES = 16;
/** 单处变量数上限 */
export const MAX_VARS_PER_ATTR = 64;

/** 归一化类型：未知/缺省 type 按 string 宽进 */
function normalizeType(raw: unknown): CompositionVariableType {
  return raw === "number" || raw === "color" || raw === "boolean" || raw === "enum"
    ? raw
    : "string";
}

/** 宽进严出归一一条变量声明：id 非字符串的条目丢弃 */
function normalizeVariable(raw: unknown): CompositionVariable | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  const v: CompositionVariable = { id: obj.id.trim(), type: normalizeType(obj.type) };
  if (typeof obj.label === "string") v.label = obj.label;
  if (obj.default !== undefined) v.default = obj.default;
  if (typeof obj.placeholder === "string") v.placeholder = obj.placeholder;
  if (typeof obj.maxLength === "number" && obj.maxLength > 0) v.maxLength = obj.maxLength;
  if (typeof obj.min === "number") v.min = obj.min;
  if (typeof obj.max === "number") v.max = obj.max;
  if (typeof obj.step === "number") v.step = obj.step;
  if (typeof obj.unit === "string") v.unit = obj.unit;
  if (Array.isArray(obj.options)) {
    const opts = obj.options
      .map((o) =>
        o && typeof o === "object" && typeof (o as Record<string, unknown>).value === "string"
          ? {
              value: (o as Record<string, unknown>).value as string,
              ...(typeof (o as Record<string, unknown>).label === "string"
                ? { label: (o as Record<string, unknown>).label as string }
                : {}),
            }
          : null
      )
      .filter((o): o is { value: string; label?: string } => o !== null);
    if (opts.length > 0) v.options = opts;
  }
  return v;
}

/** 解析一处属性 JSON（容错：损坏 JSON 返回 null，不阻断其他属性） */
function parseAttrJson(jsonText: string): CompositionVariable[] | null {
  try {
    const arr: unknown = JSON.parse(jsonText);
    if (!Array.isArray(arr)) return null;
    const vars = arr
      .slice(0, MAX_VARS_PER_ATTR)
      .map(normalizeVariable)
      .filter((v): v is CompositionVariable => v !== null);
    return vars;
  } catch {
    return null;
  }
}

/** 属性出现位置之前最近的合成 id（同元素/祖先优先；无则回落文件内第一个） */
function resolveCompositionId(html: string, attrIndex: number): string | undefined {
  CID_RE.lastIndex = 0;
  let first: string | undefined;
  let before: string | undefined;
  let m: RegExpExecArray | null;
  while ((m = CID_RE.exec(html)) !== null) {
    if (first === undefined) first = m[2];
    if (m.index < attrIndex) before = m[2];
    else break;
  }
  return before ?? first;
}

/**
 * 解析一份 HTML 内的全部变量声明（含属性原文位置——写回时按此精确定位替换）。
 * 导出供写回模块复用（同一解析器，读/写不漂移）。
 */
export interface ParsedAttr {
  /** 属性原文（含 data-composition-variables= 引号包裹整体） */
  attrFull: string;
  /** 包裹引号字符 */
  quote: string;
  /** 引号内 JSON 原文 */
  jsonText: string;
  /** 属性原文在文件中的起点 */
  start: number;
  vars: CompositionVariable[];
  compositionId?: string;
}

export function parseVariableAttrs(html: string): ParsedAttr[] {
  const attrs: ParsedAttr[] = [];
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(html)) !== null && attrs.length < MAX_ATTR_OCCURRENCES) {
    const vars = parseAttrJson(m[2]);
    if (!vars) continue; // 损坏 JSON：跳过该处（调用方可见 warnings 由 list 层汇总）
    attrs.push({
      attrFull: m[0],
      quote: m[1],
      jsonText: m[2],
      start: m.index,
      vars,
      compositionId: resolveCompositionId(html, m.index),
    });
  }
  return attrs;
}

/** 递归收集工程内候选 .html（排除 .hyperframes 缓存与产物目录） */
function collectHtmlFiles(projectDir: string, base = "", depth = 0): string[] {
  if (depth > 4) return [];
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(base ? path.join(projectDir, base) : projectDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out.push(...collectHtmlFiles(projectDir, rel, depth + 1));
    } else if (e.isFile() && e.name.endsWith(".html")) {
      out.push(rel);
    }
  }
  return out;
}

export interface VariableListResult {
  groups: VariableGroup[];
  /** 解析失败的文件/属性提示（不阻断清单） */
  warnings: string[];
}

/** 扫描工程：读所有 .html 的变量声明，按文件分组产出 */
export function listProjectVariables(projectDir: string): VariableListResult {
  const groups: VariableGroup[] = [];
  const warnings: string[] = [];
  for (const file of collectHtmlFiles(projectDir)) {
    const full = path.join(projectDir, file);
    let html: string;
    try {
      if (statSync(full).size > MAX_HTML_BYTES) {
        warnings.push(`${file}: 文件超过 ${MAX_HTML_BYTES} 字节，跳过`);
        continue;
      }
      html = readFileSync(full, "utf8");
    } catch (err) {
      warnings.push(`${file}: 读取失败（${err instanceof Error ? err.message : String(err)}）`);
      continue;
    }
    const attrs = parseVariableAttrs(html);
    if (attrs.length === 0) continue;
    for (const a of attrs) {
      if (a.vars.length === 0) continue;
      groups.push({
        file,
        ...(a.compositionId ? { compositionId: a.compositionId } : {}),
        vars: a.vars,
      });
    }
  }
  return { groups, warnings };
}

// ---------- 值校验（非法值拒绝落盘） ----------

const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

export function validateVariableValue(
  v: CompositionVariable,
  value: unknown
): { ok: true } | { ok: false; reason: string } {
  switch (v.type) {
    case "number": {
      const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) {
        return { ok: false, reason: `${v.id}: 需要数字，收到 ${JSON.stringify(value)}` };
      }
      if (v.min != null && n < v.min) return { ok: false, reason: `${v.id}: 不能小于 ${v.min}` };
      if (v.max != null && n > v.max) return { ok: false, reason: `${v.id}: 不能大于 ${v.max}` };
      return { ok: true };
    }
    case "color": {
      if (typeof value !== "string" || !HEX_RE.test(value)) {
        return { ok: false, reason: `${v.id}: 需要十六进制颜色（如 #1A1A18），收到 ${JSON.stringify(value)}` };
      }
      return { ok: true };
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        return { ok: false, reason: `${v.id}: 需要 boolean，收到 ${JSON.stringify(value)}` };
      }
      return { ok: true };
    }
    case "enum": {
      const options = v.options ?? [];
      if (options.length === 0) {
        return { ok: false, reason: `${v.id}: enum 声明缺少 options，无法校验` };
      }
      if (typeof value !== "string" || !options.some((o) => o.value === value)) {
        return {
          ok: false,
          reason: `${v.id}: 需要选项之一（${options.map((o) => o.value).join(" / ")}），收到 ${JSON.stringify(value)}`,
        };
      }
      return { ok: true };
    }
    default: {
      if (typeof value !== "string") {
        return { ok: false, reason: `${v.id}: 需要字符串，收到 ${typeof value}` };
      }
      if (v.maxLength != null && value.length > v.maxLength) {
        return { ok: false, reason: `${v.id}: 超过 maxLength ${v.maxLength}` };
      }
      return { ok: true };
    }
  }
}

// ---------- 写回（只替换目标变量的 default 字段） ----------

export interface VariableUpdate {
  /** 工程内相对路径 */
  file: string;
  /** 变量 id（同一属性内唯一；多处声明时逐处独立匹配） */
  id: string;
  value: unknown;
}

export interface ApplyResult {
  html: string;
  /** 实际写回的 id（file 内聚合） */
  updatedIds: string[];
  /** 未命中的更新（id 不存在/值校验失败一起报） */
  errors: string[];
}

/**
 * 把一批更新应用到单份 HTML：逐处属性解析 → id 匹配 → 值校验 → 改 default →
 * 序列化替换属性值。非目标字节零改动；引号包裹沿用原字符，JSON 与包裹引号
 * 冲突时换用另一种引号（HTML 两性格式均合法）。
 */
export function applyVariableUpdates(html: string, updates: VariableUpdate[]): ApplyResult {
  const errors: string[] = [];
  const updatedIds: string[] = [];
  const byId = new Map(updates.map((u) => [u.id, u]));

  const attrs = parseVariableAttrs(html);
  // 反向替换：位置替换不漂移
  const replacements: { start: number; attrFull: string; next: string }[] = [];
  const claimed = new Set<string>(); // 已被某处消费的 update（同 id 多处声明各写各处）

  for (const attr of attrs) {
    const hit = attr.vars.filter((v) => byId.has(v.id) && !claimed.has(v.id));
    if (hit.length === 0) continue;
    let jsonChanged = false;
    const nextVars: CompositionVariable[] = attr.vars.map((v) => {
      const u = byId.get(v.id);
      if (!u || claimed.has(v.id)) return v;
      const verdict = validateVariableValue(v, u.value);
      if (!verdict.ok) {
        errors.push(verdict.reason);
        return v;
      }
      claimed.add(v.id);
      updatedIds.push(v.id);
      jsonChanged = true;
      return { ...v, default: u.value };
    });
    if (!jsonChanged) continue;
    // 包裹策略：恒用单引号（JSON 语法必含 "，双引号包裹必然冲突）；
    // JSON 值内出现单引号时转义为 &#39;（HTML 合法，浏览器实体解码后 JSON.parse
    // 等价）。无单引号的常态零转义——写回产物可被本模块原样回读（往返一致）。
    let jsonText = JSON.stringify(nextVars);
    if (jsonText.includes("'")) jsonText = jsonText.replace(/'/g, "&#39;");
    const next = `data-composition-variables='${jsonText}'`;
    replacements.push({ start: attr.start, attrFull: attr.attrFull, next });
  }

  for (const u of updates) {
    if (!claimed.has(u.id) && !errors.some((e) => e.startsWith(`${u.id}:`))) {
      errors.push(`${u.id}: 工程内未声明该变量，拒绝写回`);
    }
  }

  let out = html;
  for (const r of replacements.reverse()) {
    out = out.slice(0, r.start) + r.next + out.slice(r.start + r.attrFull.length);
  }
  return { html: out, updatedIds, errors };
}

// ---------- 保存编排：写回 + 受影响合成自动 re-snapshot ----------

/** 受影响合成 re-snapshot 数上限（变量表单一次保存的合成面护栏） */
export const MAX_RESNAPSHOTS = 4;

export interface SaveVariablesResult {
  project: string;
  /** 实际写回的文件与变量 id */
  updated: { file: string; ids: string[] }[];
  /** 写回后自动重拍的快照（新产 PNG 相对沙箱路径，已拷入 storyboard/） */
  resnapshots: { composition: string; files: string[] }[];
  /** 非阻断提示（快照失败等）；errors 类拒绝已抛出 */
  warnings: string[];
}

export class VariableSaveError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/** 安全解析工程内文件：必须落在工程目录内的 .html（防路径穿越） */
export function resolveSafeProjectFile(projectDir: string, file: string): string {
  const resolved = path.resolve(projectDir, file);
  const root = path.resolve(projectDir) + path.sep;
  if (!resolved.startsWith(root) || !resolved.endsWith(".html")) {
    throw new VariableSaveError(`文件越出工程目录或非 .html：${file}`, 400);
  }
  return resolved;
}

/**
 * 变量写回编排（G2b 确定性编辑主入口）：
 * 1. 逐文件读 → applyVariableUpdates（值校验失败/未声明 id 直接 400）→ 写回；
 * 2. 收集受影响合成（去重，封顶 MAX_RESNAPSHOTS）逐个 `snapshot --at 0`，
 *    新产 PNG 从 .hyperframes 缓存拷入 storyboard/（故事板 Tab 自动同步）；
 * 3. 快照失败只降级为 warning，不阻断写回结果。
 */
export async function saveProjectVariables(opts: {
  projectDir: string;
  project: string;
  updates: VariableUpdate[];
}): Promise<SaveVariablesResult> {
  const { projectDir, project, updates } = opts;
  if (!Array.isArray(updates) || updates.length === 0 || updates.length > 64) {
    throw new VariableSaveError("updates 为空或超过 64 条上限", 400);
  }
  // 按文件聚合（同文件多变量一次读写）
  const byFile = new Map<string, VariableUpdate[]>();
  for (const u of updates) {
    if (typeof u?.file !== "string" || typeof u?.id !== "string") {
      throw new VariableSaveError("update 缺少 file/id", 400);
    }
    const list = byFile.get(u.file) ?? [];
    list.push(u);
    byFile.set(u.file, list);
  }

  const updated: { file: string; ids: string[] }[] = [];
  const updatedFiles = new Set<string>();
  for (const [file, fileUpdates] of byFile) {
    const full = resolveSafeProjectFile(projectDir, file);
    let html: string;
    try {
      if (statSync(full).size > MAX_HTML_BYTES) {
        throw new VariableSaveError(`${file}: 文件超过 ${MAX_HTML_BYTES} 字节，拒绝写回`, 400);
      }
      html = readFileSync(full, "utf8");
    } catch (err) {
      if (err instanceof VariableSaveError) throw err;
      throw new VariableSaveError(`${file}: 读取失败（${err instanceof Error ? err.message : String(err)}）`, 400);
    }
    const r = applyVariableUpdates(html, fileUpdates);
    if (r.errors.length > 0) {
      throw new VariableSaveError(r.errors.join("；"), 400);
    }
    if (r.updatedIds.length === 0) {
      throw new VariableSaveError(`${file}: 没有任何变量被更新`, 400);
    }
    writeFileSync(full, r.html, "utf8");
    updated.push({ file, ids: r.updatedIds });
    updatedFiles.add(file);
  }

  // 受影响合成：重读工程清单，取被更新文件对应组的 compositionId（去重封顶）
  const { groups } = listProjectVariables(projectDir);
  const compositions = [
    ...new Set(
      groups
        .filter((g) => updatedFiles.has(g.file))
        .map((g) => g.compositionId)
        .filter((c): c is string => typeof c === "string" && c.length > 0)
    ),
  ].slice(0, MAX_RESNAPSHOTS);

  const warnings: string[] = [];
  const resnapshots: { composition: string; files: string[] }[] = [];
  const startedAt = Date.now();
  const storyboard = path.join(projectDir, "storyboard");
  const cacheDir = path.join(projectDir, ".hyperframes", "artifacts", "snapshots");
  // 重拍语义 = 刷新【已有】故事板帧；工程尚无 storyboard/ 帧时不 spawn CLI
  // （初始关键帧由 video_snapshot 用户动作产出，变量保存不凭空造首帧）——
  // 也让无快照面工程的保存路径零 spawn（CI 慢冷启动不再撞 5s 测试超时）
  const hasStoryboardFrames = (() => {
    try {
      return readdirSync(storyboard).some((f) => f.endsWith(".png"));
    } catch {
      return false;
    }
  })();
  const resnapCompositions = hasStoryboardFrames ? compositions : [];
  if (compositions.length > 0 && !hasStoryboardFrames) {
    warnings.push("工程尚无故事板帧，跳过自动重拍（关键帧可经 video_snapshot 生成）");
  }
  for (const composition of resnapCompositions) {
    try {
      // CLI 契约：--composition 与 --at/--range 互斥（在其区间内均匀采 --frames 帧）；
      // 单帧 --no-end = 不附加可读末帧，改动影响的合成出一个即时帧进故事板
      await runHyperframes(
        ["snapshot", "--composition", composition, "--frames", "1", "--no-end"],
        {
          cwd: projectDir,
          timeoutMs: 120_000,
        }
      );
      const files: string[] = [];
      try {
        mkdirSync(storyboard, { recursive: true });
        for (const f of readdirSync(cacheDir, { withFileTypes: true })) {
          if (!f.isFile() || !f.name.endsWith(".png")) continue;
          const src = path.join(cacheDir, f.name);
          if (statSync(src).mtimeMs < startedAt) continue; // 只拷本次新产出
          cpSync(src, path.join(storyboard, f.name));
          files.push(`storyboard/${f.name}`);
        }
      } catch {
        // 缓存目录缺失时跳过拷贝（CLI 行为演进容错，写回本体不受影响）
      }
      resnapshots.push({ composition, files });
    } catch (err) {
      // CLI 失败时 message 可能携带整段 USAGE 帮助文本——只留首行原因，避免
      // 警告噪声淹没有效信息（写回本体已成功，不阻断）
      const raw = err instanceof Error ? err.message : String(err);
      const reason = raw.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? raw;
      warnings.push(`合成 ${composition} 重拍失败（不影响变量已保存）：${reason}`);
    }
  }

  return { project, updated, resnapshots, warnings };
}
