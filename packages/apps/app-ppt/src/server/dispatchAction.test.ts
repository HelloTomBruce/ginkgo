import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { dispatchPptAction } from "./dispatchAction";
import type { AppActionContext } from "@ginkgolab/app-sdk";

describe("dispatchPptAction 动作分发", () => {
  let workspaceDir: string;
  let ctx: AppActionContext;

  const writeDeck = async (
    name: string,
    files: Array<{ file: string; mtimeMs?: number }>
  ) => {
    await fs.mkdir(path.join(workspaceDir, "decks"), { recursive: true });
    for (const { file, mtimeMs } of files) {
      const abs = path.join(workspaceDir, "decks", file);
      await fs.writeFile(abs, "placeholder", "utf-8");
      if (typeof mtimeMs === "number") {
        const t = new Date(mtimeMs);
        await fs.utimes(abs, t, t);
      }
    }
    void name;
  };

  beforeAll(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-action-"));
    ctx = { appId: "ppt", sessionId: "sess-action-1", workspaceDir } as AppActionContext;

    const now = Date.now();
    // deck A：spec 比 html 新 → 待重编译
    await writeDeck("a", [
      { file: "a.html", mtimeMs: now - 60_000 },
      { file: "a.spec.json", mtimeMs: now },
      { file: "a.pptx", mtimeMs: now - 60_000 },
    ]);
    // deck B：三件套齐全且 html 比 spec 新 → 无需编译
    await writeDeck("b", [
      { file: "b.spec.json", mtimeMs: now - 120_000 },
      { file: "b.html", mtimeMs: now - 30_000 },
      { file: "b.pptx", mtimeMs: now - 30_000 },
    ]);
    // deck C：仅 spec（从未编译）
    await writeDeck("c", [{ file: "c.spec.json", mtimeMs: now - 5_000 }]);
  });

  afterAll(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  it("deck_status 聚合三件套分组与待编译标记", async () => {
    const result = (await dispatchPptAction("deck_status", {}, ctx)) as {
      decksDir: string;
      total: number;
      decks: Array<{
        deckId: string;
        spec: { path: string } | null;
        html: { path: string } | null;
        pptx: { path: string } | null;
        needsCompile: boolean;
      }>;
    };

    expect(result.decksDir).toBe("decks");
    expect(result.total).toBe(3);
    const byId = new Map(result.decks.map((d) => [d.deckId, d]));

    const a = byId.get("a");
    expect(a?.needsCompile).toBe(true);
    expect(a?.spec?.path).toBe("decks/a.spec.json");
    expect(a?.pptx?.path).toBe("decks/a.pptx");

    const b = byId.get("b");
    expect(b?.needsCompile).toBe(false);

    const c = byId.get("c");
    expect(c?.html).toBeNull();
    expect(c?.needsCompile).toBe(true);
    // 最近更新的 deck 排前（a 的 spec mtime = now 为最新）
    expect(result.decks[0]?.deckId).toBe("a");
  });

  it("空沙箱返回空集（空态而非错误）", async () => {
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-empty-"));
    try {
      const result = (await dispatchPptAction(
        "deck_status",
        {},
        { ...ctx, workspaceDir: emptyDir } as AppActionContext
      )) as { decks: unknown[]; total: number };
      expect(result.decks).toEqual([]);
      expect(result.total).toBe(0);
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true });
    }
  });

  it("payload.dir 路径穿越被收敛为 toolFailure", async () => {
    const result = (await dispatchPptAction(
      "deck_status",
      { dir: "../../etc" },
      ctx
    )) as { error?: string; message?: string };
    // toolFailure 形态：error 带 [toolName] 前缀
    expect(JSON.stringify(result)).toContain("deck_status");
  });

  it("未知动作抛错（宿主按未实现语义回包）", async () => {
    await expect(dispatchPptAction("nope", {}, ctx)).rejects.toThrow(/Unknown ppt action/);
  });

  it("归并 -layouts-preview.html 到主 deck preview 字段，且缺 pptx 时 needsCompile 为 true", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-preview-"));
    try {
      const now = Date.now();
      await fs.mkdir(path.join(dir, "decks"), { recursive: true });
      await fs.writeFile(path.join(dir, "decks", "d1.spec.json"), "{}", "utf-8");
      await fs.writeFile(path.join(dir, "decks", "d1.html"), "<html/>", "utf-8");
      await fs.writeFile(path.join(dir, "decks", "d1-layouts-preview.html"), "<html/>", "utf-8");
      await fs.utimes(path.join(dir, "decks", "d1.spec.json"), new Date(now - 10_000), new Date(now - 10_000));
      await fs.utimes(path.join(dir, "decks", "d1.html"), new Date(now), new Date(now));

      const res = (await dispatchPptAction("deck_status", {}, { ...ctx, workspaceDir: dir })) as {
        total: number;
        decks: Array<{ deckId: string; preview?: { path: string }; pptx: unknown; needsCompile: boolean }>;
      };
      expect(res.total).toBe(1);
      expect(res.decks[0]?.deckId).toBe("d1");
      expect(res.decks[0]?.preview?.path).toBe("decks/d1-layouts-preview.html");
      expect(res.decks[0]?.pptx).toBeNull();
      expect(res.decks[0]?.needsCompile).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("payload.dir 指向合法自定义子目录时实际扫描该目录", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-subdir-"));
    try {
      await fs.mkdir(path.join(dir, "custom-decks"), { recursive: true });
      await fs.writeFile(path.join(dir, "custom-decks", "sub.spec.json"), "{}", "utf-8");
      const res = (await dispatchPptAction(
        "deck_status",
        { dir: "custom-decks" },
        { ...ctx, workspaceDir: dir }
      )) as { decksDir: string; total: number; decks: Array<{ deckId: string; spec: { path: string } | null }> };
      expect(res.decksDir).toBe("custom-decks");
      expect(res.total).toBe(1);
      expect(res.decks[0]?.spec?.path).toBe("custom-decks/sub.spec.json");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
