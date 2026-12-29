"use client";

/**
 * A1 工具审批前置卡（服务端审批门的裁决入口；详设 docs/security-track-a-plan.md §1.5）。
 *
 * 与 ToolInvocationCard 内旧「事后审批卡」的关系：旧卡渲染于工具已执行之后
 * （展示语义），本卡由服务端挂起协议的 data part 驱动、渲染于工具执行**之前**
 * （裁决语义）——批准/拒绝经结构化 `toolApprovalDecision` 上行，不再走自由
 * 文本提示词回路。
 *
 * 生命周期从 transcript 结构推导（同 HumanInputCard）：卡后存在用户轮次 =
 * 对话已推进 = 裁决已完成或挂起失效，卡片降级为已关闭形态。
 */
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { ApprovalCard } from "@ginkgolab/components";
import { useLocale } from "@/i18n";

export interface ToolApprovalRequestedAnnotation {
  type: "tool_approval_requested";
  id: string;
  toolName: string;
  /** 截断的 args 预览（服务端 stableStringify 串；全量 args 不出持久化层） */
  argsPreview?: string;
  ruleId?: string;
  riskLevel?: string;
  askedAt: string;
  [key: string]: unknown;
}

/** 结构化裁决载荷（与请求体 toolApprovalDecision 同形；useChatSessionController 消费） */
export interface ToolApprovalDecisionPayload {
  id: string;
  decision: "approved" | "rejected";
  feedback?: string;
  /** 展示用工具名（罐头时间线文案用；服务端只读 id/decision/feedback） */
  toolName?: string;
}

export interface ToolApprovalCardProps {
  annotation: ToolApprovalRequestedAnnotation;
  /** 卡后存在用户轮次（对话已推进）→ 降级为已关闭形态；缺省 false */
  closed?: boolean;
  /** 结构化裁决上行（宿主 sendToolApprovalDecision；缺省时卡片退化为只读提示） */
  onDecision?: (payload: ToolApprovalDecisionPayload) => void;
}

/** args 预览直显（服务端已 stableStringify + 截断，纯文本渲染） */
function previewArgs(argsPreview?: string): string | undefined {
  return argsPreview?.trim() ? argsPreview : undefined;
}

const RISK_LEVELS = new Set(["info", "warning", "danger"]);

export function ToolApprovalCard({ annotation, closed, onDecision }: ToolApprovalCardProps) {
  const { t } = useLocale();
  // R3 防重入：一次裁决即锁定（双击不会发出第二份裁决/第二个 run）
  const [sent, setSent] = useState(false);
  const argsSummary = previewArgs(annotation.argsPreview);
  const riskLevel =
    typeof annotation.riskLevel === "string" && RISK_LEVELS.has(annotation.riskLevel)
      ? (annotation.riskLevel as "info" | "warning" | "danger")
      : "warning";

  if (closed || sent) {
    return (
      <div
        data-testid={sent ? "tool-approval-card-sent" : "tool-approval-card-closed"}
        className="no-print mt-2 p-3 rounded-xl border text-xs bg-muted text-foreground-subtle border-border opacity-70"
      >
        <div className="flex items-center gap-2 font-medium">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>
            {sent ? t("chat.toolApproval.sent") : t("chat.toolApproval.closed")}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="tool-approval-card" className="no-print mt-2">
      <ApprovalCard
        title={t("chat.toolApproval.open", { tool: annotation.toolName })}
        riskLevel={riskLevel}
        status="pending"
        onApprove={() => {
          if (sent) return;
          setSent(true);
          onDecision?.({
            id: annotation.id,
            decision: "approved",
            toolName: annotation.toolName,
          });
        }}
        onReject={(feedback?: string) => {
          if (sent) return;
          setSent(true);
          onDecision?.({
            id: annotation.id,
            decision: "rejected",
            toolName: annotation.toolName,
            // C-d 客户端侧预截断（服务端注入处仍有上限与段名剥离）
            ...(feedback ? { feedback: feedback.slice(0, 2000) } : {}),
          });
        }}
      >
        <div className="mt-1 space-y-1.5 text-xs">
          {typeof annotation.ruleId === "string" && annotation.ruleId && (
            <div className="flex items-center gap-1.5 text-foreground-subtle">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>
                {t("chat.toolApproval.ruleRef", { ruleId: annotation.ruleId })}
              </span>
            </div>
          )}
          {argsSummary && (
            <div>
              <div className="text-2xs text-foreground-subtle mb-0.5">
                {t("chat.toolApproval.argsTitle")}
              </div>
              <pre className="max-h-32 overflow-auto p-2 rounded-lg bg-background border border-border whitespace-pre-wrap break-all">
                {argsSummary}
              </pre>
            </div>
          )}
          <div className="text-2xs opacity-90">{t("chat.toolApproval.hint")}</div>
        </div>
      </ApprovalCard>
    </div>
  );
}
