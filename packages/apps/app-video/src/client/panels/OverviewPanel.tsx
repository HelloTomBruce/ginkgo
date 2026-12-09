"use client";

/** 概览 Tab：工程清单 + 成片摘要（前 5 条）。展示型组件，数据由主装配注入。 */
import { formatBytes, type ProjectEntryData, type RenderItem } from "../workspaceTypes";

export function OverviewPanel({
  projects,
  renders,
}: {
  projects: ProjectEntryData[];
  renders: RenderItem[];
}) {
  return (
    <>
      <div className="font-medium text-foreground">工程</div>
      {projects.length === 0 ? (
        <div>沙箱内还没有 HyperFrames 工程——在对话里描述你想做的视频即可开始。</div>
      ) : (
        projects.map((p) => (
          <div key={p.dir} className="py-0.5 truncate" title={p.dir}>
            📁 {p.title}
            {p.title !== p.dir && (
              <span className="ml-2 text-[10px] text-foreground-faint font-mono">{p.dir}</span>
            )}
          </div>
        ))
      )}
      <div className="font-medium text-foreground pt-2">成片（{renders.length}）</div>
      {renders.length === 0 ? (
        <div>还没有渲染产物：方案确认后我会渲染正片到 renders/。</div>
      ) : (
        renders.slice(0, 5).map((r) => (
          <div key={r.id} className="py-0.5">
            ▶ {r.name} · {formatBytes(r.sizeBytes)}
          </div>
        ))
      )}
    </>
  );
}
