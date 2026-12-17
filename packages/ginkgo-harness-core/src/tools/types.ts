import type { RunId } from "../telemetry/telemetry";

/**
 * 工具的模式能力声明（HcTool 上的可选结构化标记，由编排层读取）：
 * - plan 档只允许 `mutating !== true` 的工具执行；
 * - 未声明时编排层回落到「工具名启发式」并打遥测，直至声明补齐。
 * 沙箱/数据源与 MCP 适配器是主要声明方；应用自有工具按需标注。
 */
export interface ToolModeCapability {
  /** 是否产生副作用（写文件 / 改数据 / 执行命令 / 外部写） */
  mutating?: boolean;
  /**
   * 工具是否自带执行超时（如 sandbox.run_command 的 timeoutMs、browser 的 dsh timeout、
   * web fetch/search 的 AbortSignal.timeout、MCP callTool 的 timeoutMs）。
   *
   * 编排层统一超时切面（createTimeoutInterceptor）读取本标记：`true` 时跳过本工具，
   * 避免统一切面的上限小于工具自带的超时值把合法长任务误杀（T2 语义）。
   * 未声明 = 无自带超时，纳入统一兜底。
   */
  hasOwnTimeout?: boolean;
}

export interface ToolExecutionContext {
  toolName: string;
  callId?: string;
  runId?: RunId;
  sessionId?: string;
  sourceId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * 工具拦截器切面函数契约（洋葱模型）：
 * args: 工具入参
 * ctx: 执行上下文元数据
 * next: 调用后续拦截器或原生 execute
 */
export type ToolInterceptor = (
  args: unknown,
  ctx: ToolExecutionContext,
  next: (modifiedArgs?: unknown) => Promise<unknown>
) => Promise<unknown>;
