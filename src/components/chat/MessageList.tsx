"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ViewModelMessage } from "@/lib/uiMessage";
import type {
  AppMessageExtensions,
  AppToolRendererSpec,
  AppToolApprovalRule,
  RendererAction,
} from "@ginkgolab/app-sdk";
import { PLAN_CONFIRM_ACTION_TYPE } from "@ginkgolab/app-sdk";
import { usePlanConfirmPatterns } from "@/lib/chat/planConfirmPatterns";
import { ToolInvocationCard } from "./ToolInvocationCard";
import { ArrowDown, ArrowUp, Loader2, Sparkles, Printer, Star, GitFork, RotateCcw, Square, Play, Brain, ListOrdered, X, Pin, CheckCircle2, AlertTriangle } from "lucide-react";
import { HumanInputCard, type HumanInputRequestedAnnotation } from "./HumanInputCard";
import { useLaterUserFlags } from "./useLaterUserFlags";
import { UiSpecRenderer } from "@ginkgolab/components";
import {
  dedupeContentBlocks,
  type ContentBlock,
  type ToolInvocationState,
} from "./contentBlocks";

// 供既有引用方继续从 MessageList 导入（类型已下沉至 contentBlocks）
export type { ToolInvocationState } from "./contentBlocks";
import { Hint } from "@ginkgolab/components/ui/hint";
import { Skeleton } from "@ginkgolab/components/ui/skeleton";
import { MarkdownContent } from "./MarkdownContent";
import { extractUiSpec } from "@/lib/extractUiSpec";
import { useLocale } from "@/i18n";
import { captureDashboardQueries } from "@ginkgolab/components/dashboard-capture";
import { toast } from "@/lib/toast";
import type { FavoriteDashboardInput, FavoriteResult } from "@/hooks/useDashboards";

export interface FinopsCostAnnotation {
  type: "finops_cost";
  model?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
  durationMs: number;
  [key: string]: unknown;
}

export interface ModelFallbackAnnotation {
  type: "model_fallback";
  from: string;
  to: string;
  reason: string;
  [key: string]: unknown;
}

function extractFinopsAnnotation(annotations?: unknown[]): FinopsCostAnnotation | undefined {
  if (!Array.isArray(annotations)) return undefined;
  for (const a of annotations) {
    if (typeof a === "object" && a !== null && "type" in a && (a as { type: unknown }).type === "finops_cost") {
      return a as FinopsCostAnnotation;
    }
  }
  return undefined;
}

function extractHumanInputAnnotation(annotations?: unknown[]): HumanInputRequestedAnnotation | undefined {
  if (!Array.isArray(annotations)) return undefined;
  for (const a of annotations) {
    if (typeof a === "object" && a !== null && "type" in a && (a as { type: unknown }).type === "human_input_requested") {
      return a as HumanInputRequestedAnnotation;
    }
  }
  return undefined;
}

function extractFallbackAnnotation(annotations?: unknown[]): ModelFallbackAnnotation | undefined {
  if (!Array.isArray(annotations)) return undefined;
  for (const a of annotations) {
    if (typeof a === "object" && a !== null && "type" in a && (a as { type: unknown }).type === "model_fallback") {
      return a as ModelFallbackAnnotation;
    }
  }
  return undefined;
}

interface UIPart {
  type: string;
  text?: string;
  toolInvocation?: ToolInvocationState;
  reasoning?: string;
  [key: string]: unknown;
}

interface MessageItemProps {
  msg: ViewModelMessage;
  isStreaming: boolean;
  /** 当前会话启用源（工具调用归因展示）；memo 靠引用稳定，由父层 useMemo 供给 */
  activeSources?: { id: string; name: string }[];
  onRendererAction: (action: RendererAction) => void;
  /** 打印导出：目标消息标记与触发回调（见 MessageList 打印状态机） */
  isPrintTarget?: boolean;
  onPrintDashboard?: (id: string) => void;
  /** 看板工具条标题与导出能力（能力注入：由当前应用声明） */
  dashboardTitle?: string;
  dashboardExportEnabled?: boolean;
  /** 应用声明的看板组件库（应用看板扩展点：未声明时关闭看板提取与渲染） */
  dashboardLibrary?: unknown;
  /** 围栏块流式状态条文案（应用经 AppClientContract.streamingHint 声明） */
  streamingHint?: string;
  /** 此消息之后是否存在用户轮次（HITL 卡生命周期判定：用户推进即挂起失效） */
  hasLaterUserMessage?: boolean;
  /** 消息区扩展声明（规划确认/终态兜底/过渡文案），宿主零应用语义渲染 */
  messageExtensions?: AppMessageExtensions;
  /** 工具调用渲染器配置映射（应用声明注入） */
  toolRenderers?: AppToolRendererSpec[];
  /** 人机协同审批规则列表（应用声明注入） */
  approvalRules?: AppToolApprovalRule[];
  /** 看板收藏：该消息是否已收藏（按 origin.messageId 判定）与收藏触发 */
  isFavorited?: boolean;
  isFavoritePending?: boolean;
  onFavoriteDashboard?: (messageId: string) => void;
  /** 画布钉选：是否已钉选至右侧协同画布及触发回调 */
  isPinned?: boolean;
  onPinDashboard?: (messageId: string, dsl: string, title?: string) => void;
  /** 会话操作：从该消息分叉新会话；回滚到该用户消息重问（仅 user 消息展示） */
  onForkMessage?: (messageId: string) => void;
  onRewindMessage?: (messageId: string) => void;
}


/**
 * 深度思考过程展示器：
 * - 流式思考中（active）自动展开，伴随脉冲呼吸灯、光标动画与实时自动平滑滚动；
 * - 思考完成后默认收起为精简状态，支持用户自由展开/折叠查验完整推理链；
 * - 若用户主动点击切换折叠状态，优先遵从用户的手动选择。
 * - 流式期间只渲染尾部窗口：推理模型的思考可达数万字符，whitespace-pre-wrap
 *   长块每帧全量重排（配合 autoScroll 的 scrollHeight 强制同步布局）会卡死主线程；
 *   尾部窗口把每帧重排成本限在常量级，完成后回源全文（默认收起，展开可查）
 */
/** 流式思考中的尾部渲染窗口（字符数） */
const STREAMING_TAIL_CHARS = 3000;

