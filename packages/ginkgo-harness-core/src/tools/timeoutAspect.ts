import type { ToolInterceptor } from "./types";

export class ToolTimeoutError extends Error {
  constructor(public readonly toolName: string, public readonly timeoutMs: number) {
    super(
      `Tool "${toolName}" timed out after ${timeoutMs}ms` +
        `（工具执行超时，已停止等待；底层操作可能仍在后台执行）。` +
        `请缩小范围、改用其他工具或如实收尾，不要用相同参数原样重试。`
    );
    this.name = "ToolTimeoutError";
  }
}

/**
 * 工具执行单次调用硬超时拦截器：
 * 超过指定毫秒数未返回则中断并抛出 ToolTimeoutError，防止单个工具永久挂起。
 *
 * T2 语义：工具若在上下文中声明 `metadata.hasOwnTimeout === true`（自带执行超时），
 * 本切面直接放行——切面是**无自带超时工具的兜底**，不应与工具自身超时打架。
 */
export function createTimeoutInterceptor(timeoutMs: number): ToolInterceptor {
  if (timeoutMs <= 0) {
    return async (args, _ctx, next) => next(args);
  }

  return async (args, ctx, next) => {
    if (ctx.metadata?.hasOwnTimeout === true) {
      return next(args);
    }
    let timer: NodeJS.Timeout | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ToolTimeoutError(ctx.toolName, timeoutMs));
      }, timeoutMs);
    });

    try {
      return await Promise.race([next(args), timeoutPromise]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  };
}
