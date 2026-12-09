import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deriveVideoStage } from "./tools";
import { parseCheckErrorCount } from "../cliBridge";

/**
 * 工程阶段推导（状态即产物）与 render lint 预检解析（纯 fs/纯函数）。
 */
describe("deriveVideoStage（状态即产物）", () => {
  let sandbox: string;

  beforeAll(async () => {
    sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-stage-"));
  });

  afterAll(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
  });

  it("空沙箱 → plan（下一步：对齐方案）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-plan-"));
    try {
      const r = deriveVideoStage(dir);
      expect(r.stage).toBe("plan");
      expect(r.nextAction).toContain("方案卡");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("仅 index.html → styleframe", async () => {
    const p = path.join(sandbox, "styleframe-proj");
    await fs.mkdir(p, { recursive: true });
    await fs.writeFile(path.join(p, "index.html"), "<html></html>");
    const r = deriveVideoStage(sandbox);
    expect(r.stage).toBe("styleframe");
    expect(r.facts.project).toBe(true);
  });

  it("+compositions → built，阻塞项含关键帧未出", async () => {
    const p = path.join(sandbox, "built-proj");
    await fs.mkdir(path.join(p, "compositions"), { recursive: true });
    await fs.writeFile(path.join(p, "index.html"), "<html></html>");
    await fs.writeFile(path.join(p, "compositions", "s1.html"), "<div/>");
    const r = deriveVideoStage(sandbox);
    expect(r.stage).toBe("built");
    expect(r.blockers.join()).toContain("关键帧未出");
  });

  it("+storyboard 3 帧 → storyboarded", async () => {
    const p = path.join(sandbox, "sb-proj");
    await fs.mkdir(path.join(p, "compositions"), { recursive: true });
    await fs.mkdir(path.join(p, "storyboard"), { recursive: true });
    await fs.writeFile(path.join(p, "index.html"), "<html></html>");
    await fs.writeFile(path.join(p, "compositions", "s1.html"), "<div/>");
    for (const n of ["kf1.png", "kf2.png", "kf3.png"]) {
      await fs.writeFile(path.join(p, "storyboard", n), "png");
    }
    const r = deriveVideoStage(sandbox);
    expect(r.stage).toBe("storyboarded");
  });

  it("+renders → rendered；check 报告有 error 时阻塞项可见", async () => {
    const p = path.join(sandbox, "done-proj");
    await fs.mkdir(path.join(p, "renders"), { recursive: true });
    await fs.mkdir(path.join(p, ".hyperframes", "artifacts", "checks"), { recursive: true });
    await fs.writeFile(path.join(p, "index.html"), "<html></html>");
    await fs.writeFile(path.join(p, "renders", "final.mp4"), "mp4");
    await fs.writeFile(
      path.join(p, ".hyperframes", "artifacts", "checks", "latest.json"),
      JSON.stringify({ lint: { ok: false, errorCount: 3 } })
    );
    const r = deriveVideoStage(sandbox);
    expect(r.stage).toBe("rendered");
    expect(r.facts.lintErrorCount).toBe(3);
    expect(r.blockers.join()).toContain("3 个 error");
  });
});

describe("parseCheckErrorCount（render 预检解析）", () => {
  it("解析 lint.errorCount", () => {
    expect(parseCheckErrorCount('{"lint":{"ok":false,"errorCount":2}}')).toBe(2);
    expect(parseCheckErrorCount('{"lint":{"ok":true,"errorCount":0}}')).toBe(0);
  });

  it("容错 CLI 横幅：截取首个 { 到末个 }", () => {
    expect(parseCheckErrorCount('banner line\n{"lint":{"errorCount":1}}\ntrailer')).toBe(1);
  });

  it("不可解析 → null（预检按无法完成处理）", () => {
    expect(parseCheckErrorCount("No composition found")).toBeNull();
    expect(parseCheckErrorCount("")).toBeNull();
  });
});
