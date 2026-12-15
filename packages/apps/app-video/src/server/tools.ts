import path from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { zodTool } from "@ginkgolab/harness-core";
import {
  toolFailure,
  type AppServerContext,
  type AppWorkspaceContext,
} from "@ginkgolab/app-sdk";
import {
  createSandboxTools,
  permissionForMode,
} from "@ginkgolab/sandbox";
import { parseCheckErrorCount, runHyperframes } from "../cliBridge";
import { buildSemanticLabels, listProjectDirs } from "./artifacts";
import {
  getRenderStatus,
  releaseRenderResources,
  startRenderJob,
} from "./renderJobs";
import { clearSessionEnvCache } from "../cliBridge";
import {
  ensurePreviewLink,
  releasePreviewResources,
} from "./previewSession";
import { registerProject, RegistryError } from "./projectRegistry";
import { listCacheSnapshotPngs, syncSnapshotFiles } from "./snapshotSync";

/**
 * 视频创作工坊的工具装配（运行时实现，仅服务端经 `@ginkgolab/app-video/server`
 * 或安装根出口消费——不得进客户端 bundle）。
 *
 * 1. 沙箱原子工具不自研：消费 @ginkgolab/sandbox 五件套（read/edit/write/
 *    run_command/checkpoint + list_dir），permissionForMode 与权限档同源；
 * 2. 应用自有工具 = HyperFrames CLI 的结构化封装（check / timeline /
 *    snapshot / render），mutating 标记显式声明（plan 档编排层硬拦截）；
 * 3. prompt 工具说明与装配同源：只有 build 档装配写面工具（plan 只读，
 *    不宣称不装配）。
 */

/** 工作区根目录（仅作 ctx.workspace 缺失时的兜底，app-general/ppt 同款环境变量契约） */
function resolveWorkspaceRoot(appDir: string): string {
  const explicit =
    process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
  if (explicit)
    return path.join(path.resolve(explicit), "data", "workspaces", appDir);
  const resolved = process.env.GINKGO_RESOLVED_HOME?.trim();
  if (resolved)
    return path.join(path.resolve(resolved), "data", "workspaces", appDir);
  return path.join(process.cwd(), "data", "workspaces", appDir);
}

export function resolveSandboxDir(
  ctx: AppServerContext | AppWorkspaceContext
): string {
  const ws = (ctx as AppServerContext).workspace?.sandboxDir;
  if (ws) return ws;
  // 动作网关形态（AppActionContext）：宿主已归一化的会话工作区根目录
  const actionWs = (ctx as { workspaceDir?: string }).workspaceDir;
  if (actionWs) return actionWs;
  return path.join(resolveWorkspaceRoot("video"), ctx.sessionId || "default");
}

/**
 * 定位 CLI 实际执行目录（工程目录）：工作区根含 index.html 用根；否则自动选
 * 包含 index.html 的子工程（最近修改优先）；找不到回落工作区根（让 CLI 给出
 * 自己的「No composition found」错误，而非静默失败）。工程可多层嵌套
 * （如绑定工作区下的 intro-video/），沙箱根直接跑会报 No composition found。
 */
export function resolveProjectDir(sandboxDir: string): string {
  if (existsSync(path.join(sandboxDir, "index.html"))) return sandboxDir;
  const projects = listProjectDirs(sandboxDir);
  return projects[0] ?? sandboxDir;
}

/**
 * 显式 project 参数的安全收敛：相对沙箱根解析，防越界；缺省回落自动定位。
 * 边界声明：path.resolve 不解析 symlink——沙箱内软链可指向沙箱外。
 * 模型在本应用沙箱本就持有等权写权限（信任级相同），故不做 symlink 解析；
 * 更严格场景应在宿主沙箱层统一收口。
 */
