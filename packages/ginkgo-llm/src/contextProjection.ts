/**
 * 上下文治理投影（WS-12 请求级 tokenizer + 上下文压缩）——自 handler.ts 物理迁出
 * （docs/package-structure-remediation-plan.md P2-⑦）。
 * WS-9 控制者裁决：客户端 contextWindow hint 仅对主模型生效；fallback 模型只用
 * 查表值（hint 传 undefined），切换时在模型链循环内对本模型重解析并重算投影。
 */
import { generateText, type LlmLanguageModel, type LlmMessage } from "./ai";
import {
  computeBudget,
  estimateTextTokens,
  projectMessages,
  resolveContextWindow,
  trimAfterSummaryCut,
  SUMMARY_MAX_TOKENS,
} from "./context";
import type { RunId, TelemetrySink } from "@ginkgolab/harness-core";
import type { AnalyzeHandlerOptions, SessionContextStore } from "./contracts";

/** WS-12 请求级 tokenizer 解析（注入优先；tiktoken env 动态加载） */
export async function resolveRequestTokenizer(
  injected: { encode(text: string): number } | undefined,
  model: string,
  configPath: string
): Promise<{ encode(text: string): number } | undefined> {
  if (injected) return injected;
  if (process.env.LLM_TOKENIZER !== "tiktoken") return undefined;
  const { createTiktokenEstimator, resolveEncodingForModel } = await import(
    "@ginkgolab/harness-core"
  );
  const encoding = resolveEncodingForModel(model, configPath);
  return createTiktokenEstimator(encoding);
}

export function createContextProjector(deps: {
  opts: Pick<AnalyzeHandlerOptions, "tokenizer" | "tokenizerConfigPath">;
  modelCatalog: Parameters<typeof resolveContextWindow>[2];
  maxOutputTokens: number;
  model: string;
  sessionCtx:
    | { lastPromptTokens?: number; summary?: string; summaryUptoMessageId?: string }
    | null
    | undefined;
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
  sessions?: SessionContextStore;
  clientSessionId?: string;
  clientAppId?: string;
  buildSummaryPrompt: NonNullable<
    AnalyzeHandlerOptions["summaryPromptBuilder"]
  >;
  systemFinal: string;
  messages: unknown[];
}): (
  modelName: string,
  hint: Parameters<typeof resolveContextWindow>[1],
  summaryModel: LlmLanguageModel
) => Promise<{ system: string; messages: LlmMessage[] }> {
  const {
    opts, modelCatalog, maxOutputTokens, model, sessionCtx, telemetry, runId,
    sessionIdForEvents, sessions, clientSessionId, clientAppId,
    buildSummaryPrompt, systemFinal, messages,
  } = deps;
  // ========== 上下文治理（投影式压缩，设计见 context.ts） ==========
  // sessionCtx 已在上方提前读取(投影锚点)
  /**
   * 按当前模型解析上下文窗口并重算投影预算。WS-9 控制者裁决：客户端 contextWindow
   * hint 仅对主模型生效；fallback 模型只用查表值（hint 传 undefined），
   * 切换时在模型链循环内对本模型重解析并重算投影。
   */
  const projectForModel = async (
    modelName: string,
    hint: unknown,
    summaryModel: LlmLanguageModel
  ): Promise<{ system: string; messages: LlmMessage[] }> => {
    const contextWindow = resolveContextWindow(modelName, hint, modelCatalog);
    const budget = computeBudget(contextWindow, maxOutputTokens);
    const projection = projectMessages({
      messages: messages as LlmMessage[],
      budget,
      anchorTokens: sessionCtx?.lastPromptTokens,
      systemTokens: estimateTextTokens(systemFinal),
      tokenizer: await resolveRequestTokenizer(
        opts.tokenizer,
        model,
        opts.tokenizerConfigPath ??
          `${process.cwd()}/config/model-tokenizer.json`
      ),
    });

    let systemOut = systemFinal;
    let messagesOut = projection.messages;
    if (projection.summarizeUpToIndex >= 0) {
      const covered = projection.messages.slice(
        0,
        projection.summarizeUpToIndex + 1
      );
      const lastCovered = covered[covered.length - 1] as
        | { id?: unknown }
        | undefined;
      // 游标优先用消息 id；LlmMessage 无 id 时退化为下标标记（单调递增语义）
      const marker =
        typeof lastCovered?.id === "string"
          ? (lastCovered.id as string)
          : `index:${projection.summarizeUpToIndex}`;
      let summary =
        sessionCtx?.summaryUptoMessageId === marker
          ? sessionCtx.summary
          : undefined;
      if (!summary) {
        try {
          const generated = await generateText({
            model: summaryModel,
            maxOutputTokens: SUMMARY_MAX_TOKENS,
            temperature: 0,
            messages: [
              {
                role: "user",
                content: buildSummaryPrompt({
                  covered,
                  previousSummary: sessionCtx?.summary,
                  appId: clientAppId,
                }),
              },
            ],
          });
          summary = generated.text.trim();
          if (summary && sessions && typeof clientSessionId === "string") {
            await sessions
              .updateContext(clientSessionId, {
                summary,
                summaryUptoMessageId: marker,
              })
              .catch(() => {});
          }
        } catch (err) {
          // 摘要失败不阻塞分析：退化为 pruning 投影（模型端溢出由压缩恢复语义兜底）
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "SUMMARY_FAILED",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (summary) {
        systemOut = `${systemFinal}\n\n## 此前会话摘要\n${summary}`;
        messagesOut = trimAfterSummaryCut(
          projection.messages.slice(projection.summarizeUpToIndex + 1)
        );
      }
    }
    if (projection.pruned || projection.summarizeUpToIndex >= 0) {
      telemetry.emit({
        type: "context_projection",
        runId,
        sessionId: sessionIdForEvents,
        estimated: projection.estimatedPromptTokens,
        triggerAt: budget.triggerAt,
        pruned: projection.prunedCount,
        summarized: projection.summarizeUpToIndex >= 0,
      });
    }
    return { system: systemOut, messages: messagesOut };
  };
  return projectForModel;
}
