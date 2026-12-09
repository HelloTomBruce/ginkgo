"use client";

import React from "react";
import { defineComponent, useTriggerAction } from "@openuidev/react-lang";
import {
  STORYLINE_CARD_DESCRIPTION,
  STORYLINE_CARD_NAME,
  storylineCardProps,
} from "../library/propsSchema";

/**
 * 故事线方案卡（app-video 自持 UiSpec 组件）。
 *
 * plan 档一次输出三张（三条不同方向），宿主经 ```ginkgo 围栏提取渲染。
 * 节拍条按时长比例分配宽度（"3s" → 3 份），宽进严出：解析失败的节拍按 1 份兜底。
 *
 * 交互（G2a）：卡片自带「选这条」按钮——点击经 useTriggerAction 发出**普通**
 * 渲染动作（type 不在平台确认白名单 ⇒ 宿主仅发送消息、不改档位），选择内容
 * 由本卡片 props 确定性生成（见 buildStorylineSelectionPrompt），不走打字往返。
 * 注意 IIFE 约束：按钮是原生 <button> + 内联 style 语义 token，零 react-dom /
 * Radix 依赖（同 hover-tooltip 契约）；Renderer 上下文外 useTriggerAction 为
 * undefined，按钮禁用不崩。
 */

export interface StorylineCardProps {
  title: string;
  logline: string;
  beats: { duration: string; label: string; mood?: string }[];
  tone?: string;
  pace?: string;
  recommended?: boolean;
}

/**
 * 「选这条」动作类型（ginkgo.* 命名空间下的非确认取值）：
 * 平台语义 = 普通消息无副作用（挑选是修订意见，保持方案阶段，不触发提权）。
 */
export const SELECT_STORYLINE_ACTION_TYPE = "ginkgo.select-storyline";

/**
 * 结构化选择 → 确定性 prompt（普通动作 params 不上行，选择内容全量入文案）：
 * 含选择标识 + 全部决策要素（情绪走向/节奏/节拍序列），模型可直接消费。
 */
export function buildStorylineSelectionPrompt(props: StorylineCardProps): string {
  const beats = props.beats.length
    ? props.beats
        .map(
          (b, i) =>
            `${i + 1}. ${b.label}（${b.duration}${b.mood ? `·${b.mood}` : ""}）`
        )
        .join("；")
    : "（无节拍明细）";
  const metas = [
    props.tone ? `情绪走向 ${props.tone}` : null,
    props.pace ? `节奏 ${props.pace}` : null,
  ].filter(Boolean);
  return [
    `选定故事线方案：《${props.title}》${metas.length ? `（${metas.join("；")}）` : ""}`,
    `节拍：${beats}。`,
    "请以这条故事线为准继续打磨方案（挑选仅为修订意见，待我确认后再开始制作）。",
  ].join(" ");
}

/** "3s" / "2.5秒" → 数值份宽；解析失败落 1 */
function beatWeight(duration: string): number {
  const n = Number.parseFloat(duration);
  return Number.isFinite(n) && n > 0 ? n : 1;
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

export function StorylineCard({
  title,
  logline,
  beats,
  tone,
  pace,
  recommended,
}: StorylineCardProps) {
  const weights = beats.map((b) => beatWeight(b.duration));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const triggerAction = useTriggerAction();
  const canTrigger = typeof triggerAction === "function";
  // 点击后置选中态：防同卡片重复发送（消息流里一条选择消息即可表达意图）
  const [selected, setSelected] = React.useState(false);
  const handleSelect = () => {
    if (!canTrigger || selected) return;
    setSelected(true);
    try {
      void Promise.resolve(
        triggerAction(
          buildStorylineSelectionPrompt({ title, logline, beats, tone, pace, recommended }),
          undefined,
          { type: SELECT_STORYLINE_ACTION_TYPE }
        )
      ).catch((e) => console.error("[StorylineCard select error]:", e));
    } catch (e) {
      console.error("[StorylineCard select error]:", e);
    }
  };
  return (
    <div
      style={{
        background: PALETTE.card,
        border: `1px solid ${recommended ? PALETTE.brand : PALETTE.border}`,
        borderRadius: 12,
        padding: "14px 16px",
        color: PALETTE.fg,
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 13,
        lineHeight: 1.6,
      }}
      data-storyline-card={title}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>{title}</span>
        {recommended && (
          <span
            style={{
              fontSize: 11,
              padding: "1px 8px",
              borderRadius: 999,
              background: PALETTE.brand,
              color: "var(--background)",
              fontWeight: 600,
            }}
          >
            推荐
          </span>
        )}
        {tone && (
          <span style={{ marginLeft: "auto", fontSize: 12, color: PALETTE.subtle }}>
            {tone}
            {pace ? ` · ${pace}` : ""}
          </span>
        )}
      </div>
      <div style={{ color: PALETTE.subtle, margin: "6px 0 12px" }}>{logline}</div>
      {/* 节拍比例条 */}
      <div style={{ display: "flex", gap: 4, height: 44 }}>
        {beats.map((b, i) => (
          <div
            key={`${b.label}-${i}`}
            style={{
              flex: `${weights[i]} 1 0`,
              minWidth: 56,
              background: PALETTE.bg,
              border: `1px solid ${PALETTE.border}`,
              borderRadius: 8,
              padding: "5px 8px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 2,
              overflow: "hidden",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
              <span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{b.label}</span>
              <span style={{ color: PALETTE.subtle, fontSize: 11 }}>{b.duration}</span>
            </div>
            {b.mood && (
              <span style={{ color: PALETTE.brand, fontSize: 11 }}>{b.mood}</span>
            )}
          </div>
        ))}
      </div>
      <div
        style={{
          marginTop: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span style={{ fontSize: 11, color: PALETTE.subtle }}>
          共 {beats.length} 个节拍 · {total}s
        </span>
        <button
          type="button"
          onClick={handleSelect}
          disabled={!canTrigger || selected}
          aria-label={`选择故事线：${title}`}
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
          {selected ? "已选择 ✓" : "选这条"}
        </button>
      </div>
    </div>
  );
}

export const StorylineCardDef = defineComponent({
  name: STORYLINE_CARD_NAME,
  description: STORYLINE_CARD_DESCRIPTION,
  // props 与 schema 面共用同一份定义——声明顺序即 DSL 位置参数顺序
  props: storylineCardProps,
  component: ({ props }: { props: Record<string, unknown> }) => (
    <StorylineCard
      title={String(props?.title ?? "")}
      logline={String(props?.logline ?? "")}
      beats={Array.isArray(props?.beats) ? (props.beats as StorylineCardProps["beats"]) : []}
      tone={typeof props?.tone === "string" ? props.tone : undefined}
      pace={typeof props?.pace === "string" ? props.pace : undefined}
      recommended={props?.recommended === true}
    />
  ),
});