export function safeProjectDir(sandboxDir: string, project?: string): string {
  if (!project) return resolveProjectDir(sandboxDir);
  const resolved = path.resolve(sandboxDir, project);
  const normalizedRoot = path.resolve(sandboxDir) + path.sep;
  if (resolved !== path.resolve(sandboxDir) && !resolved.startsWith(normalizedRoot)) {
    throw new Error(`project 路径越出沙箱：${project}`);
  }
  return resolved;
}

function buildVideoRenderStatusTool(sessionId: string) {
  return zodTool({
    description:
      "查询后台渲染作业状态（video_render 返回的 jobId）：running/done/failed、输出尾带与耗时。" +
      "渲染期间轮询本工具直至 done，完成后回报 renders/ 产物路径与时长。",
    inputSchema: z.object({
      jobId: z.string().describe("video_render 返回的作业 id"),
    }),
    execute: async ({ jobId }) => getRenderStatus(sessionId, jobId),
  });
}

/** owned 工具的副作用标记（ToolModeCapability：plan 档编排层按此硬拦截） */
function markMutating<T extends Record<string, unknown>>(tool: T): T {
  return { ...tool, mutating: true };
}

/** video_check：工程 lint（check --json），修全部 error 是渲染前置条件 */
function buildVideoCheckTool(sandboxDir: string) {
  return zodTool({
    description:
      "对沙箱内的 HyperFrames 工程执行 lint（确定性校验，零渲染成本）。" +
      "返回 violations 清单与 Fix 行。**每次编辑后运行并修掉全部 error**——" +
      "check 全绿是 snapshot / render 的前置条件。",
    inputSchema: z.object({
      project: z
        .string()
        .optional()
        .describe("工程在沙箱内的相对路径（含 index.html 的目录）；缺省自动定位唯一/最新工程"),
    }),
    execute: async ({ project }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const r = await runHyperframes(["check", "--json"], {
          cwd,
          timeoutMs: 180_000,
        });
        return { ok: true, cwd, output: r.stdout };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        // check 有 violations 时 CLI 以非零码退出且 stdout 仍带 JSON：透传给模型修
        const e = err as { stdout?: string; message?: string };
        if (e?.stdout) return { ok: false, cwd: undefined, output: e.stdout };
        return toolFailure(
          "video_check",
          e?.message ?? String(err)
        );
      }
    },
  });
}

/** video_timeline：结构化时间线（谁在何时播放）——改工程前先读它 */
function buildVideoTimelineTool(sandboxDir: string) {
  return zodTool({
    description:
      "输出工程时间线的结构化清单（clip 的 absStart/absEnd/lane/文件），零渲染成本。" +
      "继续编辑已有工程、排查时间重叠/越界、或需要向用户解释节奏结构前先调用本工具。",
    inputSchema: z.object({
      project: z
        .string()
        .optional()
        .describe("工程在沙箱内的相对路径（含 index.html 的目录）；缺省自动定位唯一/最新工程"),
    }),
    execute: async ({ project }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const r = await runHyperframes(["timeline", "--json"], {
          cwd,
          timeoutMs: 120_000,
        });
        // 语义标签：工程 HTML 的 composition-id + 标题文案 → clip 可视化命名
        let labels: Record<string, string> = {};
        try {
          labels = buildSemanticLabels(cwd);
        } catch {
          // 标签构建失败不影响时间线本体
        }
        return { ok: true, cwd, labels, output: r.stdout };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "video_timeline",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

// ---------- 确定性关键帧采样（timeline JSON → 采样时刻） ----------

interface TimelineWindow { start: number; end: number }

/** 服务端 timeline JSON 深遍历：收集带数值起止的 clip 窗口（结构与客户端解析同约定） */
export function extractWindows(output: string): TimelineWindow[] {
  let data: unknown;
  try {
    data = JSON.parse(output);
  } catch {
    return [];
  }
  const wins: TimelineWindow[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8 || wins.length >= 500 || node == null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, depth + 1));
      return;
    }
    const obj = node as Record<string, unknown>;
    const s = Number(obj.absStart ?? obj.start);
    const e = Number(obj.absEnd ?? obj.end);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) wins.push({ start: s, end: e });
    Object.values(obj).forEach((v) => visit(v, depth + 1));
  };
  visit(data, 0);
  return wins;
}

