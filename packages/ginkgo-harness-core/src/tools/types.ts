import type { RunId } from "../telemetry/telemetry";

/**
 * 工具的模式能力声明（CoreTool 上的可选结构化标记，由编排层读取）：
 * - plan 档只允许 `mutating !== true` 的工具执行；
 * - 未声明时编排层回落到「工具名启发式」并打遥测，直至声明补齐。
 * 沙箱/数据源与 MCP 适配器是主要声明方；应用自有工具按需标注。
 */
export interface ToolModeCapability {
  /** 是否产生副作用（写文件 / 改数据 / 执行命令 / 外部写） */
  mutating?: boolean;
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
