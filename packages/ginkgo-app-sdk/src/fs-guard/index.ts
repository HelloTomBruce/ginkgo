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

/** 最近存在祖先 realpath + 未解析剩余片段拼回（不存在的新建文件语义）。
 *  suffix 由攀升的 unshift 收集，天然已是「父 → 叶」顺序（无需 reverse——
 *  带 reverse 会在多级缺失父目录时次序颠倒，实测 /…/src/index.ts 被拼成
 *  /…/index.ts/src，diagram 参照实现同款缺陷，本实现一并修正）。 */
async function realWithAncestor(resolved: string): Promise<string> {
  let ancestor = path.dirname(resolved);
  const suffix: string[] = [path.basename(resolved)];
  for (;;) {
    try {
      const realAncestor = await fs.realpath(ancestor);
      return path.join(realAncestor, ...suffix);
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

export interface AssertPathOptions {
  /** 返回 realpath（默认 false = 返回词法路径）。
   *  校验始终经 realpath（symlink 穿透可见即拒）；返回形态二选一：
   *  - 词法路径（默认）：调用方 fs 操作按原解析语义走同一软链，落点已验证——
   *    与既有消费方的路径拼接/比较一致（行为保持）；
   *  - returnReal：供 spawn/外部进程等需要真实路径的场景（diagram python CLI）。 */
  returnReal?: boolean;
}

export async function assertPathWithinWorkspace(
  rootDir: string,
  userPath: string,
  opts?: AssertPathOptions,
): Promise<string> {
  // 词法解析基于调用方传入的 rootDir 原形（不折叠软链）——返回形态与既有
  // assertSafePath 行为一致（消费方的路径拼接/比较全按词法形态）
  const lexical = path.resolve(rootDir, userPath);

  // 真实包含校验：realpath(lexical)（目标存在，含软链穿透可见）→ 失败（未
  // 创建）走最近存在祖先攀升拼回。rootReal 用 realpath(rootDir)（root 自身
  // 软链如 macOS /tmp 需折叠——否则前缀比较误判）。
  let real: string;
  try {
    real = await fs.realpath(lexical);
  } catch {
    real = await realWithAncestor(lexical);
  }
  // root 同样两级策略：存在（含软链）→ realpath；未创建（provisioning 前的
  // 守卫调用、新建会话首查）→ 祖先攀升拼回（实测 ENOENT 直接抛出不可用）
  let rootReal: string;
  try {
    rootReal = await fs.realpath(path.resolve(rootDir));
  } catch {
    rootReal = await realWithAncestor(path.resolve(rootDir));
  }

  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new PathEscapeError(rootReal, userPath);
  }
  return opts?.returnReal ? real : lexical;
}