/**
 * 确定性采样：每个 clip 取中点与 0.618 黄金点，全片排序后按 0.4s 最小间隔
 * 去重，均匀截断到 max。同一输入永远得到同一组时刻（渲染契约同源的确定性）。
 */
export function sampleKeyframeTimes(
  windows: readonly TimelineWindow[],
  max = 12
): number[] {
  const raw: number[] = [];
  for (const w of windows) {
    raw.push((w.start + w.end) / 2);
    raw.push(w.start + (w.end - w.start) * 0.618);
  }
  const MIN_GAP = 0.4;
  const sorted = [...new Set(raw.map((n) => Math.round(n * 100) / 100))].sort((a, b) => a - b);
  const picked: number[] = [];
  for (const t of sorted) {
    if (picked.length >= max) break;
    if (picked.length === 0 || t - picked[picked.length - 1] >= MIN_GAP) picked.push(t);
  }
  return picked;
}

/** 从 timeline JSON 读取总时长（root timeline 项目 tracks 可能为空，仍可用总时长兜底采样） */
export function extractTimelineDuration(output: string): number | undefined {
  try {
    const data = JSON.parse(output) as { timeline?: { duration?: unknown } };
    const duration = Number(data?.timeline?.duration);
    return Number.isFinite(duration) && duration > 0 ? duration : undefined;
  } catch {
    return undefined;
  }
}

/** 无 clip 窗口时的确定性兜底采样：在 (0, duration) 内均匀取点（保首尾、间距稳定） */
export function sampleEvenTimes(duration: number, max = 12): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const count = Math.min(Math.max(Math.round(max), 3), 20);
  const end = Math.max(duration - 0.5, duration / 2);
  const start = Math.min(0.25, end / 2);
  const times: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? (start + end) / 2 : start + ((end - start) * i) / (count - 1);
    const rounded = Math.round(t * 100) / 100;
    if (!times.includes(rounded)) times.push(rounded);
  }
  return times;
}

