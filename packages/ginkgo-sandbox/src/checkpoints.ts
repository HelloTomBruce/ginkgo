/**
 * 沙箱文件检查点：write_file / edit_file 变更前自动快照与按序号恢复。
 *
 * 存储形态：沙箱内 `.checkpoints/`（list_dir 忽略表收编，不污染模型视图），
 * 每次变更一个 JSON 快照（文件名时间戳序 = 时序），环形上限 CHECKPOINT_RING_LIMIT
 * （超出淘汰最旧）。恢复语义：
 *   - existed=true  → 写回变更前内容；
 *   - existed=false → 删除该文件（撤销「新建」）。
 * 覆盖范围如实声明：仅 write_file / edit_file 两个入口，shell 命令的文件改动
 * 不在快照范围（工具描述与 prompt 段均已写明）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { assertPathWithinWorkspace } from "@ginkgolab/app-sdk/fs-guard";

const CHECKPOINT_DIR = ".checkpoints";

/** 环形缓冲上限（超出淘汰最旧） */
export const CHECKPOINT_RING_LIMIT = 10;

export type CheckpointOp = "write" | "edit";

export interface FileCheckpoint {
  /** 时间戳序号（字典序即时序；restore 按此定位） */
  seq: string;
  op: CheckpointOp;
  /** 相对工作区根的文件路径 */
  path: string;
  savedAt: string;
  /** 变更前文件是否存在（false = 本次为新建，恢复时回删） */
  existed: boolean;
  /** 变更前内容（existed=false → null） */
  content: string | null;
}

function checkpointDir(workspaceDir: string): string {
  return path.join(workspaceDir, CHECKPOINT_DIR);
}

/** 进程内单调计数器：同毫秒多次变更时保证文件名唯一且字典序=时序（4 位补零）。
 * 随机种子避免多实例/多进程同毫秒写同一工作区时撞号（同 ms 同种子概率 1/65536，
 * 叠加文件名 -{op} 后缀后实际碰撞面进一步收窄）。 */
let checkpointCounter = Math.floor(Math.random() * 0xffff);

/**
 * 变更前快照（write/edit 落盘前调用）。尽力而为的安全网：快照自身失败不阻断
 * 主操作，返回 false 供调用方在结果里如实标注（checkpointed 字段）。
 * @param absPath 已通过 assertPathWithinWorkspace 的绝对路径（调用方持有）
 * @param relPath 相对路径（快照记录用）
 * @param priorContent 调用方已读到的变更前内容（edit_file 已读原文，免二次 IO）
 */
export async function recordFileCheckpoint(
  workspaceDir: string,
  absPath: string,
  relPath: string,
  op: CheckpointOp,
  priorContent?: string
): Promise<boolean> {
  try {
    let existed = false;
    let content: string | null = null;
    if (priorContent !== undefined) {
      existed = true;
      content = priorContent;
    } else {
      try {
        content = await fs.readFile(absPath, "utf-8");
        existed = true;
      } catch {
        existed = false;
      }
    }
    const dir = checkpointDir(workspaceDir);
    await fs.mkdir(dir, { recursive: true });
    const seq = `${Date.now()}-${(++checkpointCounter).toString(36).padStart(4, "0")}`;
    const record: FileCheckpoint = {
      seq,
      op,
      path: relPath,
      savedAt: new Date().toISOString(),
      existed,
      content,
    };
    await fs.writeFile(path.join(dir, `${seq}-${op}.json`), JSON.stringify(record), "utf-8");
    await pruneCheckpoints(dir);
    return true;
  } catch {
    return false;
  }
}

/** 按文件名（时间戳序）保留最新 RING_LIMIT 份，淘汰其余 */
async function pruneCheckpoints(dir: string): Promise<void> {
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  const stale = names.slice(0, Math.max(0, names.length - CHECKPOINT_RING_LIMIT));
  for (const name of stale) {
    await fs.rm(path.join(dir, name), { force: true });
  }
}

/** 列出全部检查点（最新在前；损坏条目跳过不抛） */
export async function listFileCheckpoints(workspaceDir: string): Promise<FileCheckpoint[]> {
  const dir = checkpointDir(workspaceDir);
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).sort().reverse();
  } catch {
    return [];
  }
  const out: FileCheckpoint[] = [];
  for (const name of names) {
    try {
      const raw = await fs.readFile(path.join(dir, name), "utf-8");
      const parsed = JSON.parse(raw) as FileCheckpoint;
      if (typeof parsed.seq === "string" && typeof parsed.path === "string") {
        out.push(parsed);
      }
    } catch {
      // 损坏条目跳过（快照区不允许一条坏记录拖垮整个列表）
    }
  }
  return out;
}

/** 按序号恢复到变更前状态。返回恢复的相对路径与动作（写回 / 回删新建）。 */
export async function restoreFileCheckpoint(
  workspaceDir: string,
  seq: string
): Promise<{ path: string; op: CheckpointOp; deleted: boolean }> {
  const dir = checkpointDir(workspaceDir);
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.startsWith(`${seq}-`));
  } catch {
    // 检查点目录不存在 = 该工作区尚无任何快照
    throw new Error(`检查点不存在：${seq}（先用 action="list" 查看可用序号）`);
  }
  if (names.length === 0) {
    throw new Error(`检查点不存在：${seq}（先用 action="list" 查看可用序号）`);
  }
  const raw = await fs.readFile(path.join(dir, names[0]), "utf-8");
  const record = JSON.parse(raw) as FileCheckpoint;
  // 纵深防御：快照文件位于沙箱内，模型理论上可 write_file 伪造——恢复前按
  // schema 严格校验，字段形状不符的记录拒绝恢复而非带着脏数据写回目标文件。
  if (
    typeof record.seq !== "string" ||
    typeof record.path !== "string" ||
    (record.op !== "write" && record.op !== "edit") ||
    typeof record.existed !== "boolean" ||
    (record.content !== null && typeof record.content !== "string")
  ) {
    throw new Error(`检查点 ${seq} 记录损坏（schema 校验失败），跳过恢复（可 list 后选其他序号）`);
  }
  const absPath = await assertPathWithinWorkspace(workspaceDir, record.path);
  if (record.existed && record.content !== null) {
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, record.content, "utf-8");
    return { path: record.path, op: record.op, deleted: false };
  }
  await fs.rm(absPath, { force: true });
  return { path: record.path, op: record.op, deleted: true };
}
