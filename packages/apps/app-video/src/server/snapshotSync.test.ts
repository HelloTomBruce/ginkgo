import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  backfillCurrentRevisionSnapshots,
  currentRevisionSnapshotImages,
  listCacheSnapshotPngs,
  syncSnapshotFiles,
} from "./snapshotSync";
import { listVideoSnapshots } from "./artifacts";

function png(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "png");
}

describe("snapshot 缓存同步", () => {
  let root: string;
  let project: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "video-snap-"));
    project = path.join(root, "demo");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, "index.html"), "<html data-duration='10'></html>");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("递归列出缓存里按 run-id 分目录的 PNG", () => {
    png(path.join(project, ".hyperframes/artifacts/snapshots/run-1/frame-00-at-1s.png"));
    png(path.join(project, ".hyperframes/artifacts/snapshots/run-2/deeper/frame-00-at-5s.png"));
    const files = listCacheSnapshotPngs(project);
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.endsWith(".png"))).toBe(true);
  });

  it("同步到 storyboard 时清旧替换；同步到 snapshots 时合并", () => {
    const src1 = path.join(project, "cache/a.png");
    const src2 = path.join(project, "cache/b.png");
    png(src1);
    png(src2);
    const oldStoryboard = path.join(project, "storyboard/old.png");
    png(oldStoryboard);

    const copied = syncSnapshotFiles(project, "storyboard", [src1, src2], { clear: true });
    expect(copied.sort()).toEqual(["storyboard/a.png", "storyboard/b.png"]);
    expect(fs.existsSync(oldStoryboard)).toBe(false);

    const merged = syncSnapshotFiles(project, "snapshots", [src1]);
    expect(merged).toEqual(["snapshots/a.png"]);
    expect(fs.existsSync(path.join(project, "snapshots/a.png"))).toBe(true);
  });

  it("历史快照自愈：只回填当前 revision，按时间点去重并拒绝越界路径", () => {
    const rev = "rev-current";
    const run1 = path.join(project, ".hyperframes/artifacts/snapshots/run-1");
    const run2 = path.join(project, ".hyperframes/artifacts/snapshots/run-2");
    const older = path.join(project, ".hyperframes/artifacts/snapshots/run-old");
    png(path.join(run1, "frame-00-at-2s.png"));
    png(path.join(run2, "frame-00-at-5s.png"));
    png(path.join(run2, "frame-01-at-2s.png"));
    png(path.join(older, "old.png"));
    const outside = path.join(root, "outside.png");
    png(outside);

    fs.writeFileSync(
      path.join(project, ".hyperframes/video-state.json"),
      JSON.stringify({
        currentRevision: rev,
        snapshots: {
          revisions: {
            [rev]: [
              { image: path.join(run1, "frame-00-at-2s.png"), time: 2, createdAt: 1 },
              { image: path.join(run2, "frame-01-at-2s.png"), time: 2, createdAt: 2 },
              { image: path.join(run2, "frame-00-at-5s.png"), time: 5, createdAt: 3 },
              { image: outside, time: 9, createdAt: 4 },
            ],
            "rev-old": [
              { image: path.join(older, "old.png"), time: 1, createdAt: 0 },
            ],
          },
        },
      })
    );

    const images = currentRevisionSnapshotImages(project);
    expect(images).toHaveLength(2);
    expect(images[0]).toContain("frame-01-at-2s.png");
    expect(images[1]).toContain("frame-00-at-5s.png");

    const copied = backfillCurrentRevisionSnapshots(project);
    expect(copied).toHaveLength(2);
    expect(copied.every((rel) => rel.startsWith("snapshots/"))).toBe(true);

    const listed = listVideoSnapshots(root);
    expect(listed.map((item) => item.path).sort()).toEqual(
      copied.map((rel) => `demo/${rel}`).sort()
    );
  });
});
