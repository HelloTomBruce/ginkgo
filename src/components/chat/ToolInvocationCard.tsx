"use client";

import React, { useState, useMemo } from "react";
import { AlertCircle, Check, ChevronDown, ChevronRight, Code2, Database } from "lucide-react";
import type { ToolInvocationState } from "./contentBlocks";
import type {
  AppToolRendererSpec,
  AppToolApprovalRule,
  ModeEscalationChangeItem,
  ModeEscalationPayload,
  RendererAction,
} from "@ginkgolab/app-sdk";
import { APPROVE_BUILD_ACTION_TYPE } from "@ginkgolab/app-sdk";
import { isToolFailureLike } from "@ginkgolab/app-sdk";
import { CopyButton } from "@ginkgolab/components/ui/copy-button";
import { matchesApprovalRule } from "@/lib/apps/approvalRules";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { t, useLocale } from "@/i18n";
import { DiffViewer, ApprovalCard, ModeApprovalCard, TerminalViewer, JsonViewer } from "@ginkgolab/components";

export interface ToolInvocationCardProps {
  tool: ToolInvocationState;
  toolRenderers?: AppToolRendererSpec[];
  approvalRules?: AppToolApprovalRule[];
  activeSources?: { id: string; name: string }[];
  /** 交互动作回调：结构化动作（prompt + type），确认类动作由宿主切换模式 */
  onRendererAction?: (action: RendererAction) => void;
  /** 默认是否展开详细信息（兜底渲染模式生效） */
  defaultOpen?: boolean;
}

const ESCALATION_CHANGE_TYPES = new Set([
  "file_create",
  "file_modify",
  "dependency_install",
  "command",
  "database",
]);

const RISK_LEVELS = new Set(["low", "medium", "high"]);

/**
 * 模式提权载荷边界归一：模型经工具入参透传的 args 属不可信外部数据，
 * 在进入渲染层前逐项校验清洗（changes 仅保留 type 枚举合法且 target 为
 * 非空字符串的条目），渲染组件无需再做防御分支。
 */
export function normalizeModeEscalationPayload(
  rawArgs: Record<string, unknown> | undefined
): ModeEscalationPayload {
  const rawChanges = Array.isArray(rawArgs?.changes) ? rawArgs?.changes : [];
  const changes = rawChanges
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null
    )
    .filter(
      (item) =>
        typeof item.target === "string" &&
        item.target.trim().length > 0 &&
        typeof item.type === "string" &&
        ESCALATION_CHANGE_TYPES.has(item.type)
    )
    .map((item) => ({
      type: item.type as ModeEscalationChangeItem["type"],
      target: item.target as string,
      ...(typeof item.description === "string"
        ? { description: item.description }
        : {}),
    }));

  const riskLevel =
    typeof rawArgs?.riskLevel === "string" && RISK_LEVELS.has(rawArgs.riskLevel)
      ? (rawArgs.riskLevel as ModeEscalationPayload["riskLevel"])
      : "medium";

  return {
    targetMode: "build",
    // 默认摘要（模型漏传 summary 时兜底展示）
    summary:
      typeof rawArgs?.summary === "string" && rawArgs.summary.trim()
        ? rawArgs.summary
        : t("chat.tool.escalationSummary"),
    changes,
    riskLevel,
    ...(typeof rawArgs?.actionPrompt === "string" && rawArgs.actionPrompt.trim()
      ? { actionPrompt: rawArgs.actionPrompt }
      : {}),
  };
}

/** 工具调用徽标文本（兜底默认渲染） */
function getFallbackBadgeText(
  toolName: string,
  args: Record<string, unknown> | undefined,
  activeSources?: { id: string; name: string }[]
): string {
  if (toolName === "__tool_call_feedback__") {
    return t("chat.tool.paramFix");
  }
  const dyn = activeSources?.find((s) => toolName.startsWith(`${s.id}_`));
  if (dyn) {
    return toolName.endsWith("execute_sql")
      ? t("chat.tool.execSql", { name: dyn.name, sql: String(args?.sql || "") })
      : t("chat.tool.dynamicCall", { name: dyn.name, tool: toolName });
  }
  return t("chat.tool.fallbackCall", { tool: toolName });
}

