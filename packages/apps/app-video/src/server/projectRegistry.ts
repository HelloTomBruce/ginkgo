import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { listProjectDirs } from "./artifacts";
import { resolveGsapAsset } from "../cliBridge";
import { parseVariableAttrs } from "./compositionVars";

/**
 * 工程登记清单（沙箱根 projects.json）——工程目录识别的单一事实来源。
 *
 * 此前工程靠「目录含 index.html + mtime 排序」扫描推断：判据单一、排序隐式
 * 不可预测、LLM 与工作台没有共同事实源。升级为 **LLM 语义化登记**：工程
 * index.html 落盘后经 video_register_project 登记（dir/标题/备注），工作台
 * 选择器与清单以登记为准；扫描降级为 seed（旧会话无登记文件时一次性播种）。
 *
 * 一致性约定：
 * - 读零写副作用原则的例外是 seed（文件缺失时一次性落盘，属迁移写）；
 * - 失效条目（dir 无 index.html / 越出沙箱）读时不进清单、单独回传 missing；
 *   文件本体只在 registerProject 写动作时清理（读动作不删用户数据）；
 * - 登记文件是派生事实：损坏（坏 JSON）即按缺失重新播种，不视为致命。
 */

export const REGISTRY_FILE = "projects.json";
export const REGISTRY_VERSION = 1;
/** 登记条目上限（防御失控写入） */
export const MAX_REGISTRY_ENTRIES = 32;

export interface ProjectEntry {
  /** 沙箱相对路径（正斜杠；必须是含 index.html 的工程子目录，根不可登记） */
  dir: string;
  /** 语义标题（工作台选择器显示；缺省目录名） */
  title?: string;
  note?: string;
  /** 首次登记时间（ms）；幂等重登记保留首值 */
  registeredAt: number;
}

export interface RegistryReadResult {
  projects: ProjectEntry[];
  /** 登记了但目录已失效的条目（原样回传供提示；文件本体不动） */
  missing: string[];
  /** 本次是否触发了 seed（文件缺失/损坏 → 扫描播种并落盘） */
  seeded: boolean;
}

/** 相对路径规范化（正斜杠、去 ./ 前缀与尾斜杠）；越界/根/无效返回 null */
function normalizeDir(sandboxDir: string, raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const rel = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
  if (!rel || rel === "." || rel.startsWith("/")) return null; // 根不可登记；绝对路径拒绝
  const resolved = path.resolve(sandboxDir, rel);
  const root = path.resolve(sandboxDir) + path.sep;
  if (!resolved.startsWith(root)) return null;
  return rel;
}

/** 工程判据（与扫描同一判定）：目录含 index.html 文件 */
function isProjectDir(sandboxDir: string, rel: string): boolean {
  try {
    return statSync(path.join(sandboxDir, rel, "index.html")).isFile();
  } catch {
    return false;
  }
}

