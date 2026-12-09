"use client";

import React from "react";
import { useTriggerAction, defineComponent } from "@openuidev/react-lang";
import { ClipboardList, Database, HelpCircle, ListChecks, Play } from "lucide-react";
import { parseArrayProp } from "../internal/parseProp";
import { ComponentSafeWrapper } from "../internal/ComponentSafeWrapper";
import { planReviewCardProps, planReviewCardDescription } from "../props/interaction";
import { PLAN_CONFIRM_ACTION_TYPE } from "@ginkgolab/app-sdk";

export interface PlanStep {
  title: string;
  detail?: string;
  chart?: string;
}

export interface PlanClarification {
  question: string;
  options?: string[];
  default?: string;
}

export interface PlanReviewCardProps {
  title?: string;
  question?: string;
  sources?: string[];
  steps: PlanStep[];
  clarifications?: PlanClarification[];
  confirmLabel?: string;
  /** 本规划采用的方法卡 id（服务端据此注入方法详情；不渲染 UI） */
  methods?: string[];
}

/**
 * 分析规划确认卡（Plan-first 规划阶段专用）：
 * 步骤清单 + 数据基础徽标 + 澄清问题选项 chips，点「确认」经 ToAssistant 通道
 * 注入答复消息并触发执行阶段。仅在规划轮次产出，执行轮次不应再出现。
 */
export interface PlanClarificationAnswer {
  question: string;
  sel: string;
}

/**
 * 组装规划确认后的执行阶段指令，包含已选澄清项与默认假设说明。
 * 首句保持意图中立，不预设必须输出长篇大论或大看板，交付形式完全遵循用户的澄清答复与上下文意图。
 */
export function buildPlanExecutionPrompt(
  answered: PlanClarificationAnswer[],
  unansweredCount: number
): string {
  const parts: string[] = ["请按上述已确认的分析思路开始执行。"];
  if (answered.length > 0) {
    parts.push(
      `澄清问题答复：${answered.map(({ question, sel }) => `「${question}」选择：${sel}`).join("；")}。`
    );
  }
  if (unansweredCount > 0) {
    parts.push(`未答复的 ${unansweredCount} 个澄清问题按其默认假设执行。`);
  }
  return parts.join("\n");
}

