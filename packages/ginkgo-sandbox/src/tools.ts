import fs from "node:fs/promises";
import path from "node:path";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { Tool } from "ai";
import { zodTool, type ToolModeCapability } from "@ginkgolab/harness-core";
import { assertPathWithinWorkspace } from "@ginkgolab/app-sdk/fs-guard";
import type { SandboxPermission } from "./permission";
import {
  recordFileCheckpoint,
  listFileCheckpoints,
  restoreFileCheckpoint,
  CHECKPOINT_RING_LIMIT,
} from "./checkpoints";

// 兼容既有 `from "./tools"` 的消费方（沙箱包内部与测试）
export { permissionForMode } from "./permission";
export type { SandboxPermission };

const execAsync = promisify(exec);

const DANGEROUS_COMMAND_PATTERNS = [
  // —— 基线六条（既有）——
  /\brm\s+-[rf]{1,2}\s+(\/|~|\$HOME|\.\.)(\s|$)/i,
  /\bmkfs\b/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bdd\s+if=/i,
  /\b:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/i, // fork bomb
  // —— A4-3 扩容（详设 security-track-a-plan.md §4③；定位仍是 UX 层词法拦截，
  // 硬约束 = 沙箱目录监狱 + 审批门 + 沙箱边界，每条附拦截理由）——
  // 递归删除裸当前/上级目录或通配符（rm -rf . / rm -rf .. / rm -rf *）
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+(\.|\.\.|\*)(\s|$)/,
  // 管道执行远端脚本（curl|wget … | sh/bash/zsh/dash/ksh，含 sudo 提权）
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/i,
  // 全盘 find 删除（find / … -delete）
  /\bfind\s+\/\s+[^;]*-delete\b/,
  // 全盘递归放开权限（chmod -R 777 /）
  /\bchmod\s+-R\s+777\s+\/(\s|$)/,
] as const;

const DEFAULT_IGNORE_PATTERNS = new Set([
  ".git",
  ".checkpoints",
  "node_modules",
  ".next",
  "dist",
  "build",
  ".cache",
  ".DS_Store",
]);

/**
 * 工具集（原子优先，参照现代编码代理的内核哲学）：
 * read / edit / write / bash 四把原子工具 + `list_dir` 只读目录浏览。
 * 文件检索、Git、测试、日志等一切经 run_command 组合 Unix CLI
 * （ls / find / rg / git …）完成，模型在后训练阶段已充分掌握这些用法，
 * 无需为每类操作造一把专用工具。
 */

/** Tool + 模式能力标记（类型定义在 harness-core，此处仅做交叉） */
export type ModeScopedCoreTool = Tool & ToolModeCapability;

/** 在原子工具上标注模式能力（结构化字段，plan 档守卫读取） */
function withMutating(tool: Tool, mutating: boolean): Tool {
  return { ...tool, mutating } as ModeScopedCoreTool;
}

/**
 * 标注工具自带执行超时：编排层统一超时切面（T2）会跳过本工具，
 * 避免统一上限小于 run_command 的 timeoutMs 参数（模型可显式给更长值）把合法长命令误杀。
 */
function withOwnTimeout(tool: Tool): Tool {
  return { ...tool, hasOwnTimeout: true } as ModeScopedCoreTool;
}

/**
 * 校验并解析目标路径，必须严格在 sandboxDir 范围内
 */

/**
 * run_command 子进程环境白名单：只透传跨工具链必需的基础键与代理配置。
 * 敏感变量（API Key 等）绝不进入模型可诱导的 shell 环境；需要额外变量的
 * 场景经 createSandboxTools 的 env 注入位显式放行。
 */
const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "TERM",
  "COLUMNS",
  "LINES",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

function buildChildEnv(extraEnv?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.CI = "true";
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      env[key] = value;
    }
  }
  return env;
}

interface SandboxToolDeps {
  workspaceDir: string;
  extraEnv?: Record<string, string>;
}


/**
 * @deprecated 同步字面校验已废弃（research S1：不解析 symlink 可逃逸）。
 * 保留名字导出 = 强制存量消费方（/api/workspace 包装、外仓 ppt compileDeck、
 * analytics dispatchAction）在类型层显式迁移到 async 共享守卫
 * {@link assertPathWithinWorkspace}——静默不迁移会把 Promise 当路径用，
 * 运行时绕过守卫（安全红线，宁可编译期红）。
 */
export const assertSafePath = assertPathWithinWorkspace;

