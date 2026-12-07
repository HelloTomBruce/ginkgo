/**
 * 沙箱权限档位与「会话档位 → 权限档」的唯一映射。
 *
 * 单独成模块（不含任何 Node 副作用）：prompt 组装等轻量消费方必须能只依赖
 * 这个映射，而不能被拖进 tools.ts 的 child_process 初始化。
 */

/**
 * 权限档位：
 * - "full"：全量工具（缺省）。
 * - "readonly"：只读——仅装配无副作用的工具（read_file / list_dir），
 *   不装配写文件与 shell 执行。工具集即能力边界（不装配而非装配后拒绝）。
 */
export type SandboxPermission = "full" | "readonly";

/**
 * 会话档位 → 沙箱权限档（应用侧唯一映射入口，避免各应用各写一遍三元表达式）。
 * 能力包不感知档位语义，只做这一层机械映射。
 */
export function permissionForMode(mode?: "plan" | "build"): SandboxPermission {
  return mode === "plan" ? "readonly" : "full";
}
