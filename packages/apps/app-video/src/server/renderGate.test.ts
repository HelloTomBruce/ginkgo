import { afterEach, describe, expect, it, vi } from "vitest";
import fs, { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";

/**
 * video_render 渲染门禁（产物事实硬门禁）：
 * 1. storyboard/ 无关键帧 → 拒绝（关键帧是用户确认渲染的依据，防 strip+render 连发冲掉 L3 确认节点）；
 * 2. storyboard/ 有关键帧 → 放行；
 * 3. skipStoryboard=true 逃生门 → 无关键帧也放行（用户明确跳过关键帧确认）。
 *
 * mock 面：cliBridge.runHyperframes 换成 check 全绿输出（lint 门禁固定通过，
 * 让 storyboard 分支可达）；node:child_process.spawn 换 FakeChild（render
 * 后台作业不触真进程）。
 */
const spawnMock = vi.fn();
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: (...args: unknown[]) => spawnMock(...(args as unknown[])) };
});

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  kill = vi.fn(() => true);
}
spawnMock.mockImplementation(() => new FakeChild());

vi.mock("../cliBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cliBridge")>();
  return {
    ...actual,
    runHyperframes: vi.fn(async () => ({
      stdout: JSON.stringify({ lint: { errorCount: 0 } }),
      stderr: "",
      exitCode: 0,
    })),
  };
});

const { getVideoTools } = await import("./tools");

let dir: string;

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function getRenderTool() {
  const tools = (await getVideoTools({
    appId: "video",
    sessionId: "sess-gate",
    mode: "build",
    workspace: { appId: "video", sessionId: "sess-gate", sandboxDir: dir },
  })) as Record<string, { execute: (args: Record<string, unknown>) => Promise<unknown> }>;
  return tools.video_render;
}

describe("video_render 渲染门禁", () => {
  it("storyboard/ 无关键帧 → 拒绝并提示先出故事板", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    const render = await getRenderTool();
    const r = (await render.execute({})) as { success?: boolean; error?: string };
    expect(r.success).toBe(false);
    expect(r.error).toContain("storyboard/ 下还没有关键帧");
    expect(r.error).toContain("video_snapshot_strip");
  });

  it("storyboard/ 有关键帧 → 放行启动渲染", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    mkdirSync(path.join(dir, "storyboard"), { recursive: true });
    writeFileSync(path.join(dir, "storyboard", "frame-00.png"), "fake");
    const render = await getRenderTool();
    const r = (await render.execute({})) as { ok?: boolean; jobId?: string };
    expect(r.ok).toBe(true);
    expect(r.jobId).toBeTruthy();
  });

  it("新鲜度门禁：出帧后源文件有修改 → 拒绝（过期确认物防线）", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    mkdirSync(path.join(dir, "storyboard"), { recursive: true });
    const framePath = path.join(dir, "storyboard", "frame-00.png");
    writeFileSync(framePath, "fake");
    // 源文件 mtime 晚于出帧（改稿发生在 strip 之后）
    const t = Date.now();
    utimesSync(framePath, new Date(t - 60_000), new Date(t - 60_000));
    utimesSync(path.join(dir, "index.html"), new Date(t), new Date(t));
    const render = await getRenderTool();
    const r = (await render.execute({})) as { success?: boolean; error?: string };
    expect(r.success).toBe(false);
    expect(r.error).toContain("关键帧已过期");
    expect(r.error).toContain("video_snapshot_strip");
  });

  it("新鲜度门禁：帧晚于源文件 → 放行（正常 strip 后渲染）", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    mkdirSync(path.join(dir, "storyboard"), { recursive: true });
    const t = Date.now();
    utimesSync(path.join(dir, "index.html"), new Date(t - 60_000), new Date(t - 60_000));
    const framePath = path.join(dir, "storyboard", "frame-00.png");
    writeFileSync(framePath, "fake");
    utimesSync(framePath, new Date(t), new Date(t));
    const render = await getRenderTool();
    const r = (await render.execute({})) as { ok?: boolean };
    expect(r.ok).toBe(true);
  });

  it("新鲜度门禁过期 + skipStoryboard 逃生门 → 放行", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    mkdirSync(path.join(dir, "storyboard"), { recursive: true });
    const framePath = path.join(dir, "storyboard", "frame-00.png");
    writeFileSync(framePath, "fake");
    const t = Date.now();
    utimesSync(framePath, new Date(t - 60_000), new Date(t - 60_000));
    utimesSync(path.join(dir, "index.html"), new Date(t), new Date(t));
    const render = await getRenderTool();
    const r = (await render.execute({ skipStoryboard: true })) as { ok?: boolean };
    expect(r.ok).toBe(true);
  });

  it("skipStoryboard=true 逃生门：无关键帧也放行", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-gate-"));
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    const render = await getRenderTool();
    const r = (await render.execute({ skipStoryboard: true })) as {
      ok?: boolean;
      jobId?: string;
    };
    expect(r.ok).toBe(true);
    expect(r.jobId).toBeTruthy();
  });
});
