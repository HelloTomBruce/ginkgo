import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { initializeDesignSystem } from "./designSystemInit";

describe("initializeDesignSystem", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "design-system-init-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("创建合法的 v3 files 索引、列表格式 tokens 骨架与 README", async () => {
    const result = await initializeDesignSystem(tempDir, {
      title: "Acme DS",
      namespace: "Acme",
    });
    expect(result.success).toBe(true);
    expect(result.alreadyInitialized).toBeUndefined();

    const index = JSON.parse(
      await fs.readFile(path.join(tempDir, "project", "design-system.json"), "utf-8")
    );
    expect(index.v).toBe(3);
    expect(index.layout).toBe("files");
    expect(index.createdOnFiles).toEqual({ v: 1, at: expect.any(String) });
    expect(index.title).toBe("Acme DS");
    expect(index.namespace).toBe("Acme");

    const tokens = JSON.parse(
      await fs.readFile(path.join(tempDir, "project", "tokens.json"), "utf-8")
    );
    expect(Array.isArray(tokens.color.tokens)).toBe(true);
    expect(tokens.color.themes[0].id).toBe("light");
    expect(Array.isArray(tokens.spacing.tokens)).toBe(true);
    expect(Array.isArray(tokens.radius.tokens)).toBe(true);
    // 不把 tokens 嵌进索引（页面读不到）
    expect(index.tokens).toBeUndefined();

    const readme = await fs.readFile(
      path.join(tempDir, "project", "README.md"),
      "utf-8"
    );
    expect(readme).toContain("# Acme DS");
  });

  it("已有合法索引时不覆盖（幂等）", async () => {
    await initializeDesignSystem(tempDir, { title: "Acme DS" });
    const indexPath = path.join(tempDir, "project", "design-system.json");
    const before = await fs.readFile(indexPath, "utf-8");

    const again = await initializeDesignSystem(tempDir, { title: "Changed Title" });
    expect(again.success).toBe(true);
    expect(again.alreadyInitialized).toBe(true);
    expect(await fs.readFile(indexPath, "utf-8")).toBe(before);
  });

  it("已有旧式 Tokens-only design-system.json 时返回修复指引且不覆盖", async () => {
    const projectDir = path.join(tempDir, "project");
    await fs.mkdir(projectDir, { recursive: true });
    const legacy = JSON.stringify({ name: "Legacy", color: { brand: "#f00" } });
    const legacyPath = path.join(projectDir, "design-system.json");
    await fs.writeFile(legacyPath, legacy, "utf-8");

    const result = await initializeDesignSystem(tempDir, { title: "Acme DS" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("tokens.json");
    expect(await fs.readFile(legacyPath, "utf-8")).toBe(legacy);
  });

  it("非法 namespace 被拒绝", async () => {
    const result = await initializeDesignSystem(tempDir, {
      title: "Acme DS",
      namespace: "not valid!",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("namespace");
  });
});
