"use client";

/** 成片 Tab：渲染产物列表（下载链接 + 内嵌播放器）。 */
import { formatBytes, workspaceFileUrl, type RenderItem } from "../workspaceTypes";

export function RendersPanel({
  renders,
  appId,
  sessionId,
}: {
  renders: RenderItem[];
  appId: string;
  sessionId: string;
}) {
  return (
    <div className="flex flex-col gap-4">
      {renders.length === 0 ? (
        <div>还没有渲染产物：方案确认后我会渲染正片到 renders/。</div>
      ) : (
        renders.map((r) => {
          const url = workspaceFileUrl(appId, sessionId, r.path);
          return (
            <div key={r.id} className="flex flex-col gap-1.5">
              <div className="flex items-baseline gap-2">
                <span className="font-medium text-foreground">{r.name}</span>
                <span className="text-[11px]">{formatBytes(r.sizeBytes)}</span>
                {url && (
                  <a href={url} download={r.name} className="text-brand-fg text-[11px] hover:underline">
                    下载
                  </a>
                )}
              </div>
              {url && (
                // 沙箱产物经宿主只读投影直出（raw MIME 白名单含 video/mp4，Range 206 已支持）
                <video
                  controls
                  src={url}
                  className="w-full max-h-72 rounded-lg bg-black"
                />
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
