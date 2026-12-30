"use client";

/**
 * InteractionCard 交互卡（InteractionSpec 宿主渲染，docs/interaction-spec-plan.md §3.3）：
 * 按 controls 数据分控件渲染表单（choice/text/textarea/password/confirm），
 * 用户就地作答 → 结构化 interactionReply 上行（onReply → 控制器罐头消息通道）。
 *
 * 三态：open 待响应（表单）/ answered 已回复（本地提交后视觉降级）/ closed
 * 卡后存在用户轮次（对话已推进，挂起失效——成熟 harness 的状态派生语义，
 * 沿袭 HumanInputCard）。
 *
 * 领域中立红线：卡片只认识控件类型，不解释业务语义（哪项是"危险操作"、
 * 选项含义等全部由模型声明的文案承载）。
 */
import * as React from "react";
import { CheckCircle2, ListChecks, XCircle } from "lucide-react";
import { ChoiceGroup } from "@ginkgolab/components/ui/choice-group";
import { FieldInput } from "@ginkgolab/components/ui/field-input";
import { Select } from "@ginkgolab/components/ui/select";
import { MarkdownContent } from "./MarkdownContent";
import { useLocale } from "@/i18n";
import type { InteractionReplyPayload } from "@/hooks/useChatSessionController";

export interface InteractionControlAnnotation {
  type: "choice" | "select" | "text" | "textarea" | "password" | "date" | "number" | "confirm";
  name?: string;
  label?: string;
  options?: string[];
  multiple?: boolean;
  placeholder?: string;
  required?: boolean;
  min?: string | number;
  max?: string | number;
  step?: number;
  acceptLabel?: string;
  rejectLabel?: string;
  [key: string]: unknown;
}

export interface InteractionRequestedAnnotation {
  type: "interaction_requested";
  id: string;
  title: string;
  detail?: string;
  kind: "collect" | "confirm";
  controls?: InteractionControlAnnotation[];
  askedAt: string;
  [key: string]: unknown;
}

export interface InteractionCardProps {
  annotation: InteractionRequestedAnnotation;
  /** 卡后存在用户轮次（对话已推进）→ 挂起失效，卡片降级为已关闭形态 */
  closed: boolean;
  /** 结构化回复上行（宿主 sendInteractionReply；缺省时卡片退化为只读提示） */
  onReply?: (payload: InteractionReplyPayload, meta: { title: string }) => void;
}

