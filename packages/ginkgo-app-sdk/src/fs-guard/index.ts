import fs from "node:fs/promises";
import path from "node:path";

/**
 * 工作区路径包含守卫（server-only，L0 纯函数）。
 *
 * 职责：把「用户/模型提供的路径必须落在指定沙箱根目录内」的安全语义收敛为
 * **全平台单一实现**——sandbox 原子工具、diagram 图源/导出、宿主 /api/workspace
 * 一律消费本守卫，杜绝「同类约束多份实现强度漂移」（research S1：sandbox 字面
 * 校验可被 symlink 逃逸，diagram 已有 realpath 版强度不一）。
 *
 * 语义（diagram pythonRunner assertWithinWorkspace 对齐升级）：
 * 1. root 先做 realpath（root 自身可能是软链，如 macOS /tmp）；
 * 2. 目标存在 → realpath 目标；不存在（新建文件）→ 向上找最近存在祖先做
 *    realpath、拼回未解析剩余片段（防「父目录是软链」的新建逃逸）；
 * 3. 真实路径前缀校验 rootReal，越界抛 PathEscapeError；
 * 4. 返回 realpath 供 fs 直接使用。
 *
 * 服务器专用（node:fs）：客户端 bundle 不得 import 本子出口
 * （./storage/.secrets 同款纪律）。TOCTOU（校验与使用之间的链接改写）为
 * 文档化限制——单用户本地威胁模型，见 research S1 方案 §8 Non-Goals。
 */

/** 越权访问错误（调用方按 toolFailure/结构化错误收敛，不向上抛裸异常） */
export class PathEscapeError extends Error {
  constructor(readonly rootDir: string, readonly userPath: string) {
    super(`越权访问被拒绝：路径 "${userPath}" 超出了工作区范围`);
    this.name = "PathEscapeError";
  }
}

/** 最近存在祖先 realpath + 未解析剩余片段拼回（不存在的新建文件语义） */
async function realWithAncestor(resolved: string): Promise<string> {
  let ancestor = path.dirname(resolved);
  const suffix: string[] = [path.basename(resolved)];
  for (;;) {
    try {
      const realAncestor = await fs.realpath(ancestor);
      return path.join(realAncestor, ...suffix.reverse());
    } catch {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) {
        throw new Error(`路径无法解析（根不存在）：${resolved}`);
      }
      suffix.unshift(path.basename(ancestor));
      ancestor = parent;
    }
  }
}

export async function assertPathWithinWorkspace(
  rootDir: string,
  userPath: string,
): Promise<string> {
  const rootReal = await fs.realpath(path.resolve(rootDir));
  const target = path.isAbsolute(userPath)
    ? userPath
    : path.join(rootReal, userPath);
  const resolved = path.resolve(target);

  let real: string;
  try {
    real = await fs.realpath(resolved);
  } catch {
    // ENOENT：目标尚未创建——最近存在祖先 realpath + 拼回（新建文件语义）
    real = await realWithAncestor(resolved);
  }

  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new PathEscapeError(rootReal, userPath);
  }
  return real;
}
