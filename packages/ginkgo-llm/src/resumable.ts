import type { RunId } from "@ginkgolab/harness-core";
import type { SessionContextStore } from "./contracts";

/** 可续跑的非正常终态（写入 resumable；正常终态写 null 清除） */
export const RESUMABLE_TERMINATIONS = new Set([
  "budget_exhausted",
  "step_limit_reached",
  "aborted",
  "mid_stream_failure",
]);

export interface ResumableWriterOptions {
  sessions?: SessionContextStore;
  sessionId?: string;
  runId: RunId;
}

/**
 * 断点续跑标记写入器（宿主读写）：非正常终态写入 `{ runId, reason, at }`，
 * 正常终态写 null 清除；未注入会话通道/会话 id 时退化为 no-op。
 *
 * 归属终态语义：由收尾阶段在判定 termination 后调用，不再由装配阶段持有。
 */
export function createResumableWriter(
  opts: ResumableWriterOptions
): (termination: string, status: string) => void {
  const { sessions, sessionId, runId } = opts;
  return (termination: string, status: string): void => {
    if (!sessions || !sessionId) return;
    const resumable =
      RESUMABLE_TERMINATIONS.has(termination) && status !== "completed"
        ? { runId, reason: termination, at: new Date().toISOString() }
        : null;
    void sessions.updateContext(sessionId, { resumable }).catch(() => {});
  };
}
