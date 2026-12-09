"use client";

import React from "react";
import { defineComponent, useTriggerAction } from "@openuidev/react-lang";
import {
  STYLE_BOARD_CARD_DESCRIPTION,
  STYLE_BOARD_CARD_NAME,
  styleBoardCardProps,
} from "../library/propsSchema";

/**
 * 风格板方案卡（app-video 自持 UiSpec 组件）：
 * 色板 swatch（真实 hex 底色）+ 字体样张（真实 family 渲染）+ 动效关键词 chips + 画框预设。
 * 用户确认后，色板/字体直接落为工程变量默认值——确认物即工程输入。
 *
 * 交互（G2a）：卡片自带「用这套」按钮——点击经 useTriggerAction 发出**普通**
 * 渲染动作（type 不在平台确认白名单 ⇒ 宿主仅发送消息、不改档位），选择内容
 * 由本卡片 props 确定性生成（见 buildStyleBoardSelectionPrompt），色板 hex /
 * 字体族 / 动效 / 画框全量入文案，模型可直接消费为工程变量。
 * IIFE 约束同 StorylineCard：原生 <button> + 内联 style 语义 token，零 react-dom
 * / Radix 依赖；Renderer 上下文外按钮禁用不崩。
 */

export interface StyleBoardCardProps {
  title: string;
  palette: Record<string, string>;
  fonts: { family: string; weight?: string; role?: string }[];
  motion?: string[];
  frame?: string;
  notes?: string;
}

/**
 * 「用这套」动作类型（ginkgo.* 命名空间下的非确认取值）：
 * 平台语义 = 普通消息无副作用（挑选是修订意见，保持方案阶段，不触发提权）。
 */
export const SELECT_STYLE_BOARD_ACTION_TYPE = "ginkgo.select-styleboard";

/**
 * 结构化选择 → 确定性 prompt（普通动作 params 不上行，选择内容全量入文案）：
 * 色板键值/字体族/动效关键词/画框全部随文案上行，模型可直接落为工程变量默认值。
 */
export function buildStyleBoardSelectionPrompt(props: StyleBoardCardProps): string {
  const palette = Object.entries(props.palette ?? {})
    .filter(([, v]) => typeof v === "string")
    .map(([k, v]) => `${k}=${v}`)
    .join("，");
  const fonts = (props.fonts ?? [])
    .map(
      (f) =>
        `${f.family}${f.weight ? `(${f.weight})` : ""}${f.role ? `·${f.role}` : ""}`
    )
    .join("、");
  const parts = [
    `选定风格板方案：《${props.title}》`,
    palette ? `色板 ${palette}` : null,
    fonts ? `字体 ${fonts}` : null,
    props.motion?.length ? `动效 ${props.motion.join("、")}` : null,
    props.frame ? `画框 ${props.frame}` : null,
    props.notes ? `备注：${props.notes}` : null,
  ].filter(Boolean);
  return `${parts.join("；")}。请以这套风格为准继续打磨方案（确认后色板/字体将落为工程变量默认值）。`;
}

// 语义 token（宿主运行时变量，亮暗双套自动跟随系统）
const PALETTE = {
  bg: "var(--surface-sunken)",
  card: "var(--card)",
  fg: "var(--foreground)",
  subtle: "var(--foreground-subtle)",
  brand: "var(--brand-fg)",
  border: "var(--border)",
} as const;

const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