/** password 控件的值不进本地明文 state 展示区（input 原生遮蔽，提交后即丢弃） */
export function InteractionCard({ annotation, closed, onReply }: InteractionCardProps) {
  const { t, locale } = useLocale();
  const controls = React.useMemo(
    () => (Array.isArray(annotation.controls) ? annotation.controls : []),
    [annotation.controls]
  );

  const [choiceValues, setChoiceValues] = React.useState<Record<string, string[]>>({});
  const [fieldValues, setFieldValues] = React.useState<Record<string, string>>({});
  const [note, setNote] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);

  const answered = submitted || closed;
  const interactive = Boolean(onReply) && !answered;

  const submit = (action: "submit" | "cancel") => {
    if (!onReply || submitted) return;
    setSubmitted(true);
    onReply(
      {
        id: annotation.id,
        action,
        values: { ...fieldValues, ...normalizeChoices(controls, choiceValues) },
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      { title: annotation.title }
    );
  };

  const hasConfirmControl = controls.some((c) => c.type === "confirm");
  const fillableControls = controls.filter((c) => c.type !== "confirm");

  // required 语义落地：必填可填控件（text/textarea/date/number）为空时禁用提交
  // （cancel/无法提供 始终可用——如实收尾是合法出口，不因校验被堵死）
  const missingRequired = fillableControls.some((c) => {
    if (c.type === "choice" || c.type === "confirm") return false;
    if (c.type === "select") return false; // select 契约无 required，不做强制
    if (c.required === false) return false;
    const v = c.name ? fieldValues[c.name] : undefined;
    return v === undefined || v.trim() === "";
  });

  return (
    <div
      data-testid="interaction-card"
      data-state={closed ? "closed" : submitted ? "answered" : "open"}
      className={`no-print mt-2 p-3 rounded-xl border text-xs ${
        closed
          ? "bg-muted text-foreground-subtle border-border opacity-70"
          : "bg-info-soft text-info-fg-strong border-info-border"
      }`}
    >
      <div className="flex items-center gap-2 font-medium mb-1">
        {closed ? (
          <CheckCircle2 className="w-4 h-4 shrink-0" />
        ) : submitted ? (
          <CheckCircle2 className="w-4 h-4 shrink-0" />
        ) : (
          <ListChecks className="w-4 h-4 shrink-0" />
        )}
        <span>
          {closed
            ? t("chat.interaction.closed")
            : submitted
              ? t("chat.interaction.answered")
              : annotation.title}
        </span>
      </div>

      {annotation.detail ? (
        <div className="leading-relaxed text-foreground-subtle">
          <MarkdownContent content={annotation.detail} />
        </div>
      ) : null}

      {interactive ? (
        <div className="mt-2 flex flex-col gap-2">
          {fillableControls.map((control) => {
            if (control.type === "choice" && control.name && Array.isArray(control.options)) {
              return (
                <div key={control.name} className="flex flex-col gap-1">
                  {control.label ? (
                    <span className="text-xs font-medium text-foreground-subtle">{control.label}</span>
                  ) : null}
                  <ChoiceGroup
                    options={control.options}
                    value={choiceValues[control.name] ?? []}
                    multiple={control.multiple ?? false}
                    onChange={(next) =>
                      setChoiceValues((prev) => ({ ...prev, [control.name!]: next }))
                    }
                    aria-label={control.label ?? control.name}
                  />
                </div>
              );
            }
            if (control.type === "select" && control.name && Array.isArray(control.options)) {
              return (
                <div key={control.name} className="flex flex-col gap-1">
                  {control.label ? (
                    <span className="text-xs font-medium text-foreground-subtle">{control.label}</span>
                  ) : null}
                  <Select
                    value={fieldValues[control.name] ?? ""}
                    onChange={(next) =>
                      setFieldValues((prev) => ({ ...prev, [control.name!]: next }))
                    }
                    options={control.options.map((o) => ({ value: o, label: o }))}
                    placeholder={control.placeholder ?? control.label ?? control.name}
                    disabled={!interactive}
                    ariaLabel={control.label ?? control.name}
                    testId={`interaction-select-${control.name}`}
                  />
                </div>
              );
            }
            if (
              (control.type === "text" ||
                control.type === "textarea" ||
                control.type === "password" ||
                control.type === "date" ||
                control.type === "number") &&
              control.name
            ) {
              return (
                <FieldInput
                  key={control.name}
                  name={control.name}
                  label={control.label ?? control.name}
                  type={control.type}
                  placeholder={control.placeholder}
                  required={control.required ?? true}
                  value={fieldValues[control.name] ?? ""}
                  onChange={(next) =>
                    setFieldValues((prev) => ({ ...prev, [control.name!]: next }))
                  }
                  disabled={!interactive}
                  min={control.min}
                  max={control.max}
                  step={control.step}
                  locale={locale}
                />
              );
            }
            return null;
          })}

          {hasConfirmControl ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="interaction-accept"
                onClick={() => submit("submit")}
                className="rounded-md bg-brand-solid px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors duration-quick hover:bg-brand-solid-hover disabled:opacity-50"
              >
                {controls.find((c) => c.type === "confirm")?.acceptLabel ??
                  t("chat.interaction.accept")}
              </button>
              <button
                type="button"
                data-testid="interaction-cancel"
                onClick={() => submit("cancel")}
                className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground-subtle transition-colors duration-quick hover:border-border-strong hover:text-foreground disabled:opacity-50"
              >
                {controls.find((c) => c.type === "confirm")?.rejectLabel ??
                  t("chat.interaction.reject")}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <FieldInput
                name="__note"
                label={t("chat.interaction.noteLabel")}
                type="text"
                required={false}
                value={note}
                onChange={setNote}
                placeholder={t("chat.interaction.notePlaceholder")}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="interaction-submit"
                  onClick={() => submit("submit")}
                  disabled={missingRequired}
                  title={missingRequired ? t("chat.interaction.requiredHint") : undefined}
                  className="rounded-md bg-brand-solid px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors duration-quick hover:bg-brand-solid-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("chat.interaction.submit")}
                </button>
                <button
                  type="button"
                  data-testid="interaction-dismiss"
                  onClick={() => submit("cancel")}
                  className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground-subtle transition-colors duration-quick hover:border-border-strong hover:text-foreground disabled:opacity-50"
                >
                  {t("chat.interaction.cannotProvide")}
                </button>
              </div>
              <span className="text-2xs text-foreground-faint">
                {t("chat.interaction.freeReplyHint")}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-1 leading-relaxed text-foreground-subtle">
          {closed ? (
            <span>{t("chat.interaction.closedHint")}</span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <XCircle className="w-3.5 h-3.5" />
              {t("chat.interaction.readonlyHint")}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** 把 choice 组选中集合归一为 values（多选逗号连接；空选集不产生键） */
function normalizeChoices(
  controls: InteractionControlAnnotation[],
  choiceValues: Record<string, string[]>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of controls) {
    if (c.type === "choice" && c.name) {
      const picked = choiceValues[c.name];
      if (picked && picked.length > 0) out[c.name] = picked.join(", ");
    }
  }
  return out;
}
