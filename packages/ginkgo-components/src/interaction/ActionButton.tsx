"use client";

import React from "react";
import { useTriggerAction, defineComponent } from "@openuidev/react-lang";
import { Play, Download, Copy, ExternalLink, Zap } from "lucide-react";
import { ComponentSafeWrapper } from "../internal/ComponentSafeWrapper";
import { actionButtonProps, actionButtonDescription } from "../props/interaction";

export interface ActionButtonProps {
  label: string;
  variant?: "primary" | "secondary" | "outline" | "success" | "danger";
  icon?: "play" | "download" | "copy" | "link" | "zap";
  prompt?: string;
  action?: unknown;
}

export const ActionButton: React.FC<ActionButtonProps> = ({
  label,
  variant = "primary",
  icon = "zap",
  prompt,
  action,
}) => {
  const triggerAction = useTriggerAction();
  const [loading, setLoading] = React.useState(false);

  const handleClick = async () => {
    if (!triggerAction) return;
    setLoading(true);
    try {
      if (action) {
        await triggerAction(prompt || label, undefined, action as never);
      } else if (prompt) {
        await triggerAction(prompt);
      }
    } catch (e) {
      console.error("[ActionButton error]:", e);
    } finally {
      setLoading(false);
    }
  };

  const icons = {
    play: <Play className="w-3.5 h-3.5" />,
    download: <Download className="w-3.5 h-3.5" />,
    copy: <Copy className="w-3.5 h-3.5" />,
    link: <ExternalLink className="w-3.5 h-3.5" />,
    zap: <Zap className="w-3.5 h-3.5" />,
  };

  const variantStyles = {
    primary: "bg-brand-solid hover:bg-brand-solid-hover text-brand-on-solid shadow-xs",
    secondary: "bg-muted hover:bg-surface-raised text-foreground-strong",
    outline: "border border-border hover:bg-surface-sunken text-foreground-subtle",
    success: "bg-success-solid hover:bg-success-solid-hover text-success-on-solid shadow-xs",
    danger: "bg-danger-solid hover:bg-danger-solid-hover text-danger-on-solid shadow-xs",
  };

  return (
    <button
      onClick={handleClick}
      disabled={loading}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all disabled:opacity-50 cursor-pointer ${variantStyles[variant]}`}
    >
      {icons[icon]}
      <span>{label}</span>
      {loading && <span className="animate-spin text-2xs">⏳</span>}
    </button>
  );
};

// ===== UiSpec 组件库定义 =====
export const ActionButtonDef = defineComponent({
  name: "ActionButton",
  description: actionButtonDescription,
  props: actionButtonProps,
  component: ({ props }: { props: Record<string, unknown> }) => {
    return (
      <ComponentSafeWrapper name="ActionButton">
        <ActionButton
          label={String(props?.label || "点击执行")}
          variant={props?.variant as React.ComponentProps<typeof ActionButton>["variant"]}
          icon={props?.icon as React.ComponentProps<typeof ActionButton>["icon"]}
          prompt={props?.prompt ? String(props.prompt) : undefined}
          action={props?.action}
        />
      </ComponentSafeWrapper>
    );
  },
});
