import type { LlmTool } from "./ai";
import {
  composeToolInterceptors,
  createTelemetryInterceptor,
  createTimeoutInterceptor,
  type RunId,
  type TelemetrySink,
  type ToolInterceptor,
} from "@ginkgolab/harness-core";
import { toolFailure } from "@ginkgolab/app-sdk";
import { createApprovalGateAspect, type ToolApprovalSlot } from "./toolApproval";

/** 工具上的模式能力标记（结构化字段，由能力包/MCP 适配器/应用声明） */
function readToolMutating(tool: unknown): boolean | undefined {
  const raw = (tool as { mutating?: unknown } | null)?.mutating;
  return typeof raw === "boolean" ? raw : undefined;
}

/** 工具是否自带执行超时（T2：自带超时的工具跳过平台统一超时兜底） */
function readToolHasOwnTimeout(tool: unknown): boolean {
  return (tool as { hasOwnTimeout?: unknown } | null)?.hasOwnTimeout === true;
}

/** plan 档拦截的统一反馈（提示模型走提权路径，而不是硬试） */
function blockedInPlanMode(toolName: string) {
  return {
    isError: true as const,
    error: `【平台只读安全守卫拦截】当前处于 Plan 规划模式（只读），严禁执行修改或执行类工具 [${toolName}]。若任务需要写文件或执行命令，请调用 request_build_permission 工具向用户展示拟修改清单并申请切换至 Build 模式。`,
  };
}

/** 兼容期名字启发式（仅在工具未声明 mutating 时使用） */
function isWriteLikeToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return (
    name.startsWith("write_") ||
    name.startsWith("edit_") ||
    name.startsWith("delete_") ||
    name.startsWith("drop_") ||
    name.startsWith("init_") ||
    name.includes("_init") ||
    name === "bash" ||
    name === "run_command"
  );
}

/**
 * 平台内核模式守卫切面：Plan 档只拦截声明为 mutating 的工具。
 * 判定顺序：声明优先（`mutating === false` 直接放行，`true` 直接拦截）；
 * 未声明时回落名字启发式并上报 TOOL_MUTATING_UNDECLARED，推动能力声明补齐。
 */
function createReadonlyGuardInterceptor(
  mode?: string,
  onUndeclared?: (toolName: string) => void
): ToolInterceptor {
  return async (args, ctx, next) => {
    if (mode !== "plan") return next(args);
    const mutating = ctx.metadata?.mutating;
    if (mutating === true) {
      return blockedInPlanMode(ctx.toolName);
    }
    if (mutating === false) return next(args);
    if (isWriteLikeToolName(ctx.toolName)) {
      onUndeclared?.(ctx.toolName);
      return blockedInPlanMode(ctx.toolName);
    }
    return next(args);
  };
}

/** 工具执行遥测切面与只读守卫包装 */
export function instrumentTools(
  tools: Record<string, LlmTool>,
  ctx: {
    runId: RunId;
    sessionId?: string;
    sourceId?: string;
    telemetry: TelemetrySink;
    mode?: string;
    /**
     * 平台统一工具超时兜底（毫秒；<=0 或缺省 = 不启用）。
     * T2 语义：只对**未声明 hasOwnTimeout 的工具**生效——自带执行超时的工具
     * （run_command / browser / web / diagram / MCP 等）跳过，避免统一上限
     * 小于工具自身超时值把合法长任务误杀。
     */
    toolTimeoutMs?: number;
    /**
     * A1 工具审批门槽位（可选；详设 security-track-a-plan.md §1.4③）。
     * 切面链位 readonly 之后 / safeExecution 之前：plan 档已被只读守卫拦掉的
     * mutating 工具不产生审批卡；槽位未安装时切面直通（一次属性读开销）。
     */
    approvalSlot?: ToolApprovalSlot;
  }
): Record<string, LlmTool> {
  const telemetryAspect = createTelemetryInterceptor(ctx);
  const approvalAspect = ctx.approvalSlot
    ? createApprovalGateAspect(ctx.approvalSlot)
    : undefined;
  const readonlyAspect = createReadonlyGuardInterceptor(ctx.mode, (toolName) => {
    ctx.telemetry.emit({
      type: "warn",
      runId: ctx.runId,
      sessionId: ctx.sessionId,
      code: "TOOL_MUTATING_UNDECLARED",
      detail: toolName,
    });
  });
  // 稳健异常捕获切面：避免未捕获的工具异常导致整个流式生成崩溃
  const safeExecutionAspect: ToolInterceptor = async (args, toolCtx, next) => {
    try {
      return await next(args);
    } catch (err) {
      // 取消语义不可吞：用户中止/超时中断必须继续向上传播，由流式管道按取消处理
      if (err instanceof Error && err.name === "AbortError") throw err;
      const message = err instanceof Error ? err.message : String(err);
      return toolFailure(toolCtx.toolName, `执行出错: ${message}`);
    }
  };
  // 统一超时切面（最内层）：超时抛 ToolTimeoutError → 被 safeExecutionAspect 收成
  // toolFailure（模型可见可自纠，而不是流级报错）
  const timeoutAspect =
    typeof ctx.toolTimeoutMs === "number" && ctx.toolTimeoutMs > 0
      ? createTimeoutInterceptor(ctx.toolTimeoutMs)
      : undefined;
  return composeToolInterceptors(
    tools,
    [
      telemetryAspect,
      readonlyAspect,
      ...(approvalAspect ? [approvalAspect] : []),
      safeExecutionAspect,
      ...(timeoutAspect ? [timeoutAspect] : []),
    ],
    (toolName) => {
      const mutating = readToolMutating(tools[toolName]);
      const metadata: Record<string, unknown> = {};
      if (mutating !== undefined) metadata.mutating = mutating;
      if (readToolHasOwnTimeout(tools[toolName])) metadata.hasOwnTimeout = true;
      return Object.keys(metadata).length > 0 ? { metadata } : {};
    }
  );
}


/** 合并工具集（同名冲突跳过并告警；语义与 datasources 包的 mergeToolSets 一致） */
export function mergeToolSets(
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  sourceId: string
): void {
  for (const [name, t] of Object.entries(incoming)) {
    if (name in target) {
      console.warn(`[llm] 工具名冲突，跳过 ${name}（来自 ${sourceId}）`);
      continue;
    }
    target[name] = t;
  }
}