export function ToolInvocationCard({
  tool,
  toolRenderers,
  approvalRules,
  activeSources,
  onRendererAction,
  defaultOpen = false,
}: ToolInvocationCardProps) {
  const isRunning = tool.state !== "result";
  const [localApproved, setLocalApproved] = useState(false);
  const [localRejected, setLocalRejected] = useState<string | false>(false);
  const { t } = useLocale();

  // 0. 模式提权主动审批 (Plan -> Build)
  if (tool.toolName === "request_build_permission") {
    // 工具结果恒为 pending_approval（申请已送达、等待用户决策），
    // 因此此处完成态不代表放行——仅用户点击后才流转状态
    const payload = normalizeModeEscalationPayload(
      tool.args as Record<string, unknown> | undefined
    );

    const handleApprove = (p: ModeEscalationPayload) => {
      setLocalApproved(true);
      onRendererAction?.({
        prompt:
          p.actionPrompt ||
          t("chat.tool.approveBuildPrompt", { summary: p.summary }),
        type: APPROVE_BUILD_ACTION_TYPE,
      });
    };

    const handleReject = (feedback?: string) => {
      const reason = feedback || t("chat.tool.rejectBuildReason");
      setLocalRejected(reason);
      onRendererAction?.({
        prompt: t("chat.tool.rejectBuildPrompt", { reason }),
      });
    };

    const status = localApproved
      ? "approved"
      : localRejected !== false
      ? "rejected"
      : "pending";

    return (
      <ModeApprovalCard
        payload={payload}
        status={status}
        onApprove={handleApprove}
        onReject={handleReject}
      />
    );
  }

  // 1. 匹配审批规则（宿主唯一求值实现：condition（源码形态）/ argsMatch（可序列化））
  const matchedApprovalRule = approvalRules?.find((rule) =>
    matchesApprovalRule(rule, tool.toolName, tool.args)
  );

  // 2. 匹配自定义渲染器
  const matchedRenderer = toolRenderers?.find((spec) => {
    if (spec.toolName === tool.toolName) return true;
    if (spec.toolName.endsWith("*") && tool.toolName.startsWith(spec.toolName.slice(0, -1))) {
      return true;
    }
    return false;
  });

  // 3. 处理人机审批渲染 (Human-in-the-Loop) 与 4.4 approval 渲染器共用构造
  const renderApproval = (opts: {
    title: string;
    riskLevel: "info" | "warning" | "danger";
    defaultRejectFeedback?: string;
    fallbackPayload?: React.ReactNode;
  }) => {
    const handleApprove = () => {
      setLocalApproved(true);
      onRendererAction?.({
        prompt: t("chat.tool.approvePrompt", { title: opts.title, tool: tool.toolName }),
      });
    };

    const handleReject = (feedback?: string) => {
      const reason = feedback || opts.defaultRejectFeedback || t("chat.tool.rejectDefault");
      setLocalRejected(reason);
      onRendererAction?.({
        prompt: t("chat.tool.rejectPrompt", { title: opts.title, tool: tool.toolName, reason }),
      });
    };

    // 完成态语义：工具已有 result 即代表服务端已放行执行（含历史会话恢复场景），
    // 此时不应再显示「审批中」误导用户；仅 running 中等待用户交互时显示 pending
    const status = localApproved
      ? "approved"
      : localRejected !== false
      ? "rejected"
      : isRunning
      ? "pending"
      : "approved";

    let approvalPayload: React.ReactNode = null;
    if (tool.toolName === "run_command" && tool.args?.command) {
      approvalPayload = (
        <TerminalViewer
          command={String(tool.args.command)}
          isRunning={false}
          defaultOpen={false}
        />
      );
    } else if (tool.toolName === "edit_file" && tool.args?.target && tool.args?.replacement) {
      approvalPayload = (
        <DiffViewer
          original={String(tool.args.target)}
          modified={String(tool.args.replacement)}
          title={t("chat.tool.editFileTitle", { path: String(tool.args.path || "") })}
          defaultOpen={true}
        />
      );
    } else if (opts.fallbackPayload) {
      approvalPayload = opts.fallbackPayload;
    }

    return (
      <ApprovalCard
        title={opts.title}
        riskLevel={opts.riskLevel}
        status={status}
        onApprove={handleApprove}
        onReject={handleReject}
      >
        {approvalPayload}
      </ApprovalCard>
    );
  };

  if (matchedApprovalRule) {
    // A1：服务端审批门挂起的调用（result 为 pending 信封）→ 只读等待态。
    // 裁决入口在 ToolApprovalCard（注解卡，结构化上行）；本卡不再提供旧
    // 自由文本批准按钮（旧按钮是「已执行后提示词回路」，对挂起调用语义错误）。
    const suspendedPending =
      tool.state === "result" &&
      typeof tool.result === "object" &&
      tool.result !== null &&
      (tool.result as { pending?: unknown }).pending === true;
    if (suspendedPending) {
      // C-f：静态快照语义（无进行时动画）——历史记录里这是「挂起时的信封」，
      // 执行结果以重发后的最新调用记录为准
      return (
        <div
          data-testid="tool-approval-awaiting"
          className="no-print mt-2 p-3 rounded-xl border text-xs bg-warning-soft text-warning-fg-strong border-warning-border"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{t("chat.toolApproval.suspendedSnapshot", { tool: tool.toolName })}</span>
          </div>
        </div>
      );
    }
    return renderApproval({
      title: matchedApprovalRule.title,
      riskLevel: matchedApprovalRule.riskLevel,
      defaultRejectFeedback: matchedApprovalRule.defaultRejectFeedback,
    });
  }

  // 4. 处理高级通用渲染器 (Diff / Terminal / Json / Approval / 自定义组件)
  if (matchedRenderer) {
    // 4.1 Diff 视图渲染器
    if (matchedRenderer.renderer === "diff") {
      const args = tool.args || {};
      const target = typeof args.target === "string" ? args.target : undefined;
      const replacement = typeof args.replacement === "string" ? args.replacement : undefined;
      const content = typeof args.content === "string" ? args.content : undefined;
      const patch = typeof args.diff === "string" ? args.diff : undefined;

      const title =
        matchedRenderer.title ||
        (target && replacement
          ? t("chat.tool.diffTitle", { path: String(args.path || "") })
          : content
          ? t("chat.tool.writeFileTitle", { path: String(args.path || "") })
          : t("chat.tool.compareTitle", { path: String(args.path || "") }));

      return (
        <DiffViewer
          original={target ?? ""}
          modified={replacement ?? content ?? ""}
          diffText={patch}
          title={title}
          defaultOpen={matchedRenderer.defaultOpen ?? true}
        />
      );
    }

    // 4.2 Terminal 命令行视图渲染器
    if (matchedRenderer.renderer === "terminal") {
      const args = tool.args || {};
      const cmd =
        typeof args.command === "string"
          ? args.command
          : typeof args.sql === "string"
          ? args.sql
          : tool.toolName;

      const res = tool.result as Record<string, unknown> | undefined;
      const stdout =
        typeof res?.stdout === "string"
          ? res.stdout
          : typeof res?.output === "string"
          ? res.output
          : typeof res?.error === "string"
          ? res.error
          : typeof tool.result === "string"
          ? tool.result
          : tool.result !== undefined
          ? JSON.stringify(tool.result, null, 2)
          : undefined;

      const exitCode =
        typeof res?.exitCode === "number"
          ? res.exitCode
          : res?.error
          ? 1
          : tool.state === "result"
          ? 0
          : undefined;

      return (
        <TerminalViewer
          command={cmd}
          output={stdout}
          exitCode={exitCode}
          isRunning={isRunning}
          defaultOpen={matchedRenderer.defaultOpen ?? false}
        />
      );
    }

    // 4.3 JSON 树形结构化视图渲染器
    if (matchedRenderer.renderer === "json") {
      const isFailed = tool.state === "result" && isToolFailureLike(tool.result);
      return (
        <JsonViewer
          title={matchedRenderer.title || tool.toolName}
          args={tool.args}
          result={tool.result}
          isRunning={isRunning}
          isError={isFailed}
          defaultOpen={matchedRenderer.defaultOpen ?? true}
        />
      );
    }

    // 4.4 Approval 人机确认渲染器
    if (matchedRenderer.renderer === "approval") {
      const hasArgs = tool.args != null && Object.keys(tool.args).length > 0;
      return renderApproval({
        title: matchedRenderer.title || t("chat.tool.approvalTitle", { tool: tool.toolName }),
        riskLevel: matchedRenderer.riskLevel ?? "info",
        fallbackPayload: hasArgs ? (
          <JsonViewer
            title={t("chat.tool.argsPreview")}
            data={tool.args}
            isRunning={false}
            defaultOpen={matchedRenderer.defaultOpen ?? true}
          />
        ) : undefined,
      });
    }

    // 4.5 自定义 React 组件渲染器
    if (typeof matchedRenderer.renderer === "function") {
      const CustomComponent = matchedRenderer.renderer as React.ComponentType<{
        tool: ToolInvocationState;
      }>;
      return <CustomComponent tool={tool} />;
    }
  }

  // 5. 兜底回退：支持点击展开查看入参与执行结果详情的卡片
  return (
    <DefaultToolCard
      tool={tool}
      activeSources={activeSources}
      defaultOpen={defaultOpen}
    />
  );
}

