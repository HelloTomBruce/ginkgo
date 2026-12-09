"use client";

/** 时间线 Tab：timeline --json 可视化（轨道色块 + clip 清单 + 原始 JSON）。 */
import { HoverTooltip } from "@ginkgolab/components/ui/hover-tooltip";
import { parseTimeline } from "../parseTimeline";

export function TimelinePanel({
  timeline,
  labels,
  loading,
}: {
  timeline: string;
  labels: Record<string, string>;
  /** 该 Tab 命令执行中（loadTab 触发的 video_timeline 调用） */
  loading: boolean;
}) {
  const parsed = parseTimeline(timeline, labels);
  if (!parsed) {
    return (
      <pre className="whitespace-pre-wrap font-mono text-[11px] text-foreground m-0">
        {loading
          ? "正在读取时间线（hyperframes timeline，首次较慢）…"
          : timeline || "（点开本 Tab 加载）"}
      </pre>
    );
  }
  const lanes = [...new Set(parsed.clips.map((c) => c.lane))].sort((a, b) => a - b);
  const span = parsed.total;
  return (
    <div className="space-y-2">
      <div className="text-[11px]">
        总时长 <span className="text-foreground font-medium">{span}s</span> ·{" "}
        {parsed.clips.length} 个 clip（悬停色块查看起止时间）
      </div>
      {lanes.map((lane) => {
        const laneClips = parsed.clips.filter((c) => c.lane === lane);
        return (
          <div key={lane} className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-[10px] text-foreground-subtle">lane {lane}</span>
            {/* 不用 overflow-hidden：clip 悬停 tooltip 需要逸出行容器 */}
            <div className="relative flex-1 h-6 bg-muted rounded-md">
              {laneClips.map((c) => (
                <HoverTooltip
                  key={c.idx}
                  className="absolute top-0.5 bottom-0.5 rounded border border-background/60 opacity-90 hover:opacity-100 transition-opacity"
                  style={{
                    left: `${(c.start / span) * 100}%`,
                    width: `${Math.max(((c.end - c.start) / span) * 100, 1.5)}%`,
                    background: `var(--chart-${(c.idx % 6) + 1})`,
                  }}
                  content={`${c.label} · ${c.start}s – ${c.end}s`}
                >
                  <div className="w-full h-full" />
                </HoverTooltip>
              ))}
            </div>
          </div>
        );
      })}
      {/* clip 清单（色点对齐轨道配色） */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 pt-1">
        {parsed.clips.map((c) => (
          <div key={c.idx} className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-2 h-2 rounded-sm shrink-0"
              style={{ background: `var(--chart-${(c.idx % 6) + 1})` }}
            />
            <span className="truncate text-foreground">{c.label}</span>
            <span className="shrink-0">
              {c.start}s – {c.end}s
            </span>
          </div>
        ))}
      </div>
      <details className="pt-1">
        <summary className="cursor-pointer text-foreground-subtle">原始 JSON</summary>
        <pre className="whitespace-pre-wrap font-mono text-[10px] mt-1">{timeline}</pre>
      </details>
    </div>
  );
}