export function StyleBoardCard({
  title,
  palette,
  fonts,
  motion,
  frame,
  notes,
}: StyleBoardCardProps) {
  const swatches = Object.entries(palette ?? {}).filter(
    ([, v]) => typeof v === "string" && HEX_RE.test(v)
  );
  const triggerAction = useTriggerAction();
  const canTrigger = typeof triggerAction === "function";
  // 点击后置选中态：防同卡片重复发送
  const [selected, setSelected] = React.useState(false);
  const handleSelect = () => {
    if (!canTrigger || selected) return;
    setSelected(true);
    try {
      void Promise.resolve(
        triggerAction(
          buildStyleBoardSelectionPrompt({ title, palette, fonts, motion, frame, notes }),
          undefined,
          { type: SELECT_STYLE_BOARD_ACTION_TYPE }
        )
      ).catch((e) => console.error("[StyleBoardCard select error]:", e));
    } catch (e) {
      console.error("[StyleBoardCard select error]:", e);
    }
  };
  return (
    <div
      style={{
        background: PALETTE.card,
        border: `1px solid ${PALETTE.border}`,
        borderRadius: 12,
        padding: "14px 16px",
        color: PALETTE.fg,
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 13,
        lineHeight: 1.6,
      }}
      data-style-board-card={title}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>{title}</span>
        {frame && (
          <span
            style={{
              fontSize: 11,
              padding: "1px 8px",
              borderRadius: 999,
              border: `1px solid ${PALETTE.brand}`,
              color: PALETTE.brand,
            }}
          >
            画框 {frame}
          </span>
        )}
      </div>
      {/* 色板 swatch */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        {swatches.map(([key, hex]) => (
          <div
            key={key}
            style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}
            title={`${key} ${hex}`}
          >
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                background: hex,
                border: `1px solid ${PALETTE.border}`,
                display: "inline-block",
              }}
            />
            <span>{key}</span>
            <span style={{ color: PALETTE.subtle }}>{hex}</span>
          </div>
        ))}
      </div>
      {/* 字体样张 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
        {(fonts ?? []).map((f, i) => (
          <div key={`${f.family}-${i}`} style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span
              style={{
                fontFamily: `"${f.family}", serif`,
                fontWeight: Number(f.weight) || 400,
                fontSize: 16,
              }}
            >
              {f.family} Aa 视频
            </span>
            <span style={{ color: PALETTE.subtle, fontSize: 11 }}>
              {f.weight ?? 400}
              {f.role ? ` · ${f.role}` : ""}
            </span>
          </div>
        ))}
      </div>
      {/* 动效关键词 */}
      {(motion?.length ?? 0) > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {motion!.map((m) => (
            <span
              key={m}
              style={{
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 999,
                background: PALETTE.bg,
                border: `1px solid ${PALETTE.border}`,
                color: PALETTE.subtle,
              }}
            >
              {m}
            </span>
          ))}
        </div>
      )}
      {notes && <div style={{ fontSize: 11, color: PALETTE.subtle }}>{notes}</div>}
      <div
        style={{
          marginTop: 10,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
        }}
      >
        <button
          type="button"
          onClick={handleSelect}
          disabled={!canTrigger || selected}
          aria-label={`选用风格板：${title}`}
          style={{
            fontSize: 12,
            fontWeight: 600,
            padding: "4px 12px",
            borderRadius: 8,
            border: `1px solid ${selected ? PALETTE.border : PALETTE.brand}`,
            background: selected ? "transparent" : PALETTE.brand,
            color: selected ? PALETTE.subtle : "var(--background)",
            cursor: canTrigger && !selected ? "pointer" : "default",
            opacity: canTrigger ? 1 : 0.5,
          }}
        >
          {selected ? "已选用 ✓" : "用这套"}
        </button>
      </div>
    </div>
  );
}

export const StyleBoardCardDef = defineComponent({
  name: STYLE_BOARD_CARD_NAME,
  description: STYLE_BOARD_CARD_DESCRIPTION,
  props: styleBoardCardProps,
  component: ({ props }: { props: Record<string, unknown> }) => (
    <StyleBoardCard
      title={String(props?.title ?? "")}
      palette={(props?.palette as Record<string, string>) ?? {}}
      fonts={Array.isArray(props?.fonts) ? (props.fonts as StyleBoardCardProps["fonts"]) : []}
      motion={Array.isArray(props?.motion) ? (props.motion as string[]) : undefined}
      frame={typeof props?.frame === "string" ? props.frame : undefined}
      notes={typeof props?.notes === "string" ? props.notes : undefined}
    />
  ),
});