const ReasoningViewer = React.memo(function ReasoningViewer({
  reasoning,
  isStreaming,
  isLast,
  defaultOpen = false,
}: {
  reasoning: string;
  isStreaming: boolean;
  isLast: boolean;
  defaultOpen?: boolean;
}) {
  const { t } = useLocale();
  const isActivelyThinking = isStreaming && isLast;
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  const isOpen = userToggled !== null ? userToggled : (isActivelyThinking || defaultOpen);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);

  // 尾部窗口：仅流式思考中生效；完成后恢复全文（思考块默认收起，全文展开可查）
  const tailTruncated =
    isActivelyThinking && reasoning.length > STREAMING_TAIL_CHARS;
  const displayReasoning = tailTruncated
    ? reasoning.slice(-STREAMING_TAIL_CHARS)
    : reasoning;

  useEffect(() => {
    if (isActivelyThinking && contentRef.current) {
      if (scrollRafRef.current === null) {
        scrollRafRef.current = requestAnimationFrame(() => {
          if (contentRef.current) {
            contentRef.current.scrollTop = contentRef.current.scrollHeight;
          }
          scrollRafRef.current = null;
        });
      }
    }
  }, [reasoning, isActivelyThinking]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  return (
    <details
      open={isOpen}
      onToggle={(e) => {
        setUserToggled((e.target as HTMLDetailsElement).open);
      }}
      className={`no-print text-xs rounded-xl border transition-all ${
        isActivelyThinking
          ? "bg-surface-sunken border-border-strong shadow-2xs"
          : "bg-surface-sunken/60 border-border"
      }`}
    >
      <summary className="cursor-pointer font-medium select-none flex items-center justify-between px-3 py-2 text-foreground-subtle hover:text-foreground-strong">
        <div className="flex items-center gap-2">
          <Brain
            className={`w-3.5 h-3.5 transition-colors ${
              isActivelyThinking
                ? "text-foreground-strong"
                : "text-foreground-faint"
            }`}
          />
          <span className={isActivelyThinking ? "text-foreground-strong font-medium" : ""}>
            {isActivelyThinking ? t("chat.reasoning.active") : t("chat.reasoning.title")}
          </span>
        </div>
        <div>
          {isActivelyThinking ? (
            <span className="animate-sheen text-2xs bg-surface-raised text-foreground-subtle border border-gold-border/60 px-2 py-0.5 rounded font-sans font-medium flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-gold-solid animate-pulse" />
              {t("chat.reasoning.thinking")}
            </span>
          ) : (
            <span className="text-2xs bg-surface-subtle text-foreground-faint px-1.5 py-0.5 rounded font-sans">
              {t("chat.reasoning.done")}
            </span>
          )}
        </div>
      </summary>
      <div
        ref={contentRef}
        className="px-3 pb-3 pt-1 border-t border-border/50 max-h-72 overflow-y-auto font-mono text-11 leading-relaxed text-foreground-subtle"
      >
        <div className="whitespace-pre-wrap opacity-90 break-words">
          {tailTruncated && (
            <div className="text-foreground-faint italic" data-testid="reasoning-tail-note">
              {t("chat.reasoning.tailNote")}
            </div>
          )}
          {displayReasoning}
          {isActivelyThinking && (
            <span className="stream-caret ml-0.5 align-middle" />
          )}
        </div>
      </div>
    </details>
  );
});

/** 控制面工具（编排层协议，非业务操作）：不出现在用户可见的工具时间线 */
const CONTROL_PLANE_TOOLS = new Set(["finish_task"]);

/**
 * 可见块末位标记重算：隐藏的控制面工具 part（finish_task 等）不产生可见块，
 * 若沿原始 parts 下标判 isLast，正文块会被判成「非末块」→ 流式 caret/思考态消失，
 * 页面在后台仍生成隐藏工具调用时看起来已经停住。
 */
function markLastVisibleBlock(blocks: ContentBlock[]): ContentBlock[] {
  const lastIndex = blocks.length - 1;
  blocks.forEach((block, index) => {
    if (block.type === "text" || block.type === "reasoning") {
      block.isLast = index === lastIndex;
    }
  });
  return blocks;
}

/**
 * 流式 assistant 消息是否尚无任何可见内容：
 * ai@5 的 UI 流先发 start 分块，useChat 会立即物化一条空 assistant 消息（parts=[]）。
 * 若照常渲染就是空白气泡（白框 + 光标），直到首个 reasoning/text 分块抵达。
 * 该阶段应继续展示「AI 正在分析意图…」加载卡，保持与旧版一致的首响应等待体验。
 */
function isEmptyStreamingAssistantMessage(msg: ViewModelMessage): boolean {
  if (msg.role !== "assistant") return false;
  if (msg.content.trim().length > 0) return false;
  const raw = msg as unknown as {
    parts?: unknown[];
    toolInvocations?: unknown[];
  };
  const hasParts = Array.isArray(raw.parts) && raw.parts.length > 0;
  const hasTools = Array.isArray(raw.toolInvocations) && raw.toolInvocations.length > 0;
  return !hasParts && !hasTools;
}

/**
 * 单条消息（memo 化）。流式期间仅最后一条消息的 content/parts 变化，
 * 历史消息跳过重渲染与 ginkgo DSL 的重复 AST 解析。
 */
