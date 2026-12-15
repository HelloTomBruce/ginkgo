"use client";

/** 故事板 Tab：关键帧网格（点击进灯箱）。展示型组件。 */
import { workspaceFileUrl, type SnapshotItem } from "../workspaceTypes";

export function StoryboardPanel({
  snapshots,
  appId,
  sessionId,
  onOpenLightbox,
}: {
  snapshots: SnapshotItem[];
  appId: string;
  sessionId: string;
  onOpenLightbox: (index: number) => void;
}) {
  return (
    <div>
      <div className="font-medium text-foreground mb-2">关键帧 / 快照（{snapshots.length}）</div>
      {snapshots.length === 0 ? (
        <div>
          暂无关键帧：调用 video_snapshot_strip 生成故事板关键帧（project/storyboard/），或用 video_snapshot 生成单帧快照（project/snapshots/），生成后会自动显示在这里。
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {snapshots.map((s, i) => (
            <div key={s.id} className="flex flex-col gap-1 min-w-0">
              {s.path && (
                // 沙箱文件只读投影：/api/workspace raw 直出位图（宿主白名单内格式）。
                // IIFE 插件无 next 运行时上下文，next/image 不可用，豁免 no-img-element。
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={workspaceFileUrl(appId, sessionId, s.path)}
                  alt={s.name}
                  loading="lazy"
                  onClick={() => onOpenLightbox(i)}
                  className="w-full rounded-md border border-border cursor-pointer hover:opacity-80 transition-opacity"
                  title="点击放大查看"
                />
              )}
              <span className="text-2xs truncate" title={s.name}>
                {s.name}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
