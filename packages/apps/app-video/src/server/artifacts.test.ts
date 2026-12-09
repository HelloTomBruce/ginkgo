import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildSemanticLabels,
  listProjectDirs,
  listVideoRenders,
  listVideoSnapshots,
} from "./artifacts";

/**
 * 产物走查与语义标签（纯 fs 函数，临时目录夹具，不触网、不 spawn）。
 */
describe("artifacts 产物走查", () => {
  let sandbox: string;

  beforeAll(async () => {
    sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-artifacts-"));
    // 工程 1：renders + storyboard + compositions（语义标签素材）
    const p1 = path.join(sandbox, "intro-video");
    await fs.mkdir(path.join(p1, "renders"), { recursive: true });
    await fs.mkdir(path.join(p1, "storyboard"), { recursive: true });
    await fs.mkdir(path.join(p1, "compositions"), { recursive: true });
    await fs.writeFile(path.join(p1, "index.html"), '<html data-composition-id="main" data-composition-variables=\'[{"id":"headline","default":"你好 Ginkgo"}]\'></html>');
    await fs.writeFile(path.join(p1, "compositions", "intro.html"), '<div data-composition-id="intro"></div>');
    await fs.writeFile(path.join(p1, "renders", "final.mp4"), "mp4-bytes");
    await fs.writeFile(path.join(p1, "storyboard", "kf1-hook.png"), "png");
    await fs.writeFile(path.join(p1, "storyboard", "kf2.png"), "png");
    // 工程 2：根级 PNG（契约收敛后不扫描工程根——素材/风格帧都不混入快照）
    const p2 = path.join(sandbox, "promo");
    await fs.mkdir(p2, { recursive: true });
    await fs.writeFile(path.join(p2, "index.html"), "<html></html>");
    await fs.writeFile(path.join(p2, "look-frame.png"), "png");
    // 噪声：非快照命名的素材 PNG 不应混入
    await fs.writeFile(path.join(p2, "asset-logo.png"), "png");
    // 噪声：node_modules 跳过
    const nm = path.join(sandbox, "intro-video", "node_modules", "somepkg");
    await fs.mkdir(nm, { recursive: true });
    await fs.writeFile(path.join(nm, "index.html"), "<html></html>");
  });

  afterAll(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
  });

  it("listProjectDirs：发现两个工程，跳过 node_modules", () => {
    const dirs = listProjectDirs(sandbox).map((d) => path.basename(d));
    expect(dirs).toContain("intro-video");
    expect(dirs).toContain("promo");
    expect(dirs).toHaveLength(2);
  });

  it("listVideoRenders：枚举 renders/*.mp4，路径为沙箱相对形态", () => {
    const items = listVideoRenders(sandbox);
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("final.mp4");
    expect(items[0].type).toBe("video");
    expect(items[0].sizeBytes).toBeGreaterThan(0);
    // 协议约定：不向浏览器泄露沙箱绝对路径（id/path 均为相对形态）
    expect(items[0].path).toBe("intro-video/renders/final.mp4");
    expect(items[0].id).toBe("intro-video/renders/final.mp4");
    expect(items[0].path).not.toContain(os.tmpdir());
  });

  it("listVideoSnapshots：只认 storyboard/ 与 snapshots/ 专用目录（工程根素材永不混入）", () => {
    const items = listVideoSnapshots(sandbox);
    const names = items.map((i) => i.name);
    expect(names).toContain("kf1-hook.png");
    expect(names).toContain("kf2.png");
    // 契约收敛后：工程根的 PNG（无论命名）一律不扫描——look-frame.png 与
    // asset-logo.png 都在工程根，均不应出现
    expect(names).not.toContain("look-frame.png");
    expect(names).not.toContain("asset-logo.png");
    expect(items.every((i) => i.type === "image")).toBe(true);
    expect(items.every((i) => (i.path ?? "").includes("storyboard/") || (i.path ?? "").includes("snapshots/"))).toBe(true);
  });

  it("buildSemanticLabels：composition-id + 标题文案，多键别名", () => {
    const labels = buildSemanticLabels(path.join(sandbox, "intro-video"));
    // index.html：composition-id + 变量标题拼合
    expect(labels["index.html"]).toBe("main · 你好 Ginkgo");
    // 场景：composition-id
    expect(labels["compositions/intro.html"]).toBe("intro");
    expect(labels["intro.html"]).toBe("intro"); // 裸文件名别名
  });

  it("空沙箱：全部返回空数组", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-empty-"));
    try {
      expect(listProjectDirs(empty)).toEqual([]);
      expect(listVideoRenders(empty)).toEqual([]);
      expect(listVideoSnapshots(empty)).toEqual([]);
    } finally {
      await fs.rm(empty, { recursive: true, force: true });
    }
  });
});

describe("产物协议接线防漂移（T0-10）", () => {
  it("install 契约声明 listArtifacts 且指向 artifacts.ts 的单一实现", async () => {
    const { videoInstallPackage } = await import("../install");
    const { listVideoArtifacts } = await import("./artifacts");
    expect(videoInstallPackage.server.listArtifacts).toBe(listVideoArtifacts);
    // refreshArtifact 显式缓议：compute-only 探测落地前不得半接线
    expect(videoInstallPackage.server.refreshArtifact).toBeUndefined();
  });
});