/** video_snapshot：出静帧/关键帧 PNG（L1b 风格帧与 L3 故事板的像素通道） */
function buildVideoSnapshotTool(sandboxDir: string) {
  return zodTool({
    description:
      "对工程出 snapshot 静帧 PNG（秒级，零整片渲染），产物自动同步到工程 project/snapshots/ 并在工作台「故事板」Tab 展示。" +
      "风格帧阶段：对 still 帧（data-no-timeline）出图定 look；关键帧故事板请用 video_snapshot_strip（落到 storyboard/ 并驱动渲染门禁）。返回产物路径，供插入回复给用户确认。",
    inputSchema: z.object({
      at: z.number().optional().describe("采样时刻（秒），缺省 0"),
      composition: z.string().optional().describe("限定子合成 id"),
      range: z.string().optional().describe("采样区间，如 \"1.0-2.0\""),
      project: z
        .string()
        .optional()
        .describe("工程在沙箱内的相对路径；缺省自动定位唯一/最新工程"),
    }),
    execute: async ({ at, composition, range, project }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const args = ["snapshot"];
        if (at != null) args.push("--at", String(at));
        if (composition) args.push("--composition", composition);
        if (range) args.push("--range", range);
        const before = new Set(listCacheSnapshotPngs(cwd));
        const r = await runHyperframes(args, {
          cwd,
          timeoutMs: 180_000,
        });
        // hyperframes 只写 .hyperframes/artifacts/snapshots/<run>/；同步到工作台
        // Storyboard Tab 消费的 project/snapshots/（不污染 L3 storyboard 门禁）。
        const fresh = listCacheSnapshotPngs(cwd).filter((file) => !before.has(file));
        const snapshots = syncSnapshotFiles(cwd, "snapshots", fresh);
        return {
          ok: true,
          cwd,
          output: r.stdout,
          ...(snapshots.length > 0
            ? { copiedTo: "snapshots/", snapshots }
            : { warning: "快照已生成，但未在 .hyperframes 缓存中发现本次新增 PNG（无法同步到工作台）" }),
        };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "video_snapshot",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

// ========== 渲染后台作业（分钟级重活绕开工具调用超时上限） ==========

// ---------- 工程阶段推导（状态即产物：从沙箱事实推导，不依赖对话记忆） ----------

export type VideoStage = "plan" | "styleframe" | "built" | "storyboarded" | "rendered";

export interface VideoStageReport {
  stage: VideoStage;
  /** 推导所依据的工程目录（相对沙箱） */
  project?: string;
  facts: {
    project: boolean;
    compositions: number;
    storyboardFrames: number;
    renders: number;
    /** 最近一次 check 的 lint error 数（无记录为 null） */
    lintErrorCount: number | null;
  };
  /** 渲染前置条件等阻塞项（空 = 可渲染） */
  blockers: string[];
  nextAction: string;
}

function countFilesIn(dir: string, ext: ".html" | ".png" | ".mp4"): number {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(
      (f) => f.isFile() && f.name.endsWith(ext)
    ).length;
  } catch {
    return 0;
  }
}

/** 最近一次 check 报告的 lint error 数（.hyperframes/artifacts/checks/ 最新一份；无记录 null） */
function readLatestLintErrorCount(projectDir: string): number | null {
  try {
    const dir = path.join(projectDir, ".hyperframes", "artifacts", "checks");
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => ({ f, m: statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)[0];
    if (!latest) return null;
    const data = JSON.parse(readFileSync(path.join(dir, latest.f), "utf8")) as {
      lint?: { errorCount?: number };
    };
    return typeof data.lint?.errorCount === "number" ? data.lint.errorCount : null;
  } catch {
    return null;
  }
}

/**
 * 从沙箱事实推导工程阶段（只读，不做任何门禁）：
 * 阶段 = 产物存在性推导；多轮调整/新会话续接每次都从文件系统重新算，
 * 产物就是状态。渲染阻塞项只含产物事实（lint 未全绿等），不含用户旅程。
 */
export function deriveVideoStage(sandboxDir: string): VideoStageReport {
  const projects = listProjectDirs(sandboxDir);
  const base = {
    facts: { project: false, compositions: 0, storyboardFrames: 0, renders: 0, lintErrorCount: null as number | null },
    blockers: [] as string[],
  };
  if (projects.length === 0) {
    return {
      stage: "plan",
      ...base,
      nextAction: "沙箱内还没有工程：与用户对齐方案（方案卡），确认后从风格帧开始搭建",
    };
  }
  const projectDir = resolveProjectDir(sandboxDir);
  const project = path.relative(sandboxDir, projectDir).replace(/\\/g, "/") || ".";
  const compositions = countFilesIn(path.join(projectDir, "compositions"), ".html");
  const storyboardFrames =
    countFilesIn(path.join(projectDir, "storyboard"), ".png") +
    countFilesIn(path.join(projectDir, "snapshots"), ".png");
  const renders = countFilesIn(path.join(projectDir, "renders"), ".mp4");
  const lintErrorCount = readLatestLintErrorCount(projectDir);

  const stage: VideoStage =
    renders > 0 ? "rendered" : storyboardFrames > 0 ? "storyboarded" : compositions > 0 ? "built" : "styleframe";

  const blockers: string[] = [];
  if (lintErrorCount != null && lintErrorCount > 0) {
    blockers.push(`check 未全绿：${lintErrorCount} 个 error（渲染前置条件）`);
  }
  if (stage === "built") {
    blockers.push("关键帧未出（storyboard/ 为空）");
  }

  const nextAction =
    stage === "rendered"
      ? "已交付。改稿：直接修改变量或场景后重渲染；新方向：回到对话讨论"
      : stage === "storyboarded"
        ? "check 全绿后请用户确认关键帧，确认即 video_render 渲染正片"
        : stage === "built"
          ? "video_check 修至全绿 → video_snapshot_strip 出关键帧故事板"
          : "确认 look 后展开场景文件（compositions/）";

  return {
    stage,
    project,
    facts: { project: true, compositions, storyboardFrames, renders, lintErrorCount },
    blockers,
    nextAction,
  };
}

function buildVideoStageTool(sandboxDir: string) {
  return zodTool({
    description:
      "从沙箱事实推导工程当前阶段与下一步建议（状态即产物，不依赖对话记忆）。" +
      "新会话续接、多轮调整后不确定进展、或规划下一步动作前调用。只读，不改任何文件。",
    inputSchema: z.object({}),
    execute: async () => deriveVideoStage(sandboxDir),
  });
}

// ---------- 渲染前置 lint 预检（硬门禁：产物事实，与用户路径无关） ----------

/** 故事板/成片等产物目录（新鲜度比对时排除） */
const FRESHNESS_SKIP = new Set(["storyboard", "renders", ".hyperframes", "node_modules"]);

/** storyboard/ 关键帧计数（渲染门禁二：关键帧是用户确认渲染的依据） */
function countStoryboardFrames(projectDir: string): number {
  try {
    return readdirSync(path.join(projectDir, "storyboard"), { withFileTypes: true }).filter(
      (f) => f.isFile() && f.name.endsWith(".png")
    ).length;
  } catch {
    return 0;
  }
}

/** storyboard/ 关键帧最新 mtime（无帧返回 0） */
function newestFrameMtime(projectDir: string): number {
  let newest = 0;
  try {
    for (const f of readdirSync(path.join(projectDir, "storyboard"), { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".png")) continue;
      try {
        newest = Math.max(newest, statSync(path.join(projectDir, "storyboard", f.name)).mtimeMs);
      } catch {
        // 竞态删除跳过
      }
    }
  } catch {
    return 0;
  }
  return newest;
}

/**
 * 工程源文件最新 mtime（.html/.css，递归，排除产物目录与点目录）——
 * 故事板新鲜度的比对基准。assets 也在比对集内（用户换素材图应使旧帧过期）；
 * assets/gsap.min.js 由供给逻辑只在缺失时写入，不会误伤已出帧的工程。
 */
function newestSourceMtime(projectDir: string): number {
  let newest = 0;
  const walk = (rel: string, depth: number): void => {
    if (depth > 5) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(path.join(projectDir, rel || "."), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || FRESHNESS_SKIP.has(e.name) || e.name === "node_modules") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(r, depth + 1);
      } else if (/\.(html|css)$/i.test(e.name)) {
        try {
          newest = Math.max(newest, statSync(path.join(projectDir, r)).mtimeMs);
        } catch {
          // 竞态删除跳过
        }
      }
    }
  };
  walk("", 0);
  return newest;
}

/** 从 check --json 输出解析 lint error 数（不可解析返回 null） */
async function lintPreFlight(
  cwd: string,
  sessionId: string
): Promise<{ ok: boolean; errorCount?: number; summary: string }> {
  try {
    const r = await runHyperframes(["check", "--json"], { cwd, timeoutMs: 180_000, sessionId });
    const n = parseCheckErrorCount(r.stdout);
    if (n != null && n > 0) {
      return { ok: false, errorCount: n, summary: `check 未全绿（${n} 个 error）` };
    }
    return { ok: true, errorCount: n ?? 0, summary: "check 全绿" };
  } catch (err: unknown) {
    const e = err as { stdout?: string; message?: string };
    const n = e?.stdout ? parseCheckErrorCount(e.stdout) : null;
    if (n != null) {
      return n > 0
        ? { ok: false, errorCount: n, summary: `check 未全绿（${n} 个 error）` }
        : { ok: true, errorCount: 0, summary: "check 全绿" };
    }
    return { ok: false, summary: `check 无法完成：${e?.message ?? String(err)}（工程不完整或 CLI 异常）` };
  }
}

/** key = `${sessionId}/${jobId}`；会话级资源只在 onSessionEnd 释放（平台约定） */
export async function releaseSessionResources(sessionId: string): Promise<void> {
  // 渲染与预览的会话级资源清理（实现各自归模块，此处编排）
  releaseRenderResources(sessionId);
  await releasePreviewResources(sessionId);
  // 会话级子进程环境缓存释放（整份 env 拷贝，不清理会随会话数无界增长）
  clearSessionEnvCache(sessionId);
}

function buildVideoRenderTool(sessionId: string, sandboxDir: string) {
  return zodTool({
    description:
      "后台启动 HyperFrames 工程的确定性渲染（逐帧 seek 合成 MP4，结果可复现）。" +
      "**仅在用户确认预览后交付时调用**——立即返回 jobId，随后用 video_render_status 轮询至 done；" +
      "调用前必须 video_check 全绿，且工程 storyboard/ 已有关键帧且未过期（关键帧是用户确认渲染的依据；" +
      "尚无关键帧先 video_snapshot_strip 出故事板；出帧后源文件有过修改则关键帧已过期，" +
      "重新 strip 刷新并请用户再次确认）。用户明确表示跳过关键帧确认时，" +
      "传 skipStoryboard=true 并在回复中说明。完成后回报 renders/ 下的产物路径与时长。",
    inputSchema: z.object({
      project: z
        .string()
        .optional()
        .describe("工程在沙箱内的相对路径；缺省自动定位唯一/最新工程"),
      skipStoryboard: z
        .boolean()
        .optional()
        .describe("显式跳过关键帧门禁（仅当用户明确表示不需要关键帧确认时使用）"),
    }),
    execute: async ({ project, skipStoryboard }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        // 硬门禁一（产物事实）：lint 全绿才允许渲染，与用户走了哪条路无关
        const lint = await lintPreFlight(cwd, sessionId);
        if (!lint.ok) {
          return toolFailure(
            "video_render",
            `渲染前置校验未通过：${lint.summary}。请先运行 video_check 修掉全部 error 再渲染。`
          );
        }
        // 硬门禁二（产物事实）：关键帧故事板已产出——它是用户确认渲染的依据，
        // 缺失即说明预览阶梯 L3 被跳过（模型连发 strip+render 冲掉确认节点的实测防线）。
        // 逃生门：用户明确跳过时传 skipStoryboard=true。
        if (!skipStoryboard) {
          const frames = countStoryboardFrames(cwd);
          if (frames === 0) {
            return toolFailure(
              "video_render",
              "渲染前置校验未通过：工程 storyboard/ 下还没有关键帧。请先 video_snapshot_strip 出故事板，" +
                "把关键帧作为附图请用户确认后再渲染；用户明确表示不需要关键帧确认时，可传 skipStoryboard=true 跳过本门禁。"
            );
          }
          // 硬门禁三（新鲜度）：出帧之后工程源文件有过修改 = 用户手里的确认物已过期，
          // 确认旧图后渲染会产出与确认不符的正片。过期即拒绝，重新 strip 刷新故事板。
          const srcMtime = newestSourceMtime(cwd);
          const frameMtime = newestFrameMtime(cwd);
          if (srcMtime > frameMtime) {
            return toolFailure(
              "video_render",
              "渲染前置校验未通过：关键帧已过期——storyboard/ 出帧之后工程源文件（.html/.css）有过修改，" +
                "用户确认的是旧画面。请重新 video_snapshot_strip 刷新故事板并请用户再次确认；" +
                "用户明确表示无需重新确认时，可传 skipStoryboard=true 跳过本门禁。"
            );
          }
        }
        const { job, reused } = startRenderJob(sessionId, cwd);
        return {
          ok: true,
          jobId: job.id,
          message: reused
            ? "已有一个渲染作业进行中（每会话并发上限 1），已返回现有作业。用 video_render_status 轮询即可，无需重复渲染。"
            : "渲染已后台启动。用 video_render_status 轮询状态（status=done 后产物在 renders/ 目录）。",
        };
      } catch (err: unknown) {
        return toolFailure(
          "video_render",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

function buildVideoSnapshotStripTool(sandboxDir: string) {
  return zodTool({
    description:
      "确定性采样全故事板：读 timeline 结构，按 clip 中点/黄金分割点自动选取关键帧时刻" +
      "（同一工程永远得到同一组时刻），一次调用出全故事板 PNG 并落到 storyboard/ 目录" +
      "（工作台故事板 Tab 自动同步）。**必须 video_check 全绿后调用**——每场景至少一帧，" +
      "无需逐个指定 --at。maxFrames 缺省 12。",
    inputSchema: z.object({
      maxFrames: z
        .number()
        .optional()
        .describe("关键帧数量上限（缺省 12，最少 3）"),
      project: z.string().optional().describe("工程相对路径；缺省自动定位"),
    }),
    execute: async ({ maxFrames, project }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const maxCount = Math.min(Math.max(maxFrames ?? 12, 3), 20);
        const tl = await runHyperframes(["timeline", "--json"], { cwd, timeoutMs: 120_000 });
        const windows = extractWindows(tl.stdout);
        let times = sampleKeyframeTimes(windows, maxCount);
        // 兼容单文件 root timeline 工程：timeline.tracks 可能为空，但总时长仍可用
        // ——按总时长确定性均匀采样，避免故事板工具直接报「没有可采样 clip」。
        if (times.length === 0) {
          const duration = extractTimelineDuration(tl.stdout);
          if (duration != null) times = sampleEvenTimes(duration, maxCount);
        }
        if (times.length === 0) {
          return toolFailure(
            "video_snapshot_strip",
            "timeline 中既没有 clip 窗口也没有总时长——先搭建场景或补全根元素 data-duration"
          );
        }
        const before = new Set(listCacheSnapshotPngs(cwd));
        const r = await runHyperframes(["snapshot", "--at", times.join(",")], {
          cwd,
          timeoutMs: 300_000,
        });
        const fresh = listCacheSnapshotPngs(cwd).filter((file) => !before.has(file));
        // 完整故事板：清旧替换到 project/storyboard/（工作台与渲染门禁的数据源）
        const copied = syncSnapshotFiles(cwd, "storyboard", fresh, {
          clear: fresh.length > 0,
        });
        return {
          ok: true,
          times,
          ...(copied.length > 0
            ? { copiedTo: "storyboard/", snapshots: copied }
            : { warning: "快照已生成，但未在 .hyperframes 缓存中发现本次新增 PNG（无法同步故事板）" }),
          output: r.stdout,
        };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "video_snapshot_strip",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

/** video_preview_link：启动（或复用）L4 活预览，返回工作台/浏览器可打开的链接（独立窗口形态） */
function buildVideoPreviewLinkTool(sessionId: string, sandboxDir: string) {
  return zodTool({
    description:
      "启动 HyperFrames 后台预览服务并返回可交互预览链接（L4 活预览；以 --no-open 启动，不会自动弹出浏览器）：用户在工作台点击链接于独立窗口打开 Studio（跨源嵌入受其安全策略限制，不走 iframe），实时拖动播放、直接编辑工程。" +
      "方案确认后、正式渲染前使用——比关键帧故事板更直观。预览服务会话内持续存活，重复调用返回同一链接。",
    inputSchema: z.object({
      project: z
        .string()
        .optional()
        .describe("工程在沙箱内的相对路径；缺省自动定位唯一/最新工程"),
    }),
    execute: async ({ project }) => {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const link = await ensurePreviewLink(sessionId, cwd);
        if (!link) {
          return toolFailure(
            "video_preview_link",
            "预览服务启动超时（30s 内未产出链接），请稍后重试或改用 video_snapshot"
          );
        }
        return {
          ok: true,
          url: link.url,
          project: link.project,
          message: "预览已同步到工作台「预览」Tab，也可在新窗口打开实时编辑。",
        };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "video_preview_link",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

export async function getVideoTools(ctx: AppServerContext) {
  const sandboxDir = resolveSandboxDir(ctx);
  const permission = permissionForMode(ctx.mode);

  const tools: Record<string, unknown> = {
    ...createSandboxTools({ sandboxDir, permission }),
  };
  // 只读结构化命令：任意权限档装配（plan 档可 lint / 查时间线 / 推导阶段 / 轮询渲染状态）
  tools.video_check = buildVideoCheckTool(sandboxDir);
  tools.video_timeline = buildVideoTimelineTool(sandboxDir);
  tools.video_stage = buildVideoStageTool(sandboxDir);
  tools.video_render_status = buildVideoRenderStatusTool(ctx.sessionId ?? "default");
  // 写面工具：只有 build 档装配（permissionForMode(build)==="full"；plan 只读——
  // 不装配即不宣称，编排层同时按
  // mutating 标记硬拦截，双保险）
  if (permission === "full") {
    tools.video_register_project = markMutating(
      buildVideoRegisterProjectTool(sandboxDir)
    );
    tools.video_snapshot = markMutating(buildVideoSnapshotTool(sandboxDir));
    tools.video_snapshot_strip = markMutating(buildVideoSnapshotStripTool(sandboxDir));
    tools.video_render = markMutating(buildVideoRenderTool(ctx.sessionId ?? "default", sandboxDir));
    tools.video_preview_link = markMutating(buildVideoPreviewLinkTool(ctx.sessionId ?? "default", sandboxDir));
  }
  return tools;
}

/** video_register_project：登记工程到 projects.json（工作台工程选择器的数据源） */
function buildVideoRegisterProjectTool(sandboxDir: string) {
  return zodTool({
    description:
      "把工程登记到工作区 projects.json 清单（工作台「工程选择器」与概览清单的数据源）。" +
      "**工程 index.html 落盘后必须调用一次**：project=沙箱内相对路径（如 intro-video），" +
      "title=作品语义名（如「产品介绍片」，工作台显示用），note=一句话备注（可选）。" +
      "多视频工作区每个工程都要登记；重复登记同一路径即更新标题与备注。\n" +
      "登记时会自动把与 CLI 同版本的 GSAP 拷入工程 assets/gsap.min.js（已存在则不覆盖）——动画脚本直接 <script src=\"assets/gsap.min.js\"></script> 引用即可，禁止 CDN 引用或从其他目录搜罗 gsap 文件。",
    inputSchema: z.object({
      project: z.string().describe("工程在沙箱内的相对路径（含 index.html 的子目录）"),
      title: z.string().optional().describe("作品语义名（工作台显示；缺省目录名）"),
      note: z.string().optional().describe("一句话备注（可选）"),
    }),
    execute: async ({ project, title, note }) => {
      try {
        const { projects, provisioned, hint } = registerProject(sandboxDir, { project, title, note });
        return {
          ok: true,
          registered: project,
          projects,
          ...(provisioned?.length ? { provisioned } : {}),
          ...(hint ? { hint } : {}),
        };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        const status = err instanceof RegistryError ? err.status : 500;
        return {
          success: false,
          isError: true,
          error: err instanceof Error ? err.message : String(err),
          status,
        };
      }
    },
  });
}
