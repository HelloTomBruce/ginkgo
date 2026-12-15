import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";

vi.mock("../cliBridge", () => ({
  spawnCliProcess: vi.fn(),
  runHyperframes: vi.fn(),
  killProcessTree: vi.fn(),
}));

import { spawnCliProcess } from "../cliBridge";
import { ensurePreviewLink, HYPERFRAMES_PREVIEW_ARGS } from "./previewSession";

describe("HyperFrames 预览启动不主动弹窗", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("启动参数固定带 --no-open，避免 CLI 自动打开系统浏览器", () => {
    expect(HYPERFRAMES_PREVIEW_ARGS).toContain("preview");
    expect(HYPERFRAMES_PREVIEW_ARGS).toContain("--background");
    expect(HYPERFRAMES_PREVIEW_ARGS).toContain("--no-open");
  });

  it("ensurePreviewLink 以 --no-open 启动预览服务并返回链接", async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      exitCode: number | null;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    vi.mocked(spawnCliProcess).mockImplementation(async () => {
      setTimeout(() => {
        child.stdout.emit("data", "Preview: http://127.0.0.1:4567/#project/demo\n");
        child.exitCode = 0;
      }, 0);
      return child as never;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true }) as Response)
    );

    const result = await ensurePreviewLink("sess-no-open-test", "/tmp/video-demo");
    expect(result?.url).toContain("http://127.0.0.1:4567/");
    expect(spawnCliProcess).toHaveBeenCalledWith(
      expect.arrayContaining(["--no-open"]),
      "/tmp/video-demo",
      "sess-no-open-test"
    );
    vi.unstubAllGlobals();
  });
});