function formatJsonOrText(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

/** 详情展示截断上限：超出部分不建 DOM 节点（复制语义分离，CopyButton 仍取全文） */
const MAX_DETAIL_CHARS = 50_000;

function truncateForDisplay(text: string): { display: string; truncated: boolean } {
  if (text.length <= MAX_DETAIL_CHARS) return { display: text, truncated: false };
  return { display: `${text.slice(0, MAX_DETAIL_CHARS)}\n…`, truncated: true };
}

interface DefaultToolCardProps {
  tool: ToolInvocationState;
  activeSources?: { id: string; name: string }[];
  defaultOpen?: boolean;
}

function DefaultToolCard({ tool, activeSources, defaultOpen = false }: DefaultToolCardProps) {
  const { t } = useLocale();
  const isRunning = tool.state !== "result";
  // 三态展开：用户显式切换优先并保持；未切换时跟随 defaultOpen
  // （可响应流式结束后的 late-open，与 MessageList ReasoningViewer 同模式）
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  const isOpen = userToggled !== null ? userToggled : defaultOpen;
  const toggle = () => setUserToggled(!isOpen);
  const res = tool.result as Record<string, unknown> | undefined;
  const isFailed = tool.state === "result" && isToolFailureLike(tool.result);

  const hasArgs =
    tool.args != null &&
    (typeof tool.args !== "object" || Object.keys(tool.args).length > 0);

  const hasResult = tool.result !== undefined;

  // 序列化惰性化：仅展开时执行——折叠态零成本，
  // 流式逐 chunk 重渲染时不再为每张卡片支付 stringify 税
  const argsFull = useMemo(() => (isOpen ? formatJsonOrText(tool.args) : ""), [isOpen, tool.args]);
  const resultFull = useMemo(
    () => (isOpen ? formatJsonOrText(tool.result) : ""),
    [isOpen, tool.result]
  );
  // 展示截断：巨型结果（如 bash 1MB 输出）不一次性建 DOM 节点，防展开冻结
  const argsView = truncateForDisplay(argsFull);
  const resultView = truncateForDisplay(resultFull);

  return (
    <div
      className={`rounded-xl border transition-all overflow-hidden text-xs ${
        isRunning
          ? "bg-brand-soft/20 border-brand-border"
          : isFailed
          ? "bg-danger-soft/20 border-danger-border"
          : "bg-surface-sunken/60 border-border"
      }`}
    >
      {/* 头部控制栏：点击即可展开/收起 */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle();
          }
        }}
        className={`flex items-center gap-2 px-3 py-2.5 transition-colors cursor-pointer select-none ${
          isOpen ? "border-b border-border/60 bg-surface-sunken/40" : "hover:bg-surface-sunken/80"
        }`}
      >
        {isRunning ? (
          <Spinner label={t("common.loading")} size="sm" className="text-brand-fg shrink-0" />
        ) : isFailed ? (
          <AlertCircle className="w-3.5 h-3.5 text-danger-fg shrink-0" />
        ) : (
          <Check className="w-3.5 h-3.5 text-success-fg shrink-0" />
        )}
        <span
          className="font-mono flex-1 truncate text-foreground-strong font-medium"
          title={isFailed && typeof res?.error === "string" ? res.error : undefined}
        >
          {getFallbackBadgeText(tool.toolName, tool.args, activeSources)}
        </span>
        {isRunning ? (
          <span className="text-2xs bg-brand-soft-strong text-brand-fg-strong px-2 py-0.5 rounded font-sans font-medium flex items-center gap-1 shrink-0">
            {t("chat.tool.running")}
          </span>
        ) : isFailed ? (
          <span className="text-2xs bg-danger-soft text-danger-fg px-2 py-0.5 rounded font-sans font-medium shrink-0">
            {t("chat.tool.failed")}
          </span>
        ) : (
          <span className="text-2xs bg-success-soft-strong text-success-fg px-2 py-0.5 rounded font-sans font-medium shrink-0">
            {t("chat.tool.done")}
          </span>
        )}
        <div className="text-foreground-subtle hover:text-foreground shrink-0 p-0.5 ml-0.5">
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5" data-testid="chevron-down" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" data-testid="chevron-right" />
          )}
        </div>
      </div>

      {/* 详细信息展开区 */}
      {isOpen && (
        <div
          data-testid="tool-invocation-details"
          className="p-3 space-y-3 font-mono text-11 leading-relaxed max-h-80 overflow-y-auto bg-surface-sunken/30"
        >
          {/* 输入参数 */}
          <div>
            <div className="flex items-center justify-between pb-1.5 text-foreground-subtle text-11 font-sans">
              <span className="font-medium flex items-center gap-1.5">
                <Code2 className="w-3.5 h-3.5" />
                {t("chat.tool.argsLabel")}
              </span>
              {hasArgs && <CopyButton text={argsFull} label={t("chat.tool.copyArgs")} />}
            </div>
            {hasArgs ? (
              <>
                <pre className="p-2.5 rounded-lg bg-surface-sunken border border-border overflow-x-auto text-foreground whitespace-pre-wrap break-all">
                  <code>{argsView.display}</code>
                </pre>
                {argsView.truncated && (
                  <p className="text-2xs text-foreground-faint font-sans pt-1">
                    {t("chat.tool.truncatedArgs", { max: MAX_DETAIL_CHARS, total: argsFull.length })}
                  </p>
                )}
              </>
            ) : (
              <div className="text-foreground-faint italic font-sans py-0.5">{t("chat.tool.noArgs")}</div>
            )}
          </div>

          {/* 执行结果 / 异常回执 */}
          <div>
            <div className="flex items-center justify-between pb-1.5 text-foreground-subtle text-11 font-sans">
              <span className="font-medium flex items-center gap-1.5">
                {isFailed ? (
                  <AlertCircle className="w-3.5 h-3.5 text-danger-fg" />
                ) : (
                  <Database className="w-3.5 h-3.5" />
                )}
                {isFailed ? t("chat.tool.errorLabel") : t("chat.tool.resultLabel")}
              </span>
              {!isRunning && hasResult && (
                <CopyButton text={resultFull} label={t("chat.tool.copyResult")} />
              )}
            </div>

            {isRunning ? (
              <div className="text-foreground-subtle font-sans italic py-1 flex items-center gap-1.5 animate-pulse">
                <Spinner label={t("common.loading")} size="sm" className="size-3 text-brand-fg" />
                {t("chat.tool.waiting")}
              </div>
            ) : isFailed ? (
              <>
                <pre className="p-2.5 rounded-lg bg-danger-soft/30 border border-danger-border text-danger-fg overflow-x-auto whitespace-pre-wrap break-all">
                  <code>{resultView.display}</code>
                </pre>
                {resultView.truncated && (
                  <p className="text-2xs text-foreground-faint font-sans pt-1">
                    {t("chat.tool.truncatedResult", { max: MAX_DETAIL_CHARS, total: resultFull.length })}
                  </p>
                )}
              </>
            ) : hasResult ? (
              <>
                <pre className="p-2.5 rounded-lg bg-surface-sunken border border-border overflow-x-auto text-foreground whitespace-pre-wrap break-all">
                  <code>{resultView.display}</code>
                </pre>
                {resultView.truncated && (
                  <p className="text-2xs text-foreground-faint font-sans pt-1">
                    {t("chat.tool.truncatedResult", { max: MAX_DETAIL_CHARS, total: resultFull.length })}
                  </p>
                )}
              </>
            ) : (
              <div className="text-foreground-faint italic font-sans py-0.5">{t("chat.tool.noResult")}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
