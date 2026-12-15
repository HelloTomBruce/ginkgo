import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CliBridge, packageNameForBin, resolveBinExecutable } from "./cliBridge";

/**
 * 不依赖本仓 node_modules 的具体内容（旧用例断言 vite 被 hoist 到根目录，
 * pnpm 结构一变就红）。改为在临时目录里构造 node_modules/.bin 现场。
 */
describe("CliBridge 本地 bin 寻址与降级防护", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-clibridge-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  async function makeFakeBin(dir: string, name: string): Promise<string> {
    const binDir = path.join(dir, "node_modules", ".bin");
    await fs.mkdir(binDir, { recursive: true });
    const binPath = path.join(binDir, name);
    await fs.writeFile(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return binPath;
  }

  it("优先解析指定工作目录下的 node_modules/.bin", async () => {
    const expected = await makeFakeBin(tmpDir, "demo-tool");
    expect(resolveBinExecutable("demo-tool", tmpDir)).toBe(expected);
  });

  it("命令完全不存在时回退为裸命令名（交给 PATH）", () => {
    expect(resolveBinExecutable("non_existent_tool_12345")).toBe(
      "non_existent_tool_12345"
    );
  });

  it("指定目录无该 bin 时不会误报命中", async () => {
    await makeFakeBin(tmpDir, "another-tool");
    expect(resolveBinExecutable("demo-tool", tmpDir)).not.toContain(tmpDir);
  });

  it("执行不存在的命令触发 ENOENT 时，返回自愈指引而不是崩溃（退出码 127）", async () => {
    const res = await CliBridge.runCommand("completely_fake_cli_xyz_999", [
      "--version",
    ]);
    expect(res.code).toBe(127);
    expect(res.stderr).toContain("[依赖缺失]");
    expect(res.stderr).toContain("completely_fake_cli_xyz_999");
    expect(res.stderr).toContain("npm install -g");
  });

  it("serveDesignSystem 把 CLI 的 JSON 错误规整为可读 message（不把转义 JSON 丢给 UI）", async () => {
    const spy = vi.spyOn(CliBridge, "runCommand").mockResolvedValueOnce({
      code: 1,
      stdout: "",
      stderr: JSON.stringify({
        error: "NOT_A_DESIGN_SYSTEM",
        message:
          "project/design-system.json is missing or not a valid design system index",
      }),
    } as Awaited<ReturnType<typeof CliBridge.runCommand>>);

    const res = await CliBridge.serveDesignSystem(tmpDir);
    expect(res.error).toBe(
      "project/design-system.json is missing or not a valid design system index"
    );
    spy.mockRestore();
  });

  it("checkDesignSystem 透传 problems/issues/notes", async () => {
    const spy = vi.spyOn(CliBridge, "runCommand").mockResolvedValueOnce({
      code: 1,
      stdout: JSON.stringify({
        problems: 1,
        issues: [
          { file: "tokens.json", message: "color.tokens must be a list" },
        ],
        notes: [{ file: "components/Cover/preview.html", message: "missing" }],
      }),
      stderr: "",
    } as Awaited<ReturnType<typeof CliBridge.runCommand>>);

    const res = await CliBridge.checkDesignSystem(tmpDir);
    expect(res.problems).toBe(1);
    expect(res.issues?.[0]?.message).toBe("color.tokens must be a list");
    expect(res.notes?.[0]?.file).toBe("components/Cover/preview.html");
    spy.mockRestore();
  });

  it("已知设计 CLI 的 bin 名映射到真实可安装的 scoped 包名（未知 bin 原样返回）", () => {
    expect(packageNameForBin("claude-design")).toBe("@hl/claude-design");
    expect(packageNameForBin("claude-design-system")).toBe(
      "@hl/claude-design-system"
    );
    expect(packageNameForBin("claude-data")).toBe("@hl/claude-data");
    expect(packageNameForBin("non_existent_tool_12345")).toBe(
      "non_existent_tool_12345"
    );
  });
});
