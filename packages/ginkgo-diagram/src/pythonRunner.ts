/**
 * @ginkgolab/diagram - 受限 Python 子进程执行器
 *
 * 自 TS 校验器（self_check / verify_geometry / export_svg）移植完成后，
 * 运行时只剩 `diagram_import` 的 4 个格式提取脚本仍依赖 python3——
 * 它们是**可选增强**：`checkDiagramHealth()` 探测不到 python3 时，
 * `diagram_import` 不装配（工具集即能力边界），核心画图链路零 Python。
 *
 * 安全边界（与实施方案 §6.2 一致）：
 *   - 脚本白名单：只允许 scripts/ 目录内固定的 7 个 `.py` 文件名；
 *   - 强制 `execFile(pythonBin, args, { shell: false })`，无 shell 拼接；
 *   - 输入/输出路径必须先经 realpath 校验落在 workspaceDir 内；
 *   - 超时熔断（默认 15s）+ maxBuffer（默认 8MB）+ AbortSignal 透传。
 */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveDiagramAssetRoot } from "./assetResolver";

/** 允许执行的提取脚本（scripts/ 目录内固定文件名） */
export const EXTRACT_SCRIPTS = {
  mermaid: "mermaid_extract.py",
  drawio: "drawio_extract.py",
  excalidraw: "excalidraw_extract.py",
  plantuml: "plantuml_extract.py",
} as const;

export type ExtractFormat = keyof typeof EXTRACT_SCRIPTS;

export interface RunExtractOptions {
  format: ExtractFormat;
  /** 工作区内的源文件路径（相对 workspaceDir） */
  sourcePath: string;
  /** 会话工作区沙箱根目录 */
  workspaceDir: string;
  /** Python 可执行文件名或路径（缺省 python3） */
  pythonBin?: string;
  /** 超时毫秒（缺省 15000） */
  timeoutMs?: number;
  /** 取消信号（透传给子进程；AbortError 原样抛出） */
  signal?: AbortSignal;
}

export class PythonUnavailableError extends Error {
  constructor(pythonBin: string, cause: unknown) {
    super(
      `python3 不可用（${pythonBin}）。图源导入（diagram_import）为可选增强能力；` +
        "核心画图链路（diagram_get_spec / diagram_check / diagram_export）不依赖 Python。",
    );
    this.name = "PythonUnavailableError";
    this.cause = cause;
  }
}

/** 校验目标路径严格位于 workspaceDir 内（含 symlink realpath 防穿越） */
export async function assertWithinWorkspace(workspaceDir: string, relativeOrAbsolute: string): Promise<string> {
  const rootReal = await fs.realpath(path.resolve(workspaceDir));
  const target = path.isAbsolute(relativeOrAbsolute)
    ? relativeOrAbsolute
    : path.join(rootReal, relativeOrAbsolute);
  const resolved = path.resolve(target);
  // 未创建的文件校验父目录 realpath（对齐上游「未创建文件对父目录校验」）
  let real: string;
  try {
    real = await fs.realpath(resolved);
  } catch {
    // 目标未创建：向上找最近存在的祖先做 realpath，再拼回未解析的剩余片段
    let ancestor = path.dirname(resolved);
    const suffix: string[] = [path.basename(resolved)];
    for (;;) {
      try {
        real = path.join(await fs.realpath(ancestor), ...suffix);
        break;
      } catch (ancestorError) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor) {
          throw ancestorError instanceof Error ? ancestorError : new Error(String(ancestorError));
        }
        suffix.unshift(path.basename(ancestor));
        ancestor = parent;
      }
    }
  }
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new Error(`越权访问被拒绝：路径 "${relativeOrAbsolute}" 超出了工作区范围`);
  }
  return real;
}

/**
 * 进程级探测缓存：`checkDiagramHealth`（health 上报）与 `createDiagramTools`
 * （import 装配决策）每次会话各探一次，两个 spawn 收敛为一个。
 * 含负缓存语义——进程内不重探，运行中途安装的 python 不可见（重启用新进程）。
 */
const pythonProbeCache = new Map<string, Promise<boolean>>();

/** python3 是否可执行（真跑一次 `-c "import sys"`，比猜版本号可靠；结果按进程缓存） */
export function isPythonAvailable(pythonBin = "python3"): Promise<boolean> {
  let probe = pythonProbeCache.get(pythonBin);
  if (probe === undefined) {
    probe = new Promise<boolean>((resolve) => {
      execFile(
        pythonBin,
        ["-c", "import sys"],
        { shell: false, timeout: 5000, windowsHide: true },
        (error) => resolve(!error),
      );
    });
    pythonProbeCache.set(pythonBin, probe);
  }
  return probe;
}

/** 测试用：清空进程内探测缓存（对齐 resetDiagramAssetRootCache 的约定） */
export function resetPythonProbeCache(): void {
  pythonProbeCache.clear();
}

/** 以 JSON 形式运行一个提取脚本，返回解析后的统一 IR */
export async function runExtractScript(options: RunExtractOptions): Promise<unknown> {
  const pythonBin = options.pythonBin ?? "python3";
  const { root } = resolveDiagramAssetRoot();
  const scriptName = EXTRACT_SCRIPTS[options.format];
  const scriptPath = path.join(root, "scripts", scriptName);
  if (!/^[a-z_]+_extract\.py$/.test(scriptName)) {
    throw new Error(`非白名单脚本：${scriptName}`);
  }
  const sourceReal = await assertWithinWorkspace(options.workspaceDir, options.sourcePath);

  // 四种格式的 CLI 契约同族：<script> <source> --json（plantuml 的 --json 为
  // store_true，与 mermaid/drawio/excalidraw 走完全相同的参数形态）
  const args = [scriptPath, sourceReal, "--json"];

  return new Promise<unknown>((resolve, reject) => {
    execFile(
      pythonBin,
      args,
      {
        shell: false,
        encoding: "utf8",
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 8 * 1024 * 1024,
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          // 取消语义不可吞：AbortError 原样透传
          if (error.name === "AbortError") {
            reject(error);
            return;
          }
          const cancelled =
            typeof (error as NodeJS.ErrnoException).code === "string" &&
            (error as NodeJS.ErrnoException).code === "ABORT_ERR";
          if (cancelled) {
            reject(Object.assign(new Error("diagram_import 已被取消"), { name: "AbortError" }));
            return;
          }
          const isSpawnError = (error as NodeJS.ErrnoException).code === "ENOENT";
          if (isSpawnError) {
            reject(new PythonUnavailableError(pythonBin, error));
            return;
          }
          const detail = (stderr || error.message).trim().slice(0, 500);
          reject(new Error(`提取失败（${scriptName}）：${detail}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch {
          reject(
            new Error(
              `提取脚本输出不是合法 JSON（${scriptName}）：${stdout.slice(0, 200)}`,
            ),
          );
        }
      },
    );
  });
}
