import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertPathWithinWorkspace } from "./index";

/** realpath 守卫语义单测（S1）：sandbox/diagram 两消费方共用的全平台唯一实现 */
describe("assertPathWithinWorkspace（realpath 守卫）", () => {
  let root: string;
  let outside: string;
  beforeAll(async () => {
    // macOS /tmp 本身是软链 → mkdtempSync 产物天然带真实路径，先造一个「root 是软链」的形态
    const real = await fs.mkdtemp(path.join(os.tmpdir(), "fs-guard-real-"));
    const linkRoot = path.join(os.tmpdir(), `fs-guard-link-${Date.now()}`);
    await fs.symlink(real, linkRoot, "dir");
    root = linkRoot;
    outside = await fs.mkdtemp(path.join(os.tmpdir(), "fs-guard-outside-"));
    await fs.writeFile(path.join(outside, "secret.txt"), "top-secret");
  });
  afterAll(async () => {
    await fs.rm(root, { force: true, recursive: true });
    await fs.rm(outside, { force: true, recursive: true });
  });

  it("合法相对路径：返回词法路径（root 为软链时保持调用方形态）", async () => {
    const p = await assertPathWithinWorkspace(root, "project/a.txt");
    expect(p).toBe(path.join(root, "project", "a.txt"));
  });

  it("root 自身是软链：合法绝对路径（realpath 形态）放行", async () => {
    const real = await fs.realpath(root);
    const p = await assertPathWithinWorkspace(root, path.join(real, "b.txt"));
    expect(p.startsWith(real)).toBe(true);
  });

  it("工作区内预置软链指向外部 → read 逃逸被拒（S1 负例）", async () => {
    const link = path.join(root, "escape.txt");
    await fs.symlink(path.join(outside, "secret.txt"), link);
    await expect(assertPathWithinWorkspace(root, "escape.txt")).rejects.toThrow(/越权访问/);
  });

  it("父目录是软链的新建文件 → 写逃逸被拒（S1 负例：父目录链）", async () => {
    const dirLink = path.join(root, "escape-dir");
    await fs.symlink(outside, dirLink, "dir");
    await expect(
      assertPathWithinWorkspace(root, path.join("escape-dir", "new.txt")),
    ).rejects.toThrow(/越权访问/);
  });

  it("软链套软链（多级祖先）→ 仍被拒", async () => {
    const lvl1 = path.join(root, "lvl1");
    await fs.symlink(outside, lvl1, "dir");
    await expect(
      assertPathWithinWorkspace(root, path.join("lvl1", "lvl2", "new.txt")),
    ).rejects.toThrow(/越权访问/);
  });

  it("多级缺失父目录：拼回路径次序正确（父 → 叶，无 reverse 颠倒）", async () => {
    const p = await assertPathWithinWorkspace(
      root,
      path.join("lvl-a", "lvl-b", "new.txt"),
    );
    expect(p).toBe(path.join(root, "lvl-a", "lvl-b", "new.txt"));
  });

  it("不存在的普通新建文件：放行并返回拼回路径", async () => {
    const p = await assertPathWithinWorkspace(root, "project/new-deep/ok.txt");
    expect(p).toContain("new-deep");
  });

  it("绝对路径指外部 → 拒绝", async () => {
    await expect(
      assertPathWithinWorkspace(root, path.join(outside, "secret.txt")),
    ).rejects.toThrow(/越权访问/);
  });
});
