import { analyzePOST, collectRunningIds } from "@/lib/chat/analyzeRuntime";

/**
 * 薄壳：编排装配在 @/lib/chat/analyzeRuntime（宿主组合根胶水，与 /api/metrics、
 * /api/usage 共享同一 handler 实例）。本文件只剩路由导出与会话探针 GET。
 */
export const POST = analyzePOST;
export { collectRunningIds };

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const sessionIdsParam = searchParams.get("sessionIds");
  if (sessionIdsParam !== null) {
    const ids = sessionIdsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);
    const runningIds = await collectRunningIds(ids, (id) =>
      POST.isSessionRunning(id)
    );
    return Response.json({ runningIds });
  }
  const sessionId = searchParams.get("sessionId");
  if (!sessionId) {
    return Response.json({ running: false });
  }
  // hasTask：任务存在（含 running 与终态保留 30s 的 completed/error）。
  // 客户端脱钩切换期间任务可能在后台跑完——此时 running=false 但仍有未落盘内容，
  // 探测须按 hasTask 触发重连重放收尾，否则尾巴内容随 30s 清理永久丢失
  const [running, hasTask] = await Promise.all([
    POST.isSessionRunning(sessionId),
    POST.streamHub.hasTask(sessionId),
  ]);
  return Response.json({ running, hasTask });
}