const MessageItem = React.memo(function MessageItem({
  msg,
  isStreaming,
  activeSources,
  onRendererAction,
  isPrintTarget = false,
  onPrintDashboard,
  dashboardTitle,
  dashboardExportEnabled = false,
  dashboardLibrary,
  streamingHint,
  hasLaterUserMessage,
  messageExtensions,
  toolRenderers,
  approvalRules,
  isFavorited = false,
  isFavoritePending = false,
  onFavoriteDashboard,
  isPinned = false,
  onPinDashboard,
  onForkMessage,
  onRewindMessage,
}: MessageItemProps) {
  const { t } = useLocale();
  // planConfirm patterns（输出语言轴，评审 R1）：经 useSyncExternalStore 订阅
  // i18n 双轴——UI locale / outputLocale 任一切换都触发本组件重渲染并重新解析，
  // 修「渲染期读 localStorage 不响应」的静默失效
  const planPatterns = usePlanConfirmPatterns(messageExtensions?.planConfirm);
  const rawContent = msg.content;
  const rawMsg = msg as unknown as {
    parts?: UIPart[];
    toolInvocations?: ToolInvocationState[];
  };
  const parts = rawMsg.parts;
  const toolInvocations = rawMsg.toolInvocations;

  // 从消息 annotations 中提取 FinOps 耗时/成本与模型降级信息
  const finopsAnnotation = useMemo(() => {
    return extractFinopsAnnotation(msg.annotations as unknown[]);
  }, [msg.annotations]);

  const fallbackAnnotation = useMemo(() => {
    return extractFallbackAnnotation(msg.annotations as unknown[]);
  }, [msg.annotations]);

  const hitlAnnotation = useMemo(() => {
    return extractHumanInputAnnotation(msg.annotations as unknown[]);
  }, [msg.annotations]);

  // 平台终态载荷（data-ginkgo task_finish）：用于截断/续写引导（纯顺序扫描，成本 O(n)）
  const taskFinishAnnotation = (() => {
    const annotations = msg.annotations as unknown[] | undefined;
    if (!Array.isArray(annotations)) return undefined;
    for (let i = annotations.length - 1; i >= 0; i -= 1) {
      const a = annotations[i] as { type?: unknown; status?: unknown; termination?: unknown } | null;
      if (a && typeof a === "object" && a.type === "task_finish") {
        return {
          status: typeof a.status === "string" ? a.status : undefined,
          termination: typeof a.termination === "string" ? a.termination : undefined,
        };
      }
    }
    return undefined;
  })();
  /** 非用户主动中止的截断才展示「达到上限」引导（aborted 是用户停止，不打扰） */
  const taskTruncated =
    taskFinishAnnotation?.status === "truncated" &&
    taskFinishAnnotation.termination !== "aborted";

  // 流式末尾仍在输出隐藏的控制面工具（finish_task 等）：消息区没有任何可见变化，
  // 需要给一个明确的「仍在处理」指示，否则页面看起来已停住而后台其实在跑。
  const trailingControlPlaneActivity = (() => {
    if (!isStreaming) return false;
    const list = Array.isArray(parts) ? parts : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const p = list[i] as { type?: string; toolInvocation?: { toolName?: string } } | null;
      if (!p) continue;
      if (p.type === "step-start") continue;
      if (p.type === "tool-invocation" && p.toolInvocation?.toolName) {
        return CONTROL_PLANE_TOOLS.has(p.toolInvocation.toolName);
      }
      return false;
    }
    return false;
  })();

  // 将消息解析为按真实执行顺序排列的内容块（文本/工具/思考）
  const blocks = useMemo<ContentBlock[]>(() => {
    // 控制面工具（编排层协议，非业务操作）：不出现在用户可见的工具时间线。
    // finishSummary 等数据层消费仍走 rawMsg.toolInvocations，不受此渲染过滤影响。
    const supportsDashboard = Boolean(dashboardLibrary);

    // 1. 若存在 AI SDK 的 parts 数组，按真实执行流构建交错分块
    if (Array.isArray(parts) && parts.length > 0) {
      const result: ContentBlock[] = [];
      let currentTools: ToolInvocationState[] = [];
      let currentToolsKey = "";

      const flushTools = () => {
        if (currentTools.length > 0) {
          result.push({
            type: "tools",
            id: currentToolsKey,
            tools: currentTools,
          });
          currentTools = [];
          currentToolsKey = "";
        }
      };

      parts.forEach((part, idx) => {
        if (part.type === "tool-invocation" && part.toolInvocation) {
          if (CONTROL_PLANE_TOOLS.has(part.toolInvocation.toolName)) {
            return;
          }
          if (currentTools.length === 0) {
            currentToolsKey = `tools-${result.length}-${part.toolInvocation.toolCallId || idx}`;
          }
          currentTools.push(part.toolInvocation);
        } else {
          flushTools();
          if (part.type === "text" && typeof part.text === "string") {
            const { textPart, uiSpecPart, isClosed } = supportsDashboard
              ? extractUiSpec(part.text)
              : { textPart: part.text, uiSpecPart: "", isClosed: true };
            result.push({
              type: "text",
              id: `text-${idx}`,
              textPart,
              uiSpecPart,
              isClosed,
              isLast: idx === parts.length - 1,
            });
          } else if (part.type === "reasoning" && typeof part.reasoning === "string") {
            result.push({
              type: "reasoning",
              id: `reasoning-${idx}`,
              reasoning: part.reasoning,
              isLast: idx === parts.length - 1,
            });
          }
        }
      });
      flushTools();

      // ===== 消息内冗余去重与防御（纯函数，见 contentBlocks.ts）：避免单条回复渲染两套一模一样的报告与看板 =====
      return markLastVisibleBlock(dedupeContentBlocks(result));
    }

    // 2. 兜底回退：兼容无 parts 消息（历史会话或非流式消息）
    const { textPart, uiSpecPart, isClosed } = supportsDashboard
      ? extractUiSpec(rawContent)
      : { textPart: rawContent, uiSpecPart: "", isClosed: true };
    const result: ContentBlock[] = [];
    const visibleTools = toolInvocations?.filter(
      (inv) => !CONTROL_PLANE_TOOLS.has(inv.toolName)
    );
    if (visibleTools && visibleTools.length > 0) {
      result.push({
        type: "tools",
        id: "fallback-tools",
        tools: visibleTools,
      });
    }
    if (textPart || uiSpecPart || !toolInvocations || toolInvocations.length === 0) {
      result.push({
        type: "text",
        id: "fallback-text",
        textPart,
        uiSpecPart,
        isClosed,
        isLast: true,
      });
    }
    return markLastVisibleBlock(result);
  }, [rawContent, parts, toolInvocations, dashboardLibrary]);

  if (msg.role === "user") {
    // 图片附件缩略图（引用 URL 指向 /api/workspace 只读投影；上传白名单保证仅位图）
    const userAttachments = (
      (msg as unknown as {
        experimental_attachments?: { name?: string; url?: string }[];
      }).experimental_attachments ?? []
    ).filter(
      (attachment): attachment is { name?: string; url: string } =>
        typeof attachment?.url === "string" && attachment.url.length > 0
    );
    return (
      <div
        id={`message-${msg.id}`}
        data-message-id={msg.id}
        className={`print-message flex flex-col items-end${
          isPrintTarget ? " print-target" : ""
        }`}
      >
        <div className="ml-auto w-fit max-w-[65%] rounded-2xl p-3.5 text-sm bg-surface-raised text-foreground border border-border-subtle rounded-br-xs shadow-2xs animate-surface-appear">
          {msg.content ? (
            <div className="leading-relaxed whitespace-pre-wrap">{msg.content}</div>
          ) : null}
          {userAttachments.length > 0 ? (
            <div className={`flex items-center gap-2 flex-wrap ${msg.content ? "mt-2" : ""}`}>
              {userAttachments.map((attachment, index) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={`${msg.id}-attachment-${index}`}
                  src={
                    // <img> 需要字节流：引用 URL 是 JSON 只读投影，raw=true 走服务端位图分支
                    attachment.url.startsWith("/api/workspace?")
                      ? `${attachment.url}&raw=true`
                      : attachment.url
                  }
                  alt={attachment.name || t("chat.attachmentAlt", { index: index + 1 })}
                  title={attachment.name}
                  loading="lazy"
                  className="h-20 w-20 rounded-lg border border-border-subtle object-cover"
                />
              ))}
            </div>
          ) : null}
        </div>

        {(onForkMessage || onRewindMessage) && msg.id !== "welcome" && (
          <div className="no-print mt-1 flex items-center gap-2 text-2xs text-foreground-faint justify-end">
            {onForkMessage && (
              <button
                type="button"
                onClick={() => onForkMessage(msg.id)}
                disabled={isStreaming}
                aria-label={t("chat.forkAria", { id: msg.id })}
                title={t("chat.forkHint")}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:text-brand-fg hover:bg-brand-soft disabled:opacity-40 disabled:pointer-events-none transition-colors"
              >
                <GitFork className="w-3 h-3" />
                <span>{t("chat.fork")}</span>
              </button>
            )}
            {onRewindMessage && (
              <button
                type="button"
                onClick={() => onRewindMessage(msg.id)}
                disabled={isStreaming}
                aria-label={t("chat.rewindAria", { id: msg.id })}
                title={t("chat.rewindHint")}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:text-warning-fg hover:bg-warning-soft disabled:opacity-40 disabled:pointer-events-none transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{t("chat.rewind")}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const lastBlock = blocks[blocks.length - 1];
  const isWaitingAfterTools =
    isStreaming &&
    Boolean(
      (lastBlock?.type === "tools" &&
        lastBlock.tools.length > 0 &&
        lastBlock.tools.every((inv) => inv.state === "result")) ||
        (lastBlock?.type === "text" &&
          !lastBlock.textPart.trim() &&
          !lastBlock.uiSpecPart &&
          blocks.length > 1 &&
          blocks[blocks.length - 2]?.type === "tools")
    );

  const finishTaskTool = toolInvocations?.find(
    (inv) => inv.toolName === "finish_task"
  );
  const finishSummary =
    finishTaskTool &&
    typeof finishTaskTool.args === "object" &&
    finishTaskTool.args &&
    "summary" in finishTaskTool.args
      ? String(finishTaskTool.args.summary)
      : undefined;

  const hasMainContent = blocks.some(
    (b) =>
      b.type === "text" &&
      (Boolean(b.textPart && b.textPart.trim()) || Boolean(b.uiSpecPart))
  );
  const hasGinkgoPart = blocks.some(
    (b) => b.type === "text" && Boolean(b.uiSpecPart)
  );

  return (
    <div
      id={`message-${msg.id}`}
      data-message-id={msg.id}
      className={`print-message flex flex-col items-start${
        isPrintTarget ? " print-target" : ""
      }`}
    >
      <div className="max-w-4xl rounded-2xl p-4 text-sm bg-card border border-border text-foreground-strong rounded-bl-xs w-full shadow-xs space-y-3.5">
        {blocks.map((block) => {
          if (block.type === "tools") {
            // 默认展开语义与 ReasoningViewer 对齐：非流式、末块、无主体内容时
            // 自动展开末块最后一张工具卡的详情（用户显式切换后以其为准）
            const isLastBlock = block.id === blocks[blocks.length - 1]?.id;
            return (
              <div key={block.id} className="no-print space-y-2">
                {block.tools.map((tool, idx: number) => (
                  <ToolInvocationCard
                    key={`${tool.toolCallId || "tool"}-${idx}`}
                    defaultOpen={
                      !isStreaming && !hasMainContent && isLastBlock && idx === block.tools.length - 1
                    }
                    tool={tool}
                    toolRenderers={toolRenderers}
                    approvalRules={approvalRules}
                    activeSources={activeSources}
                    onRendererAction={onRendererAction}
                  />
                ))}
              </div>
            );
          }

          if (block.type === "reasoning") {
            const shouldDefaultOpen = !isStreaming && block.isLast && !hasMainContent;
            return (
              <ReasoningViewer
                key={block.id}
                reasoning={block.reasoning}
                isStreaming={isStreaming}
                isLast={block.isLast}
                defaultOpen={shouldDefaultOpen}
              />
            );
          }

          // text block
          const hasText = Boolean(block.textPart && block.textPart.trim());
          if (!hasText && !block.uiSpecPart && !(isStreaming && block.isLast)) {
            return null;
          }

          return (
            <React.Fragment key={block.id}>
              {hasText ? (
                <div className="no-print leading-relaxed">
                  <MarkdownContent
                    content={isStreaming && block.isLast ? block.textPart.trimStart() : block.textPart.trim()}
                    isStreaming={isStreaming && block.isLast}
                  />
                  {isStreaming && block.isLast && !block.uiSpecPart && !trailingControlPlaneActivity && (
                    <span className="stream-caret ml-1 align-middle" />
                  )}
                </div>
              ) : isStreaming && block.isLast && !block.uiSpecPart && !isWaitingAfterTools && !trailingControlPlaneActivity ? (
                <div className="no-print leading-relaxed">
                  <span className="stream-caret" />
                </div>
              ) : null}

              {/* 规划确认兜底（应用声明 messageExtensions.planConfirm）：模型输出文字规划但遗漏
                  PlanReviewCard DSL 时渲染确认按钮。patterns 属输出语言轴：在匹配点按当前
                  输出语言实时解析（patternsByOutputLocale 覆盖 → patterns 回落） */}
              {!block.uiSpecPart && !isStreaming && block.isLast &&
                messageExtensions?.planConfirm &&
                planPatterns.some((p) => rawContent.includes(p)) && (
                <div className="no-print mt-3 pt-3 border-t border-border flex items-center justify-between">
                  <span className="text-xs text-foreground-subtle">
                    {t("chat.planConfirmHint")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onRendererAction({
                        prompt: messageExtensions.planConfirm!.actionPrompt,
                        type: PLAN_CONFIRM_ACTION_TYPE,
                      })
                    }
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-foreground text-background hover:bg-foreground-strong transition-colors shadow-2xs cursor-pointer select-none"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{messageExtensions.planConfirm.label}</span>
                  </button>
                </div>
              )}

              {/* 流式渐进式渲染 UiSpec Lang 界面 */}
              {block.uiSpecPart && (
                <div className="mt-5 space-y-4">
                  <div className="no-print flex items-center justify-between text-xs font-semibold text-foreground-faint uppercase tracking-wider">
                      <div className="flex items-center gap-2">
                      <Sparkles className="w-3.5 h-3.5 text-brand-fg" />
                      <span>{dashboardTitle ?? t("dashboard.fallbackTitle")}</span>
                      {isStreaming && block.isLast ? (
                        <span className="text-2xs text-brand-fg font-normal lowercase flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-brand-solid animate-ping"></span>
                          streaming...
                        </span>
                      ) : !isStreaming && block.isClosed === false ? (
                        <span className="text-2xs bg-warning-soft text-warning-fg-strong px-1.5 py-0.5 rounded font-normal">
                          {t("chat.truncatedBadge")}
                        </span>
                      ) : (
                        <span className="text-2xs bg-success-soft text-success-fg px-1.5 py-0.5 rounded font-normal">
                          {t("chat.readyBadge")}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5">
                      {onPinDashboard && (
                        <Hint label={isPinned ? t("chat.pinnedHint") : t("chat.pinHint")}>
                          <button
                            type="button"
                            onClick={() => onPinDashboard(msg.id, block.uiSpecPart)}
                            disabled={isStreaming}
                            aria-label={isPinned ? t("chat.pinnedAria", { id: msg.id }) : t("chat.pinAria", { id: msg.id })}
                            className={`flex items-center gap-1 text-2xs normal-case tracking-normal px-1.5 py-0.5 rounded transition-colors disabled:opacity-40 disabled:pointer-events-none ${
                              isPinned
                                ? "text-brand-fg bg-brand-soft font-medium"
                                : "text-foreground-faint hover:text-brand-fg hover:bg-brand-soft"
                            }`}
                          >
                            <Pin className={`w-3 h-3 ${isPinned ? "fill-current" : ""}`} />
                            <span>{isPinned ? t("chat.pinned") : t("chat.pin")}</span>
                          </button>
                        </Hint>
                      )}
                      {onFavoriteDashboard && (
                        <button
                          type="button"
                          onClick={() => onFavoriteDashboard(msg.id)}
                          disabled={isStreaming || isFavoritePending}
                          aria-label={
                            isFavorited
                              ? t("chat.favoritedAria")
                              : t("chat.favoriteAria", { id: msg.id })
                          }
                          title={
                            isFavorited
                              ? t("chat.favoritedTitle")
                              : t("chat.favoriteTitle")
                          }
                          className={`flex items-center gap-1 text-2xs normal-case tracking-normal px-1.5 py-0.5 rounded transition-colors disabled:opacity-40 disabled:pointer-events-none ${
                            isFavorited
                              ? "text-warning-fg hover:bg-warning-soft"
                              : "text-foreground-faint hover:text-warning-fg hover:bg-warning-soft"
                          }`}
                        >
                          {isFavoritePending ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Star
                              className={`w-3 h-3 ${isFavorited ? "fill-current" : ""}`}
                            />
                          )}
                          <span>{isFavorited ? t("chat.favorited") : t("chat.favorite")}</span>
                        </button>
                      )}
                      {dashboardExportEnabled && (
                        <Hint label={t("chat.exportPdfHint")}>
                          <button
                            type="button"
                            onClick={() => onPrintDashboard?.(msg.id)}
                            disabled={isStreaming}
                            aria-label={t("chat.exportPdfAria", { id: msg.id })}
                            className="flex items-center gap-1 text-2xs normal-case tracking-normal text-foreground-faint hover:text-brand-fg px-1.5 py-0.5 rounded hover:bg-brand-soft disabled:opacity-40 disabled:pointer-events-none transition-colors"
                          >
                            <Printer className="w-3 h-3" />
                            <span>{t("chat.exportPdf")}</span>
                          </button>
                        </Hint>
                      )}
                    </div>
                  </div>

                  <UiSpecRenderer
                    content={block.uiSpecPart}
                    isStreaming={isStreaming && block.isLast}
                    onAction={onRendererAction}
                    library={dashboardLibrary}
                    streamingLabel={streamingHint}
                  />

                  {/* 截断兜底引导：由于达到 Token 长度限制中途截断时，提示用户并提供一键续写按钮 */}
                  {!isStreaming && block.isClosed === false && (
                    <div className="no-print mt-2 p-3 rounded-xl border border-warning-border bg-warning-soft/30 space-y-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-warning-fg-strong">
                        <AlertTriangle className="w-4 h-4 text-warning-fg shrink-0" />
                        <span>{t("chat.truncatedTitle")}</span>
                      </div>
                      <div className="text-xs text-foreground-subtle leading-relaxed">
                        {t("chat.truncatedDesc")}
                      </div>
                      <div className="pt-1 flex items-center justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            onRendererAction({
                              prompt: t("chat.truncatedResumePrompt"),
                            })
                          }
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-foreground text-background hover:bg-foreground-strong transition-colors shadow-2xs cursor-pointer select-none"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>{t("chat.resumeDashboard")}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}

        {/* 任务级截断兜底：没有看板代码时也必须有可见的截断状态与续写入口
            （此前截断提示只挂在看板 fence 内，纯文本截断完全不可见） */}
        {!isStreaming && !hasGinkgoPart && taskTruncated && (
            <div
              data-testid="task-truncated-banner"
              className="no-print mt-3 p-3.5 rounded-xl border border-warning-border bg-warning-soft/30 space-y-2"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-warning-fg-strong">
                <AlertTriangle className="w-4 h-4 text-warning-fg shrink-0" />
                <span>{t("chat.taskTruncatedTitle")}</span>
              </div>
              <div className="text-xs text-foreground-subtle leading-relaxed">
                {t("chat.taskTruncatedDesc")}
              </div>
              <div className="pt-1 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() =>
                    onRendererAction({ prompt: t("chat.taskTruncatedResumePrompt") })
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-foreground text-background hover:bg-foreground-strong transition-colors shadow-2xs cursor-pointer select-none"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{t("chat.taskTruncatedResume")}</span>
                </button>
              </div>
            </div>
          )}

        {/* 终态闭环兜底（应用声明 messageExtensions.completion）：finish_task 已执行但无看板代码时，
            渲染总结与一键生成按钮；未声明的应用 finish_task 总结直接以消息文本交付 */}
        {messageExtensions?.completion && !hasGinkgoPart && !isStreaming && finishSummary && (
          <div className="no-print mt-3 p-3.5 rounded-xl border border-success-border bg-success-soft/30 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-success-fg">
              <CheckCircle2 className="w-4 h-4 text-success-fg shrink-0" />
              <span>{messageExtensions.completion.title}</span>
            </div>
            <div className="text-xs text-foreground-subtle leading-relaxed">
              {finishSummary}
            </div>
            <div className="pt-2 flex items-center justify-between border-t border-success-border/40">
              <span className="text-11 text-foreground-faint">
                {t("chat.completionHint")}
              </span>
              <button
                type="button"
                onClick={() => onRendererAction({ prompt: messageExtensions.completion!.actionPrompt })}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-foreground text-background hover:bg-foreground-strong transition-colors shadow-2xs cursor-pointer select-none"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{messageExtensions.completion.buttonLabel}</span>
              </button>
            </div>
          </div>
        )}

        {/* 流式末尾在刷隐藏的控制面工具调用：明确告知仍在处理，避免页面像停住 */}
        {isStreaming && trailingControlPlaneActivity && (
          <div
            data-testid="control-plane-activity"
            className="flex items-center gap-2 text-xs text-foreground-subtle py-1 font-medium animate-pulse"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-fg" />
            <span>{t("chat.working")}</span>
          </div>
        )}

        {/* 如果工具刚执行完，模型正在构思下一段文本/看板（过渡文案由应用声明，缺省中性） */}
        {isWaitingAfterTools && (
          <div className="flex items-center gap-2 text-xs text-foreground-subtle py-1 font-medium animate-pulse">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-fg" />
            <span>
              {messageExtensions?.toolSettledHint ?? t("chat.toolSettledHint")}
            </span>
          </div>
        )}

        {/* HITL 人工输入请求卡片：两态渲染见 HumanInputCard（自 MessageList 抽出） */}
        {hitlAnnotation && (
          <HumanInputCard annotation={hitlAnnotation} closed={hasLaterUserMessage ?? false} />
        )}

        {/* 模型降级提示徽标 */}
        {fallbackAnnotation && (
          <div
            data-testid="model-fallback-badge"
            className="no-print mt-2 flex items-center gap-2 p-2.5 rounded-xl bg-warning-soft text-warning-fg-strong border border-warning-border text-xs"
          >
            <AlertTriangle className="w-4 h-4 text-warning-fg shrink-0" />
            <div className="leading-relaxed">
              {t("chat.fallback.from")} <span className="font-mono font-medium">{fallbackAnnotation.from}</span> {t("chat.fallback.reason", { reason: fallbackAnnotation.reason })} <span className="font-mono font-medium">{fallbackAnnotation.to}</span> {t("chat.fallback.suffix")}
            </div>
          </div>
        )}
      </div>

      {/* 会话操作与 FinOps 消耗指标行 */}
      <div className="no-print mt-1.5 flex items-center justify-between text-2xs text-foreground-faint w-full max-w-4xl px-1">
        <div className="flex items-center gap-2">
          {onForkMessage && msg.id !== "welcome" && (
            <button
              type="button"
              onClick={() => onForkMessage(msg.id)}
              disabled={isStreaming}
              aria-label={t("chat.forkAria", { id: msg.id })}
              title={t("chat.forkHint")}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:text-brand-fg hover:bg-brand-soft disabled:opacity-40 disabled:pointer-events-none transition-colors"
            >
              <GitFork className="w-3 h-3" />
              <span>{t("chat.fork")}</span>
            </button>
          )}
        </div>

        {finopsAnnotation && (
          <div
            data-testid="finops-cost-badge"
            className="flex items-center gap-1.5 font-mono text-2xs text-foreground-faint select-none ml-auto"
            title={t("chat.finops.title", {
              total: finopsAnnotation.totalTokens.toLocaleString(),
              prompt: finopsAnnotation.promptTokens.toLocaleString(),
              completion: finopsAnnotation.completionTokens.toLocaleString(),
              duration: (finopsAnnotation.durationMs / 1000).toFixed(1),
              model: finopsAnnotation.model || t("chat.finops.defaultModel"),
            })}
          >
            <span>⚡ {(finopsAnnotation.durationMs / 1000).toFixed(1)}s</span>
            <span>·</span>
            <span>{finopsAnnotation.totalTokens.toLocaleString()} tokens</span>
            {typeof finopsAnnotation.costUsd === "number" && (
              <>
                <span>·</span>
                <span className="text-foreground-subtle font-medium">
                  ${finopsAnnotation.costUsd < 0.0001 && finopsAnnotation.costUsd > 0
                    ? finopsAnnotation.costUsd.toExponential(2)
                    : finopsAnnotation.costUsd.toFixed(4)}
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

interface MessageListProps {
  sessionId?: string;
  messages: ViewModelMessage[];
  /** useChat 状态：submitted | streaming | ready | error */
  status: string;
  error: Error | undefined;
  /** 当前会话启用的数据源（加载提示与工具归因），由父层 useMemo 供给 */
  activeSources?: { id: string; name: string }[];
  onRendererAction: (action: RendererAction) => void;
  onReload: () => void;
  /** 看板收藏：已收藏消息 id 集合（按收藏记录 origin.messageId 判定） */
  favoritedMessageIds?: Set<string>;
  /** 收藏回调：MessageList 组装 dsl/prompt/sourceNames/origin.messageId，sessionId 由上层补齐 */
  onFavoriteDashboard?: (
    input: FavoriteDashboardInput
  ) => Promise<FavoriteResult>;
  /** 画布钉选：当前钉选的消息 ID 与钉选回调 */
  pinnedMessageId?: string | null;
  onPinDashboard?: (messageId: string, dsl: string, title?: string) => void;
  /** 看板工具条标题（能力注入：由当前应用声明，缺省「动态看板」） */
  dashboardTitle?: string;
  /** 看板导出 PDF 能力开关（能力注入：未开启时不渲染导出按钮） */
  dashboardExportEnabled?: boolean;
  /** 应用声明的看板组件库（应用看板扩展点：未声明时关闭看板提取与渲染） */
  dashboardLibrary?: unknown;
  /** 围栏块流式状态条文案（应用经 AppClientContract.streamingHint 声明） */
  streamingHint?: string;
  /** 此消息之后是否存在用户轮次（HITL 卡生命周期判定：用户推进即挂起失效） */
  hasLaterUserMessage?: boolean;
  /** 消息区扩展声明（规划确认/终态兜底/过渡文案），宿主零应用语义渲染 */
  messageExtensions?: AppMessageExtensions;
  /** 工具调用渲染器配置映射（应用声明注入） */
  toolRenderers?: AppToolRendererSpec[];
  /** 人机协同审批规则列表（应用声明注入） */
  approvalRules?: AppToolApprovalRule[];
  /** 会话操作：从某条消息分叉新会话；回滚到某条用户消息重问 */
  onForkMessage?: (messageId: string) => void;
  onRewindMessage?: (messageId: string) => void;
  /** 中止/暂停当前生成 */
  onStop?: () => void;
  /**
   * 空态插槽：没有任何消息时渲染（宿主欢迎屏）。
   * 组件本身零应用语义——欢迎语/推荐项由宿主组合层供给，见 WelcomeScreen。
   */
  emptyState?: React.ReactNode;
}

/** 距顶/底多远以内视为「已在顶/底」（阈值像素） */
const SCROLL_EDGE_THRESHOLD = 120;

export function MessageList({
  sessionId,
  messages,
  status,
  error,
  activeSources,
  onRendererAction,
  onReload,
  favoritedMessageIds,
  onFavoriteDashboard,
  pinnedMessageId,
  onPinDashboard,
  dashboardTitle,
  dashboardExportEnabled,
  dashboardLibrary,
  streamingHint,
  messageExtensions,
  toolRenderers,
  approvalRules,
  onForkMessage,
  onRewindMessage,
  onStop,
  emptyState,
}: MessageListProps) {
  const { t } = useLocale();
  // isLoading 与 status 同源，内部派生避免双重传参
  const isLoading = status === "submitted" || status === "streaming";

  // HITL 卡生命周期判定：O(n) 反向累积（此前 map 内 slice().some() 是 O(n²)）
  const laterUserFlags = useLaterUserFlags(messages);

  // 快捷滚动与导航：右侧悬浮 DSH 风格「回到顶部 / 消息提问跳转 / 回到底部」
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atTop, setAtTop] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const [showNavigator, setShowNavigator] = useState(false);
  const [dismissedError, setDismissedError] = useState<Error | null>(null);
  const isErrorDismissed = error ? dismissedError === error : false;
  const navigatorMenuRef = useRef<HTMLDivElement>(null);

  const friendlyErrorMsg = useMemo(() => {
    if (!error) return "";
    const msg = error.message || String(error);
    if (!msg || msg === "An error occurred." || msg.includes("Failed to fetch")) {
      return t("chat.errorGeneric");
    }
    return msg;
  }, [error, t]);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtTop(el.scrollTop <= SCROLL_EDGE_THRESHOLD);
    setAtBottom(distanceFromBottom <= SCROLL_EDGE_THRESHOLD);
  }, []);

  // 挂载后校准一次（恢复历史长会话时初始位置可能不在底部）
  useEffect(() => {
    updateScrollState();
  }, [updateScrollState]);

  const scrollToEdge = useCallback((top: number, behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top, behavior });
    } else {
      el.scrollTop = top;
    }
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (el) scrollToEdge(el.scrollHeight, behavior);
  }, [scrollToEdge]);

  const hasMessages = messages.length > 0;
  // 会话加载后（组件挂载、会话切换或消息初次加载），自动滚动到最下面
  useEffect(() => {
    if (!hasMessages) return;
    // 首次即刻滚到底部
    scrollToBottom("auto");
    // 延后微调（等待 Markdown 与 UiSpec 卡片计算高度）
    const raf = requestAnimationFrame(() => {
      scrollToBottom("auto");
      updateScrollState();
    });
    const timer = setTimeout(() => {
      scrollToBottom("smooth");
      updateScrollState();
    }, 120);

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [sessionId, hasMessages, scrollToBottom, updateScrollState]);

  // 提取用户提问列表，供 DSH 风格消息快捷跳转使用
  const userMessages = useMemo(() => {
    return messages
      .map((m, idx) => ({ ...m, originalIndex: idx }))
      .filter((m) => m.role === "user");
  }, [messages]);

  // 点击外部关闭快捷跳转菜单
  useEffect(() => {
    if (!showNavigator) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        navigatorMenuRef.current &&
        !navigatorMenuRef.current.contains(e.target as Node)
      ) {
        setShowNavigator(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showNavigator]);

  // 跳转到指定提问消息，并平滑聚焦 + 短暂高亮提示
  const handleJumpToMessage = useCallback((msgId: string) => {
    const el = document.getElementById(`message-${msgId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.classList.add("ring-2", "ring-brand-solid", "transition-all");
      setTimeout(() => {
        el.classList.remove("ring-2", "ring-brand-solid");
      }, 1500);
    }
    setShowNavigator(false);
  }, []);

  // 1. 发送消息后（消息数量增加或进入 loading 态）：自动平滑滚动到最下方
  const prevMessagesLengthRef = useRef(messages.length);
  useEffect(() => {
    if (messages.length > prevMessagesLengthRef.current || isLoading) {
      requestAnimationFrame(() => {
        scrollToBottom("smooth");
      });
    }
    prevMessagesLengthRef.current = messages.length;
  }, [messages.length, isLoading, scrollToBottom]);

  // 2. 流式传输中（助手消息内容增量变化）：若用户原本就在底部，保持跟随滚动到最下方（RAF 帧级节流，防主线程抢占）
  const lastMessage = messages[messages.length - 1];
  const lastContent = lastMessage?.content;
  const streamingScrollRafRef = useRef<number | null>(null);
  useEffect(() => {
    if (status === "streaming" && atBottom) {
      if (streamingScrollRafRef.current === null) {
        streamingScrollRafRef.current = requestAnimationFrame(() => {
          scrollToBottom("auto");
          streamingScrollRafRef.current = null;
        });
      }
    }
  }, [lastContent, status, atBottom, scrollToBottom]);

  useEffect(() => {
    return () => {
      if (streamingScrollRafRef.current !== null) {
        cancelAnimationFrame(streamingScrollRafRef.current);
        streamingScrollRafRef.current = null;
      }
    };
  }, []);

  /**
   * 看板打印状态机：标记目标消息 → body 加 print-mode → 下一帧 window.print()
   * （等 React 渲染出 print-target）→ afterprint（含取消）清理标记还原页面。
   */
  const [printTargetId, setPrintTargetId] = useState<string | null>(null);

  const handlePrintDashboard = useCallback((id: string) => {
    setPrintTargetId(id);
  }, []);

  /**
   * 看板收藏：按消息组装收藏载荷（dsl 提取自消息内容；prompt 取该消息之前
   * 最近一条用户提问；sourceNames 归档当前启用源名称；origin.messageId 用于
   * 重复收藏覆盖判定）。活看板生成期捕获（P2-A）：从该消息自身的 execute 轮
   * 工具调用记录提取「被看板组件直接引用的取数查询」，随载荷入服务端看板库；
   * 捕获失败或无直取数组件时静默降级为纯快照收藏。结果 toast：新收藏/覆盖
   * 更新/失败（含 413 等服务端错误）。
   */
  const [pendingFavoriteId, setPendingFavoriteId] = useState<string | null>(null);

  const handleFavoriteDashboard = useCallback(
    async (msgId: string) => {
      if (!onFavoriteDashboard || !dashboardLibrary) return;
      const idx = messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      const { uiSpecPart } = extractUiSpec(messages[idx].content);
      if (!uiSpecPart) return;

      // 向前找最近一条用户提问作为「重新分析」种子
      let prompt: string | undefined;
      for (let i = idx - 1; i >= 0; i--) {
        if (messages[i].role === "user") {
          prompt = messages[i].content;
          break;
        }
      }

      // SAFETY: 同 MessageItem——ViewModelMessage 契约（v5 归一化后 parts 含 tool-invocation / text），
      // 仅做可选读取；若 toolInvocations 为空但存在 parts，从 parts 中归集工具调用；捕获引擎内部吞错，绝不阻塞收藏主流程
      const rawTargetMsg = messages[idx] as unknown as {
        toolInvocations?: ToolInvocationState[];
        parts?: UIPart[];
      };
      let toolInvocations = rawTargetMsg.toolInvocations || [];
      if (toolInvocations.length === 0 && Array.isArray(rawTargetMsg.parts)) {
        toolInvocations = rawTargetMsg.parts
          .filter(
            (p): p is { type: "tool-invocation"; toolInvocation: ToolInvocationState } =>
              p.type === "tool-invocation" && !!p.toolInvocation
          )
          .map((p) => p.toolInvocation);
      }
      const capture = captureDashboardQueries(
        uiSpecPart,
        toolInvocations,
        activeSources ?? []
      );

      const wasFavorited = favoritedMessageIds?.has(msgId) ?? false;
      setPendingFavoriteId(msgId);
      try {
        const res = await onFavoriteDashboard({
          dsl: uiSpecPart,
          prompt,
          sourceNames: activeSources?.map((s) => s.name),
          origin: { messageId: msgId },
          // 空捕获不携带字段（服务端视为未提供；重复收藏时也无需清空——
          // 旧记录若已有捕获，同消息重跑 execute 后捕获会整体覆盖）
          ...(capture.queries.length > 0
            ? {
                queries: capture.queries,
                bindings: capture.bindings,
                ...(capture.transforms
                  ? { transforms: capture.transforms }
                  : {}),
              }
            : {}),
        });
        if (res.ok) {
          toast(wasFavorited ? t("chat.toast.favoriteUpdated") : t("chat.toast.favorited"), "success");
        } else {
          toast(res.error || t("chat.toast.favoriteFailed"), "error");
        }
      } finally {
        setPendingFavoriteId(null);
      }
    },
    [messages, onFavoriteDashboard, favoritedMessageIds, activeSources, dashboardLibrary, t]
  );

  useEffect(() => {
    if (!printTargetId) return;
    document.body.classList.add("print-mode");
    const restore = () => {
      document.body.classList.remove("print-mode");
      setPrintTargetId(null);
    };
    window.addEventListener("afterprint", restore);
    const raf = requestAnimationFrame(() => window.print());
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("afterprint", restore);
      document.body.classList.remove("print-mode");
    };
  }, [printTargetId]);

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollRef}
        onScroll={updateScrollState}
        data-scroll-container=""
        className="h-full overflow-y-auto p-6 space-y-6"
      >
      {messages.length === 0 && emptyState ? (
        <div className="flex min-h-full items-center justify-center">
          {emptyState}
        </div>
      ) : null}

      {messages.map((msg, index) => {
        // 空流式 assistant 消息由下方加载卡占位，不渲染空白气泡
        if (
          isLoading &&
          index === messages.length - 1 &&
          isEmptyStreamingAssistantMessage(msg)
        ) {
          return null;
        }
        return (
        <MessageItem
          key={msg.id || `msg-${index}`}
          msg={msg}
          isStreaming={index === messages.length - 1 && status === "streaming"}
          activeSources={activeSources}
          onRendererAction={onRendererAction}
          isPrintTarget={printTargetId === msg.id}
          onPrintDashboard={handlePrintDashboard}
          isFavorited={favoritedMessageIds?.has(msg.id) ?? false}
          isFavoritePending={pendingFavoriteId === msg.id}
          isPinned={pinnedMessageId === msg.id}
          onPinDashboard={onPinDashboard}
          dashboardTitle={dashboardTitle}
          dashboardExportEnabled={dashboardExportEnabled}
          dashboardLibrary={dashboardLibrary}
          streamingHint={streamingHint}
          hasLaterUserMessage={laterUserFlags[index]}
          messageExtensions={messageExtensions}
          toolRenderers={toolRenderers}
          approvalRules={approvalRules}
          onFavoriteDashboard={
            onFavoriteDashboard ? handleFavoriteDashboard : undefined
          }
          onForkMessage={onForkMessage}
          onRewindMessage={onRewindMessage}
        />
        );
      })}

      {/* 当用户刚发出消息，大模型尚在准备第一阶段响应时的全局 Thinking Loading 卡片
          （含 ai@5 已物化但尚无可见 part 的空 assistant 消息阶段） */}
      {isLoading &&
        (messages[messages.length - 1]?.role === "user" ||
          isEmptyStreamingAssistantMessage(messages[messages.length - 1] ?? {
            id: "",
            role: "assistant",
            content: "",
          })) && (
        <div className="flex flex-col items-start">
          <div className="max-w-4xl rounded-2xl p-4 text-sm bg-card border border-border text-foreground-strong rounded-bl-xs w-full shadow-xs space-y-3">
            <div className="flex items-center justify-between text-xs text-brand-fg font-medium">
              <div className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-brand-fg" />
                <span>
                  {activeSources && activeSources.length > 0
                    ? t("chat.analyzingWithSources", {
                        sources: activeSources.map((s) => s.name).join(" / "),
                      })
                    : t("chat.analyzing")}
                </span>
              </div>
              {onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-danger-soft hover:bg-danger-soft-hover text-danger-fg border border-danger-border transition-colors cursor-pointer select-none"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>{t("chat.stopResponse")}</span>
                </button>
              )}
            </div>
            <div className="space-y-2 pt-1">
              <Skeleton className="h-3 rounded-full w-3/4" />
              <Skeleton className="h-3 rounded-full w-1/2" />
            </div>
          </div>
        </div>
      )}

      {error && !isErrorDismissed && (
        <div className="p-3.5 bg-danger-soft border border-danger-border rounded-xl text-xs text-danger-fg-strong flex items-start gap-3 shadow-xs">
          <span className="font-semibold shrink-0">{t("chat.errorBadge")}</span>
          <span className="flex-1 leading-relaxed">{friendlyErrorMsg}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={onReload}
              className="px-2.5 py-1 bg-danger-soft-strong hover:bg-danger-soft-hover rounded text-danger-fg-strong font-medium transition-colors cursor-pointer"
            >
              {t("common.retry")}
            </button>
            <button
              onClick={() => setDismissedError(error)}
              className="p-1 hover:bg-danger-soft-hover rounded text-danger-fg-strong transition-colors cursor-pointer"
              title={t("chat.dismissErrorTitle")}
              aria-label={t("toaster.dismiss")}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      </div>

      {/* 右侧消息快捷跳转与滚动导航轨（DSH 风格） */}
      {(!atTop || !atBottom || userMessages.length > 1) && (
        <div className="no-print absolute right-4 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center">
          <div className="flex flex-col gap-1 p-1 rounded-2xl bg-card/90 backdrop-blur-md border border-border shadow-md">
            {!atTop && (
              <Hint label={t("chat.scrollTop")} side="left">
                <button
                  type="button"
                  onClick={() => scrollToEdge(0)}
                  aria-label={t("chat.scrollTop")}
                  className="w-7 h-7 rounded-xl flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </Hint>
            )}

            {userMessages.length > 0 && (
              <div className="relative">
                <Hint label={t("chat.navigatorHint", { count: userMessages.length })} side="left">
                  <button
                    type="button"
                    onClick={() => setShowNavigator((v) => !v)}
                    aria-label={t("chat.navigatorTitle")}
                    className={`w-7 h-7 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                      showNavigator
                        ? "bg-brand-soft text-brand-fg font-semibold shadow-xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                  </button>
                </Hint>

                {showNavigator && (
                  <div
                    ref={navigatorMenuRef}
                    className="absolute right-full mr-2.5 top-1/2 -translate-y-1/2 z-30 w-72 max-h-80 rounded-xl bg-card border border-border shadow-xl p-3 flex flex-col gap-2 overflow-hidden animate-in fade-in-0 zoom-in-95 duration-base"
                  >
                    <div className="flex items-center justify-between pb-1.5 border-b border-border-subtle">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <ListOrdered className="w-3.5 h-3.5 text-brand-fg" />
                        <span>{t("chat.navigatorTitle")}</span>
                        <span className="text-2xs text-foreground-faint px-1.5 py-0.5 rounded-full bg-surface-sunken font-mono">
                          {userMessages.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowNavigator(false)}
                        className="p-1 rounded text-foreground-faint hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        aria-label={t("chat.navigatorClose")}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="overflow-y-auto space-y-1 pr-1 max-h-60 text-xs">
                      {userMessages.map((um, idx) => (
                        <button
                          key={um.id || idx}
                          type="button"
                          onClick={() => handleJumpToMessage(um.id)}
                          className="w-full text-left p-2 rounded-lg hover:bg-muted/80 transition-colors flex items-start gap-2 group cursor-pointer"
                        >
                          <span className="shrink-0 text-2xs font-mono font-semibold px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg group-hover:bg-brand-soft-strong transition-colors">
                            #{idx + 1}
                          </span>
                          <span className="line-clamp-2 text-foreground-subtle group-hover:text-foreground leading-relaxed break-all">
                            {um.content}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="pt-1.5 border-t border-border-subtle flex items-center justify-between text-11 text-foreground-faint">
                      <button
                        type="button"
                        onClick={() => {
                          scrollToEdge(0);
                          setShowNavigator(false);
                        }}
                        className="flex items-center gap-1 hover:text-foreground py-0.5 px-1.5 rounded hover:bg-muted transition-colors cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                        <span>{t("chat.navigatorTop")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          scrollToBottom();
                          setShowNavigator(false);
                        }}
                        className="flex items-center gap-1 hover:text-foreground py-0.5 px-1.5 rounded hover:bg-muted transition-colors cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                        <span>{t("chat.navigatorLatest")}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {!atBottom && (
              <Hint label={t("chat.scrollBottomHint")} side="left">
                <button
                  type="button"
                  onClick={() => scrollToBottom()}
                  aria-label={t("chat.scrollBottom")}
                  className="w-7 h-7 rounded-xl flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </Hint>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
