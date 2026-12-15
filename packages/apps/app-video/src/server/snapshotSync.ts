import fs from "node:fs";
import path from "node:path";

/**
 * HyperFrames 快照落点同步。
 *
 * `hyperframes snapshot` 只把 PNG 写进工程 `.hyperframes/artifacts/snapshots/<run-id>/`，
 * 且新版本按 run-id 分子目录（旧实现只扫顶层文件，会漏拷）。工作台「故事板」Tab
 * 只读工程专用目录（storyboard/ 与 snapshots/），所以工具必须在命令结束后把本次
 * 新产出的快照同步到对应目录：
 *   - video_snapshot      → project/snapshots/（L1b 风格帧 / 单帧快照，不影响 L3 门禁）
 *   - video_snapshot_strip → project/storyboard/（L3 关键帧故事板，清旧后整体替换）
 */

const CACHE_SUBPATH = path.join(".hyperframes", "artifacts", "snapshots");
const MAX_WALK_DEPTH = 4;

/** 递归列出 hyperframes 快照缓存中的 PNG 绝对路径（按 mtime 升序） */
export function listCacheSnapshotPngs(projectDir: string): string[] {
  const root = path.join(projectDir, CACHE_SUBPATH);
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".png")) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => {
    try {
      return fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs;
    } catch {
      return 0;
    }
  });
}

/**
 * 把指定快照 PNG 拷入工程专用目录（扁平化）。同名以新覆盖旧（同一时刻帧幂等）。
 * clear=true 时清掉目标目录既有 PNG（完整故事板刷新用）。
 */
export function syncSnapshotFiles(
  projectDir: string,
  targetSubdir: "storyboard" | "snapshots",
  sources: readonly string[],
  options?: { clear?: boolean }
): string[] {
  if (sources.length === 0) return [];
  const targetDir = path.join(projectDir, targetSubdir);
  fs.mkdirSync(targetDir, { recursive: true });
  if (options?.clear) {
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".png")) {
        fs.rmSync(path.join(targetDir, entry.name), { force: true });
      }
    }
  }
  const copied: string[] = [];
  for (const src of sources) {
    const dest = path.join(targetDir, path.basename(src));
    fs.copyFileSync(src, dest);
    copied.push(path.relative(projectDir, dest).replace(/\\/g, "/"));
  }
  return copied;
}

/** hyperframes 快照单条（video-state.json 的 snapshots.revisions[rev] 元素） */
interface StateSnapshotRecord {
  image?: unknown;
  time?: unknown;
  createdAt?: unknown;
}

interface VideoStateLike {
  currentRevision?: unknown;
  snapshots?: {
    revisions?: Record<string, unknown>;
  };
}

/**
 * 从 `.hyperframes/video-state.json` 读取「当前 revision」的快照记录，按时间点去重
 * （同一时刻保留最新一条），返回缓存 PNG 绝对路径（已校验仍在工程的 .hyperframes 内）。
 */
export function currentRevisionSnapshotImages(projectDir: string): string[] {
  const stateFile = path.join(projectDir, ".hyperframes", "video-state.json");
  let state: VideoStateLike;
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as VideoStateLike;
  } catch {
    return [];
  }
  const revision = typeof state.currentRevision === "string" ? state.currentRevision : "";
  if (!revision) return [];
  const records = state.snapshots?.revisions?.[revision];
  if (!Array.isArray(records)) return [];

  const cacheRoot = path.join(projectDir, ".hyperframes") + path.sep;
  const byTime = new Map<string, { image: string; time: number; createdAt: number }>();
  for (const raw of records as StateSnapshotRecord[]) {
    if (!raw || typeof raw.image !== "string") continue;
    const image = path.resolve(raw.image);
    if (!image.startsWith(cacheRoot)) continue;
    if (!image.toLowerCase().endsWith(".png")) continue;
    if (!fs.existsSync(image)) continue;
    const time = typeof raw.time === "number" ? raw.time : NaN;
    const createdAt = typeof raw.createdAt === "number" ? raw.createdAt : 0;
    const key = Number.isFinite(time) ? String(time) : image;
    const existing = byTime.get(key);
    if (!existing || createdAt >= existing.createdAt) {
      byTime.set(key, { image, time: Number.isFinite(time) ? time : 0, createdAt });
    }
  }
  return [...byTime.values()]
    .sort((a, b) => a.time - b.time || a.createdAt - b.createdAt)
    .map((record) => record.image);
}

/**
 * 历史数据自愈：旧版工具生成过快照但没有同步到工程目录时（当前 revision 有缓存
 * 快照、工程 snapshots/ 与 storyboard/ 都为空），从 video-state 记录回填到
 * project/snapshots/。返回回填后的相对路径列表。
 */
export function backfillCurrentRevisionSnapshots(projectDir: string): string[] {
  const hasExisting = (["storyboard", "snapshots"] as const).some((sub) => {
    try {
      return fs
        .readdirSync(path.join(projectDir, sub), { withFileTypes: true })
        .some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".png"));
    } catch {
      return false;
    }
  });
  if (hasExisting) return [];
  const images = currentRevisionSnapshotImages(projectDir);
  return syncSnapshotFiles(projectDir, "snapshots", images);
}