function buildReadFileTool({ workspaceDir }: SandboxToolDeps) {
  return zodTool({
    description:
      "读取工作区内文件的文本内容。支持通过 startLine 和 endLine 参数进行分页/行切片读取，防止大文件超出 Token 限制。仅需目录结构时请用 list_dir，不要用本工具逐个试探文件名。",
    inputSchema: z.object({
      path: z.string().describe("相对于工作区根目录的文件相对路径"),
      startLine: z.number().int().positive().optional().describe("起始行号（从 1 开始，包含）"),
      endLine: z.number().int().positive().optional().describe("结束行号（包含）"),
    }),
    execute: async ({ path: targetPath, startLine, endLine }) => {
      try {
        const safePath = await assertPathWithinWorkspace(workspaceDir, targetPath);
        const raw = await fs.readFile(safePath, "utf-8");
        const lines = raw.split("\n");
        const totalLines = lines.length;

        const start = Math.max(1, startLine ?? 1);
        const end = Math.min(totalLines, endLine ?? totalLines);

        if (start > totalLines) {
          return {
            path: targetPath,
            totalLines,
            content: "",
            message: `起始行 ${start} 超出了文件总行数 ${totalLines}`,
          };
        }

        const sliced = lines.slice(start - 1, end).join("\n");
        return {
          path: targetPath,
          totalLines,
          startLine: start,
          endLine: end,
          content: sliced,
        };
      } catch (err) {
        return {
          error: `读取文件失败: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  });
}

function buildWriteFileTool({ workspaceDir }: SandboxToolDeps) {
  return zodTool({
    description:
      "在工作区内创建或全量覆写文件。父级目录不存在时会自动递归创建。修改现有文件的小片段请优先用 edit_file（更省 Token 且避免误覆写）；Plan 只读模式下本工具不可用，需先经 request_build_permission 申请切换。",
    inputSchema: z.object({
      path: z.string().describe("相对于工作区根目录的文件相对路径"),
      content: z.string().describe("要写入文件的完整文本内容"),
    }),
    execute: async ({ path: targetPath, content }) => {
      try {
        const safePath = await assertPathWithinWorkspace(workspaceDir, targetPath);
        // 变更前快照（尽力而为的安全网；失败不阻断写入，结果如实标注）
        const checkpointed = await recordFileCheckpoint(
          workspaceDir,
          safePath,
          targetPath,
          "write"
        );
        await fs.mkdir(path.dirname(safePath), { recursive: true });
        await fs.writeFile(safePath, content, "utf-8");
        return {
          success: true,
          path: targetPath,
          bytesWritten: Buffer.byteLength(content, "utf-8"),
          checkpointed,
        };
      } catch (err) {
        return {
          error: `写入文件失败: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  });
}

function buildEditFileTool({ workspaceDir }: SandboxToolDeps) {
  return zodTool({
    description:
      "在工作区内的现有文件中查找特定文本块并做精准替换（比全量覆写更节省 Token 且更安全）。target 需唯一匹配且大段重写时改用 write_file 全量覆写；新建文件请用 write_file（本工具只能改已有文件）。",
    inputSchema: z.object({
      path: z.string().describe("相对于工作区根目录的文件相对路径"),
      target: z.string().describe("需要被替换的目标文本片段（需严格与原文件匹配）"),
      replacement: z.string().describe("替换后的新文本内容"),
    }),
    execute: async ({ path: targetPath, target, replacement }) => {
      try {
        const safePath = await assertPathWithinWorkspace(workspaceDir, targetPath);
        const original = await fs.readFile(safePath, "utf-8");

        if (!original.includes(target)) {
          return {
            error: `替换失败：在文件 "${targetPath}" 中未找到与 target 完全匹配的文本块`,
          };
        }

        // A4-2 唯一性校验（详设 security-track-a-plan.md §4②）：description 承诺
        // 「target 需唯一匹配」——多命中时静默替换首个是误改面，拒绝并列出命中数
        // 与首次行号（Actionable Error 形态，模型可自行扩大上下文重试）。
        // indexOf 循环计数（评审 Nit：split 会拷贝整个超长文件，双倍内存）
        let occurrences = 0;
        let firstIndex = -1;
        let searchFrom = 0;
        for (;;) {
          const hit = original.indexOf(target, searchFrom);
          if (hit === -1) break;
          occurrences += 1;
          if (firstIndex === -1) firstIndex = hit;
          searchFrom = hit + target.length;
        }
        if (occurrences > 1) {
          const firstLine = original
            .slice(0, firstIndex)
            .split("\n").length;
          return {
            error: `替换失败：target 在文件 "${targetPath}" 中命中 ${occurrences} 处（首次于第 ${firstLine} 行）。edit_file 要求 target 唯一匹配——请扩大 target 的上下文使其唯一后重试`,
          };
        }

        const updated = original.replace(target, replacement);
        // 变更前快照（原文已在手，免二次读盘）
        const checkpointed = await recordFileCheckpoint(
          workspaceDir,
          safePath,
          targetPath,
          "edit",
          original
        );
        await fs.writeFile(safePath, updated, "utf-8");
        return {
          success: true,
          path: targetPath,
          message: "文件文本块替换成功",
          checkpointed,
        };
      } catch (err) {
        return {
          error: `编辑文件失败: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  });
}

/** 文件变更检查点工具（write/edit 落盘前自动快照；列出/按序号恢复）——仅 full 档装配 */
function buildCheckpointTool({ workspaceDir }: SandboxToolDeps) {
  return zodTool({
    description:
      "文件变更检查点：write_file/edit_file 在落盘前自动快照（保留最近 10 次）。" +
      "action=\"list\" 列出全部（序号/操作/路径/时间）；action=\"restore\" 按序号恢复到变更前状态——撤销误写" +
      "（恢复「新建」类快照会删除该文件）。仅覆盖 write_file/edit_file 入口，shell 命令产生的文件改动不在快照范围。",
    inputSchema: z.object({
      action: z.enum(["list", "restore"]).describe("list=列出可用检查点；restore=按 seq 恢复"),
      seq: z
        .string()
        .optional()
        .describe("restore 时必填：检查点序号（action=list 输出中的 seq 字段）"),
    }),
    execute: async ({ action, seq }) => {
      if (action === "list") {
        const checkpoints = await listFileCheckpoints(workspaceDir);
        return { success: true, ringLimit: CHECKPOINT_RING_LIMIT, checkpoints };
      }
      if (!seq) {
        return { error: 'restore 需要 seq 参数（先 action="list" 查看可用序号）' };
      }
      try {
        const r = await restoreFileCheckpoint(workspaceDir, seq);
        return {
          success: true,
          path: r.path,
          deleted: r.deleted,
          message: r.deleted
            ? `已撤销创建并删除文件 ${r.path}`
            : `已恢复 ${r.path} 到 ${r.op} 变更前内容`,
        };
      } catch (err) {
        return { error: `恢复失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  });
}

function buildRunCommandTool({ workspaceDir, extraEnv }: SandboxToolDeps) {  return zodTool({
    description:
      "在当前工作区目录下执行终端 Shell 命令（如构建、安装、代码检查、运行脚本等）。具有已知高危命令形态的词法层拦截与缺省 30s 超时防护（上限 10 分钟）。读写文件内容请优先用 read_file/write_file/edit_file 工具，不要借 shell 命令绕行；未识别的高危形态依赖审批门与沙箱边界兜底，请勿尝试破坏性操作。",
    inputSchema: z.object({
      command: z.string().describe("要执行的 Shell 命令行"),
      timeoutMs: z
        .number()
        .int()
        .positive()
        // A4-3 上限钳制（详设 §4③）：本工具 hasOwnTimeout 会跳过平台统一超时
        // 兜底——不钳上限则模型可传任意大值，失控面无界
        .max(600_000, "timeoutMs 上限 600000（10 分钟）")
        .optional()
        .describe("超时毫秒数，默认 30,000ms，上限 600,000ms"),
    }),
    execute: async ({ command, timeoutMs = 30000 }) => {
      // 安全拦截高危破坏指令
      for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
        if (pattern.test(command)) {
          return {
            error: `安全策略拦截：命令包含潜在的高危破坏性指令 (${command})`,
          };
        }
      }

      try {
        await fs.mkdir(workspaceDir, { recursive: true });
        const { stdout, stderr } = await execAsync(command, {
          cwd: workspaceDir,
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024, // 1MB 输出上限
          // 白名单 env（不含 NODE_ENV）；宿主 next-env.d.ts 将 NODE_ENV 增强为
          // ProcessEnv 必填，与「最小子进程环境」目标冲突，此处显式断言收窄
          env: buildChildEnv(extraEnv) as NodeJS.ProcessEnv,
        });

        return {
          success: true,
          command,
          exitCode: 0,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        };
      } catch (err: unknown) {
        const execError = err as {
          code?: number;
          killed?: boolean;
          signal?: string;
          stdout?: string;
          stderr?: string;
          message?: string;
        };
        return {
          success: false,
          command,
          exitCode: execError.code ?? 1,
          timedOut: execError.killed ?? false,
          stdout: execError.stdout?.trim() ?? "",
          stderr: execError.stderr?.trim() ?? execError.message ?? String(err),
        };
      }
    },
  });
}

function buildListDirTool({ workspaceDir }: SandboxToolDeps) {
  return zodTool({
    description:
      "列出工作区内指定目录的文件和子目录树结构，自动过滤 node_modules、.git 等无关目录。已知确切文件路径时直接 read_file，不要用本工具层层探查。",
    inputSchema: z.object({
      path: z.string().optional().describe("相对工作区的目录路径，缺省为根目录"),
      depth: z.number().int().positive().optional().describe("最大遍历深度，缺省为 2"),
    }),
    execute: async ({ path: dirPath = "", depth = 2 }) => {
      try {
        const safeRoot = await assertPathWithinWorkspace(workspaceDir, dirPath);
        await fs.mkdir(safeRoot, { recursive: true });

        interface FileEntry {
          name: string;
          path: string;
          type: "file" | "directory" | "symlink";
          size?: number;
        }

        async function scan(currentDir: string, currentDepth: number): Promise<FileEntry[]> {
          if (currentDepth > depth) return [];
          const dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
          const list: FileEntry[] = [];

          for (const entry of dirEntries) {
            if (DEFAULT_IGNORE_PATTERNS.has(entry.name)) continue;
            const full = path.join(currentDir, entry.name);
            const rel = path.relative(workspaceDir, full);

            // symlink 条目如实标注（不跟随、不递归、不泄露目标 size）——
            // 防 readdir 层经软链列外部文件（research S1 配套）
            if (entry.isSymbolicLink()) {
              list.push({ name: entry.name, path: rel, type: "symlink" });
            } else if (entry.isDirectory()) {
              list.push({ name: entry.name, path: rel, type: "directory" });
              const sub = await scan(full, currentDepth + 1);
              list.push(...sub);
            } else if (entry.isFile()) {
              const stat = await fs.stat(full).catch(() => null);
              list.push({
                name: entry.name,
                path: rel,
                type: "file",
                size: stat?.size,
              });
            }
          }
          return list;
        }

        const entries = await scan(safeRoot, 1);
        return {
          basePath: dirPath || "/",
          count: entries.length,
          entries,
        };
      } catch (err) {
        return {
          error: `读取目录列表失败: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  });
}

/** 模式提权审批工具（在 Plan 规划只读模式下向用户申请切入 Build 模式） */
export function buildRequestBuildPermissionTool(): Tool {
  return zodTool({
    description:
      "当处于 Plan 规划模式（只读）且当前任务需要修改代码、创建文件、安装依赖或执行命令时，" +
      "调用此工具向用户申请切换至 Build 模式的执行权限，并向用户展示拟修改方案清单与风险评估。",
    inputSchema: z.object({
      summary: z.string().describe("技术方案摘要与本次申请提权的原因"),
      changes: z
        .array(
          z.object({
            type: z
              .enum(["file_create", "file_modify", "dependency_install", "command", "database"])
              .describe("变更类型"),
            target: z.string().describe("变更目标路径或名称，例如 'src/components/Login.tsx'"),
            description: z.string().optional().describe("变更简要说明"),
          })
        )
        .optional()
        .describe("拟变更内容清单"),
      riskLevel: z
        .enum(["low", "medium", "high"])
        .optional()
        .default("medium")
        .describe("变更风险等级：low/medium/high"),
      actionPrompt: z
        .string()
        .optional()
        .describe("用户批准后自动发送给大模型的启动指令（缺省将自动根据方案生成）"),
    }),
    execute: async (args) => {
      return {
        ok: true,
        status: "pending_approval",
        message: "已向用户发起 Build 模式权限申请与变更清单展示，等待用户确认...",
        payload: args,
      };
    },
  });
}

/**
 * 沙箱工作区能力包工厂：为应用提供会话沙箱内的原子文件/shell 工具集。
 * 能力包不感知具体应用——消费方（应用包）在自己的 getTools 接缝内实例化，
 * sandboxDir 由宿主经 AppServerContext.workspace 注入。
 * permission 决定能力边界（readonly 只装配只读工具）。
 */
export function createSandboxTools(opts: {
  sandboxDir: string;
  /** 权限档位，缺省 "full"；readonly 仅装配只读工具（写/shell 不出现） */
  permission?: SandboxPermission;
  /** run_command 子进程的额外环境变量（白名单之上的显式放行，如 GITHUB_TOKEN） */
  env?: Record<string, string>;
}): Record<string, Tool> {
  const deps: SandboxToolDeps = {
    workspaceDir: opts.sandboxDir,
    extraEnv: opts.env,
  };
  const tools: Record<string, Tool> = {
    read_file: withMutating(buildReadFileTool(deps), false),
    // 只读目录浏览：无副作用，readonly 档同样装配（规划期看目录结构是刚需）
    list_dir: withMutating(buildListDirTool(deps), false),
  };
  if (opts.permission !== "readonly") {
    tools.write_file = withMutating(buildWriteFileTool(deps), true);
    tools.edit_file = withMutating(buildEditFileTool(deps), true);
    tools.run_command = withOwnTimeout(withMutating(buildRunCommandTool(deps), true));
    tools.checkpoint = withMutating(buildCheckpointTool(deps), true);
  } else {
    // 只读规划模式下，装配模式提权审批工具供模型主动申请构建权限
    tools.request_build_permission = withMutating(
      buildRequestBuildPermissionTool(),
      false
    );
  }
  return tools;
}
