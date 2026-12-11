"use client";

/**
 * HITL 人工输入请求卡片（任务中「人补一步」的挂起提示）。
 *
 * 生命周期从 transcript 结构推导（由 useLaterUserFlags 计算）：卡后存在用户
 * 轮次 = 对话已推进 = 挂起自动失效（成熟 harness 的状态派生语义），历史失败
 * 轮的卡不再以待响应形态误导用户与污染当前状态判断。
 *
 * 从 MessageList.tsx 抽出（原内联于 MessageItem），使消息主列表回归装配
 * 职责、卡片两态可独立单测。
 */
import { CheckCircle2, CircleHelp } from "lucide-react";
import { MarkdownContent } from "./MarkdownContent";

export interface HumanInputRequestedAnnotation {
  type: "human_input_requested";
  id: string;
  purpose: string;
  instruction: string;
  askedAt: string;
  [key: string]: unknown;
}

export interface HumanInputCardProps {
  annotation: HumanInputRequestedAnnotation;
  /** 卡后存在用户轮次（对话已推进）→ 挂起失效，卡片降级为已关闭形态 */
  closed: boolean;
}

export function HumanInputCard({ annotation, closed }: HumanInputCardProps) {
  return (
    <div
      data-testid="human-input-card"
      className={`no-print mt-2 p-3 rounded-xl border text-xs ${
        closed
          ? "bg-muted text-foreground-subtle border-border opacity-70"
          : "bg-info-soft text-info-fg-strong border-info-border"
      }`}
    >
      <div className="flex items-center gap-2 font-medium mb-1">
        {closed ? (
          <CheckCircle2 className="w-4 h-4 shrink-0" />
        ) : (
          <CircleHelp className="w-4 h-4 shrink-0" />
        )}
        {closed ? (
          <span>人工输入请求（已随对话推进关闭）</span>
        ) : (
          <span>需要你补充信息（{annotation.purpose}）</span>
        )}
      </div>
      <div className="leading-relaxed">
        {/*
          instruction 是模型按 markdown 撰写的指引（列表/加粗/代码常见）——
          经消息正文同款渲染器呈现（正文档 text-sm，与消息时间线排版一致），
          而不是折叠换行的纯文本（纯文本会让「二选一：1）… 2）…」类结构化
          指引糊成一坨，2026-12 实测反馈）。
        */}
        <MarkdownContent content={annotation.instruction} />
      </div>
      {!closed && (
        <div className="mt-1.5 text-2xs opacity-90">
          在对话中直接回复即可继续任务；如无法提供请明确说明，任务将如实收尾不虚构。
        </div>
      )}
    </div>
  );
}