export const PlanReviewCard: React.FC<PlanReviewCardProps> = ({
  title = "分析思路确认",
  question,
  sources,
  steps = [],
  clarifications,
  confirmLabel = "按此思路开始分析",
  methods,
}) => {
  const triggerAction = useTriggerAction();
  const [confirming, setConfirming] = React.useState(false);
  // 澄清问题的点选结果：索引 → 选中项（未选则执行时按 default 走）
  const [selections, setSelections] = React.useState<Record<number, string>>({});

  const safeSteps: PlanStep[] = parseArrayProp(steps)
    .map((s) => ({
      title: String(s.title || s.name || "分析步骤"),
      detail: s.detail ? String(s.detail) : undefined,
      chart: s.chart ? String(s.chart) : undefined,
    }))
    .filter((s) => s.title);

  // sources 是字符串数组（非对象数组），单独容错：真数组直取，JSON 字符串解析
  const safeSources: string[] = (() => {
    let raw: unknown = sources;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = [];
      }
    }
    return Array.isArray(raw)
      ? raw.map((s) => String(s)).filter(Boolean)
      : [];
  })();

  // methods：LLM 可能输出数组或 JSON 字符串（与 steps 同容错）
  const safeMethods: string[] = (() => {
    let raw: unknown = methods;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = [];
      }
    }
    return Array.isArray(raw) ? raw.map((m) => String(m)).filter(Boolean) : [];
  })();

  const safeClarifications: PlanClarification[] = parseArrayProp(clarifications)
    .map((c) => {
      const options = Array.isArray(c.options)
        ? c.options.map((o) => String(o)).filter(Boolean)
        : undefined;
      return {
        question: String(c.question || c.title || ""),
        options: options && options.length > 0 ? options : undefined,
        default: c.default ? String(c.default) : undefined,
      };
    })
    .filter((c) => c.question);

  const handleConfirm = async () => {
    if (!triggerAction) return;
    setConfirming(true);
    try {
      const answered = safeClarifications
        .map((c, i) => ({ question: c.question, sel: selections[i] }))
        .filter((x): x is PlanClarificationAnswer => Boolean(x.sel));
      const unansweredCount = safeClarifications.filter((_, i) => !selections[i]).length;
      const prompt = buildPlanExecutionPrompt(answered, unansweredCount);
      // 第三参携带动作类型 + 结构化载荷：宿主据此把会话档位切到 Build，
      // 并把澄清答复/方法 id 原样下发（服务端不再靠正则从散文里回捞）。
      // type 是组件常量，不从 DSL props 读取——模型无法通过卡片参数改写模式迁移。
      const answeredPayload = answered.map((a) => ({
        question: a.question,
        selection: a.sel,
      }));
      await triggerAction(prompt, undefined, {
        type: PLAN_CONFIRM_ACTION_TYPE,
        params: {
          ...(answeredPayload.length ? { clarifications: answeredPayload } : {}),
          ...(safeMethods.length ? { methods: safeMethods } : {}),
        },
      });
    } catch (e) {
      console.error("[PlanReviewCard confirm error]:", e);
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="bg-card border border-brand-border rounded-xl p-5 shadow-xs">
        {/* 头部：标题 + 原问题复述 */}
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <ClipboardList className="w-4 h-4 text-brand-fg" />
            <span>{title}</span>
          </h3>
          {question && (
            <p className="text-xs text-muted-foreground mt-1">
              你的问题：{question}
            </p>
          )}
        </div>

        {/* 数据基础徽标 */}
        {safeSources.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-foreground-faint shrink-0" />
            {safeSources.map((s, i) => (
              <span
                key={`src-${i}`}
                className="text-2xs bg-muted text-foreground-subtle border border-border px-2 py-0.5 rounded-full font-medium"
              >
                {s}
              </span>
            ))}
          </div>
        )}

        {/* 分步思路 */}
        <div className="mb-4">
          <div className="text-xs font-semibold text-foreground-subtle mb-2 flex items-center gap-1.5">
            <ListChecks className="w-3.5 h-3.5 text-brand-fg" />
            分析思路（{safeSteps.length} 步）
          </div>
          <ol className="space-y-2">
            {safeSteps.map((s, i) => (
              <li
                key={`step-${i}`}
                className="flex gap-2.5 items-start bg-surface-sunken dark:bg-surface-inverse/40 border border-border-subtle rounded-lg px-3 py-2"
              >
                <span className="shrink-0 w-5 h-5 rounded-full bg-brand-solid text-brand-on-solid text-2xs font-bold flex items-center justify-center mt-0.5">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground-strong">{s.title}</div>
                  {s.detail && (
                    <div className="text-11 text-muted-foreground mt-0.5">{s.detail}</div>
                  )}
                  {s.chart && (
                    <div className="text-2xs text-brand-fg font-mono mt-1 truncate">
                      📊 {s.chart}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>

        {/* 澄清问题：选项 chips 可点选；未选按默认假设 */}
        {safeClarifications.length > 0 && (
          <div className="mb-4">
            <div className="text-xs font-semibold text-foreground-subtle mb-2 flex items-center gap-1.5">
              <HelpCircle className="w-3.5 h-3.5 text-warning-fg" />
              需要确认的点（不选则按默认假设执行）
            </div>
            <div className="space-y-2.5">
              {safeClarifications.map((c, i) => (
                <div
                  key={`clar-${i}`}
                  className="bg-warning-soft/60 border border-warning-border rounded-lg px-3 py-2"
                >
                  <div className="text-xs font-medium text-foreground-strong">
                    {i + 1}. {c.question}
                  </div>
                  {c.options && c.options.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {c.options.map((opt) => {
                        const selected = selections[i] === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() =>
                              setSelections((prev) => ({ ...prev, [i]: opt }))
                            }
                            className={`text-11 px-2.5 py-1 rounded-full border transition-colors cursor-pointer ${
                              selected
                                ? "bg-brand-solid border-brand-border-strong text-brand-on-solid font-medium"
                                : "bg-card border-border text-foreground-subtle hover:border-brand-border-strong"
                            }`}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {c.default && (
                    <div className="text-2xs text-foreground-faint mt-1.5">
                      默认假设：{c.default}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 确认按钮 */}
        <button
          type="button"
          onClick={handleConfirm}
          disabled={!triggerAction || confirming}
          className="no-print w-full bg-brand-solid hover:bg-brand-solid-hover disabled:opacity-50 disabled:cursor-not-allowed text-brand-on-solid rounded-lg px-4 py-2.5 text-sm font-medium transition-colors flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{confirmLabel}</span>
          {confirming && <span className="animate-spin text-2xs">⏳</span>}
        </button>
      </div>
  );
};

// ===== UiSpec 组件库定义 =====
export const PlanReviewCardDef = defineComponent({
  name: "PlanReviewCard",
  description: planReviewCardDescription,
  props: planReviewCardProps,
  component: ({ props }: { props: Record<string, unknown> }) => (
    <ComponentSafeWrapper name="PlanReviewCard">
      <PlanReviewCard
        title={props?.title ? String(props.title) : undefined}
        question={props?.question ? String(props.question) : undefined}
        sources={props?.sources as React.ComponentProps<typeof PlanReviewCard>["sources"]}
        steps={props?.steps as React.ComponentProps<typeof PlanReviewCard>["steps"]}
        clarifications={props?.clarifications as React.ComponentProps<typeof PlanReviewCard>["clarifications"]}
        confirmLabel={props?.confirmLabel ? String(props.confirmLabel) : undefined}
        methods={props?.methods as React.ComponentProps<typeof PlanReviewCard>["methods"]}
      />
    </ComponentSafeWrapper>
  ),
});