/** 原子写（临时文件 + rename，崩溃不留半截 JSON） */
function writeRegistry(sandboxDir: string, registry: { version: number; projects: ProjectEntry[] }): void {
  mkdirSync(sandboxDir, { recursive: true });
  const tmp = path.join(sandboxDir, `.${REGISTRY_FILE}.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, JSON.stringify(registry, null, 2), "utf-8");
  renameSync(tmp, path.join(sandboxDir, REGISTRY_FILE));
}

/** 扫描播种：目录名作 title（旧会话无登记文件的一次性迁移） */
function seedFromScan(sandboxDir: string): ProjectEntry[] {
  const now = Date.now();
  return listProjectDirs(sandboxDir).map((full) => ({
    dir: path.relative(sandboxDir, full).replace(/\\/g, "/"),
    title: path.basename(full),
    registeredAt: now,
  }));
}

/**
 * 读登记清单：文件缺失/损坏 → 扫描播种并落盘（迁移写）；
 * 失效条目不进清单、回传 missing；清单按登记顺序（registeredAt 升序）稳定排列。
 */
export function readProjectRegistry(sandboxDir: string): RegistryReadResult {
  const file = path.join(sandboxDir, REGISTRY_FILE);
  let seeded = false;
  let raw: ProjectEntry[] | null = null;
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as {
        version?: number;
        projects?: unknown;
      };
      if (Array.isArray(parsed.projects)) {
        raw = parsed.projects
          .filter((p): p is ProjectEntry => {
            if (!p || typeof p !== "object") return false;
            const e = p as Record<string, unknown>;
            return typeof e.dir === "string" && typeof e.registeredAt === "number";
          })
          .slice(0, MAX_REGISTRY_ENTRIES);
        // 规范化 dir 形态（正斜杠等）；规范化失败的条目视为失效
        raw = raw
          .map((e) => {
            const dir = normalizeDir(sandboxDir, e.dir);
            return dir ? { ...e, dir } : null;
          })
          .filter((e): e is ProjectEntry => e !== null);
      }
    } catch {
      raw = null; // 坏 JSON：按缺失重新播种
    }
  }
  if (raw === null) {
    raw = seedFromScan(sandboxDir);
    seeded = true;
    writeRegistry(sandboxDir, { version: REGISTRY_VERSION, projects: raw });
  }
  const missing: string[] = [];
  const projects = raw.filter((e) => {
    if (isProjectDir(sandboxDir, e.dir)) return true;
    missing.push(e.dir);
    return false;
  });
  projects.sort((a, b) => a.registeredAt - b.registeredAt);
  return { projects, missing, seeded };
}

export class RegistryError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/**
 * 工程运行时资产供给（确定性）：把 hyperframes 依赖树自带的 vendor GSAP 拷入
 * `<工程>/assets/gsap.min.js`（已存在则不覆盖——版本以工程内文件为准）。
 * 渲染契约禁止网络请求（CDN 不可用），动画必须本地引用 GSAP；供给收敛在此
 * 一处，杜绝模型在文件系统里搜罗来路不明的 gsap 文件（实测发生过失效占位
 * 文件被塞进工程）。找不到供给源时静默跳过（prompt 契约仍要求本地引用）。
 */
function provisionRuntimeAssets(sandboxDir: string, rel: string): boolean {
  const gsap = resolveGsapAsset();
  if (!gsap) return false;
  const assetsDir = path.join(sandboxDir, rel, "assets");
  const target = path.join(assetsDir, "gsap.min.js");
  if (existsSync(target)) return false; // 已存在不覆盖
  mkdirSync(assetsDir, { recursive: true });
  copyFileSync(gsap, target);
  return true;
}

/**
 * 登记工程（幂等 upsert）：dir 匹配则更新 title/note（registeredAt 保留首值），
 * 新条目追加；顺带清理失效条目（目录已删的登记不堆积）。写入原子。
 * 副作用：为工程供给 assets/gsap.min.js（确定性运行时资产，见上方函数）。
 */
export function registerProject(
  sandboxDir: string,
  input: { project: string; title?: string; note?: string }
): { projects: ProjectEntry[]; provisioned?: string[]; hint?: string } {
  const dir = normalizeDir(sandboxDir, input.project);
  if (!dir || !isProjectDir(sandboxDir, dir)) {
    throw new RegistryError(
      `工程无效：${input.project}（必须是沙箱内含 index.html 的子目录）`,
      400
    );
  }
  // 以现有文件为底（不走 seed 落盘路径——登记动作不触发迁移写）
  let existing: ProjectEntry[] = [];
  const file = path.join(sandboxDir, REGISTRY_FILE);
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as {
        projects?: ProjectEntry[];
      };
      if (Array.isArray(parsed.projects)) existing = parsed.projects;
    } catch {
      existing = []; // 坏文件：登记动作重建
    }
  }
  const kept = existing
    .filter((e) => typeof e?.dir === "string")
    .filter((e) => isProjectDir(sandboxDir, normalizeDir(sandboxDir, e.dir) ?? ""))
    .slice(0, MAX_REGISTRY_ENTRIES);
  const now = Date.now();
  const hit = kept.find((e) => e.dir === dir);
  if (hit) {
    if (input.title !== undefined) hit.title = input.title;
    if (input.note !== undefined) hit.note = input.note;
  } else if (kept.length < MAX_REGISTRY_ENTRIES) {
    kept.push({
      dir,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      registeredAt: now,
    });
  } else {
    throw new RegistryError(`登记条目超过 ${MAX_REGISTRY_ENTRIES} 上限`, 400);
  }
  kept.sort((a, b) => a.registeredAt - b.registeredAt);
  writeRegistry(sandboxDir, { version: REGISTRY_VERSION, projects: kept });
  const provisioned: string[] = [];
  if (provisionRuntimeAssets(sandboxDir, dir)) provisioned.push("assets/gsap.min.js");
  // 变量软提示（读时零写副作用）：主 index.html 未声明任何变量时提醒模型——
  // 「变量」Tab 直改（G2b）依赖 data-composition-variables 声明，文案/颜色
  // 需要用户可调就必须声明；纯动画无声视频可以忽略此提示
  let variableHint: string | undefined;
  try {
    const mainHtml = path.join(sandboxDir, dir, "index.html");
    const declared = existsSync(mainHtml)
      ? parseVariableAttrs(readFileSync(mainHtml, "utf-8")).reduce(
          (n, a) => n + a.vars.length,
          0
        )
      : 0;
    if (declared === 0) {
      variableHint =
        "工程 index.html 尚未声明 data-composition-variables 变量——" +
        "文案/颜色若需要用户在工作台「变量」Tab 直改，请在 index.html 声明变量后重新登记；" +
        "纯动画无需用户调整时忽略本提示。";
    }
  } catch {
    // 变量探测失败不影响登记本体
  }
  return {
    projects: kept,
    ...(provisioned.length > 0 ? { provisioned } : {}),
    ...(variableHint ? { hint: variableHint } : {}),
  };
}
