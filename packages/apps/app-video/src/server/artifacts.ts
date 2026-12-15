import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { join, relative } from "node:path";
import { backfillCurrentRevisionSnapshots } from "./snapshotSync";
import type {
  AppArtifactItem,
  AppWorkspaceContext,
} from "@ginkgolab/app-sdk";

/**
 * 产物枚举：扫描会话沙箱内全部 HyperFrames 工程的 renders/*.mp4。
 *
 * 走查有界（深度 ≤ 5、跳过 node_modules/.git），工程判定 = 目录含 index.html；
 * 元数据取 fs stat（时长/分辨率探测属 refreshArtifact 的 compute-only 范畴，
 * MVP 不做——重渲染走 dispatchAction 的 render 动作，不混入产物刷新语义）。
 */

const MAX_DEPTH = 5;
const SKIP_DIRS = new Set(["node_modules", ".git", ".hyperframes"]);

function existsIndexHtml(dir: string): boolean {
  try {
    return statSync(join(dir, "index.html")).isFile();
  } catch {
    return false;
  }
}

/** 列出沙箱内全部 HyperFrames 工程目录（判定 = 目录含 index.html），按最近修改倒序 */
export function listProjectDirs(root: string, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const projects: { dir: string; mtime: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const full = join(root, entry.name);
    if (existsIndexHtml(full)) {
      try {
        projects.push({ dir: full, mtime: statSync(full).mtimeMs });
      } catch {
        // 竞态删除跳过
      }
    } else {
      projects.push(...listProjectDirs(full, depth + 1).map((dir) => ({ dir, mtime: 0 })));
    }
  }
  return projects
    .map((p) => p.dir)
    .sort((a, b) => {
      try {
        return statSync(b).mtimeMs - statSync(a).mtimeMs;
      } catch {
        return 0;
      }
    });
}

export function listVideoRenders(sandboxDir: string): AppArtifactItem[] {
  const items: AppArtifactItem[] = [];
  for (const project of listProjectDirs(sandboxDir)) {
    const rendersDir = join(project, "renders");
    let files: Dirent[];
    try {
      files = readdirSync(rendersDir, { withFileTypes: true });
    } catch {
      continue; // 工程尚未渲染过
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".mp4")) continue;
      const full = join(rendersDir, f.name);
      try {
        const st = statSync(full);
        const rel = relative(sandboxDir, full).replace(/\\/g, "/");
        items.push({
          id: rel,
          name: f.name,
          type: "video",
          path: rel,
          sizeBytes: st.size,
          updatedAt: st.mtimeMs,
        });
      } catch {
        // stat 失败（竞态删除）跳过该文件
      }
    }
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 快照落点契约（确定性）：只认这两个专用目录——工程根的素材图永不混入 */
const SNAPSHOT_DIRS = ["storyboard", "snapshots"] as const;

/**
 * 关键帧快照枚举：扫描各工程的 storyboard/*.png（兼容工程根与 snapshots/）。
 * 预览阶梯 L3 故事板的数据源——工作台「故事板」Tab 经 video_list_snapshots 消费。
 */
function collectProjectSnapshots(
  sandboxDir: string,
  project: string
): AppArtifactItem[] {
  const items: AppArtifactItem[] = [];
  for (const sub of SNAPSHOT_DIRS) {
    const dir = sub ? join(project, sub) : project;
    let files: Dirent[];
    try {
      files = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".png")) continue;
      const full = join(dir, f.name);
      try {
        const st = statSync(full);
        const rel = relative(sandboxDir, full).replace(/\\/g, "/");
        items.push({
          id: rel,
          name: f.name,
          type: "image",
          path: rel,
          sizeBytes: st.size,
          updatedAt: st.mtimeMs,
        });
      } catch {
        // 竞态删除跳过
      }
    }
  }
  return items;
}

export function listVideoSnapshots(sandboxDir: string): AppArtifactItem[] {
  const items: AppArtifactItem[] = [];
  for (const project of listProjectDirs(sandboxDir)) {
    let projectItems = collectProjectSnapshots(sandboxDir, project);
    // 历史数据自愈：旧版工具把快照留在 .hyperframes 缓存、未同步到工程目录；
    // 当前 revision 有快照记录且工程专用目录为空时回填 project/snapshots/。
    if (projectItems.length === 0) {
      backfillCurrentRevisionSnapshots(project);
      projectItems = collectProjectSnapshots(sandboxDir, project);
    }
    items.push(...projectItems);
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** AppServerContract.listArtifacts 入口 */
export function listVideoArtifacts(ctx: AppWorkspaceContext): AppArtifactItem[] {
  return listVideoRenders(ctx.sandboxDir);
}

/**
 * 工程 HTML → 语义标签映射（时间线可视化的 clip 命名）。
 *
 * 数据源是工程文件自带的语义信息：
 * - `data-composition-id`：场景语义 id（如 intro / feature-1）；
 * - `data-composition-variables` 首个变量的 default：标题文案（如「你好 Ginkgo」）。
 * 拼合为「id · 文案」，键为 timeline JSON 中 file 字段可能出现的相对路径形态
 * （compositions/x.html、x.html、裸文件名都登记，客户端宽容命中）。
 */
export function buildSemanticLabels(projectDir: string): Record<string, string> {
  const labels: Record<string, string> = {};
  const scan = (rel: string, full: string): void => {
    let text = "";
    try {
      text = readFileSync(full, "utf8");
    } catch {
      return;
    }
    const id =
      /data-composition-id="([^"]+)"/.exec(text)?.[1] ??
      /data-composition-id='([^']+)'/.exec(text)?.[1];
    let headline = "";
    const varsRaw =
      /data-composition-variables='([^']+)'/.exec(text)?.[1] ??
      /data-composition-variables="([^"]+)"/.exec(text)?.[1];
    if (varsRaw) {
      try {
        const vars = JSON.parse(varsRaw) as { default?: string }[];
        headline = vars?.[0]?.default ?? "";
      } catch {
        // 变量声明不合规范时跳过文案，仅用 id
      }
    }
    if (!id && !headline) return;
    labels[rel] = [id, headline].filter(Boolean).join(" · ");
  };
  scan("index.html", join(projectDir, "index.html"));
  const compDir = join(projectDir, "compositions");
  try {
    for (const f of readdirSync(compDir, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith(".html")) {
        scan(`compositions/${f.name}`, join(compDir, f.name));
      }
    }
  } catch {
    // 无 compositions 目录（单文件工程）
  }
  // 裸文件名别名：timeline 的 file 字段形态未知，多登记几种命中形态
  for (const [rel, label] of Object.entries(labels)) {
    const base = rel.split("/").pop();
    if (base && !(base in labels)) labels[base] = label;
  }
  return labels;
}
