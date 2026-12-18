/**
 * POST 运行时出口挂载（WS-11 应用层出口）——自 handler.ts 物理迁出
 * （docs/package-structure-remediation-plan.md P2-⑦）。
 */
import { type SessionStreamHub, type CostLedger } from "@ginkgolab/harness-core";
import type { AnalyzeHandler } from "./contracts";

export function attachRuntimeExports(
  post: ((req: Request) => Promise<Response>) & Partial<AnalyzeHandler>,
  deps: { streamHub: SessionStreamHub; costLedger: CostLedger | undefined }
): AnalyzeHandler {
  const { streamHub, costLedger } = deps;
  const handler = post as AnalyzeHandler;
  handler.isSessionRunning = (sessionId: string, tenantId?: string) =>
    streamHub.hasRunningTask(sessionId, tenantId);
  handler.abortSession = (sessionId: string, tenantId?: string) =>
    streamHub.abortTask(sessionId, "user", tenantId);
  handler.streamHub = streamHub;
  // WS-11 应用层出口：GET /api/usage 经此读取台账（未启用时为 undefined）
  handler.costLedger = costLedger;
  return handler;
}
