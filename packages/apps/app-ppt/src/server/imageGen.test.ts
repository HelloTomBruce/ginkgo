import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">' +
  '<rect width="640" height="360" fill="#f6f8f7"/>' +
  '<circle cx="320" cy="180" r="80" fill="#d93a2b"/>' +
  '<rect x="60" y="60" width="120" height="40" fill="#111111"/></svg>';

async function toolWith(sandbox: string) {
  const { buildGenerateImageTool } = await import("./imageGen");
  return buildGenerateImageTool(sandbox);
}

describe("generate_image SVG 栅格化配图工具", () => {
  let sandbox: string;
  beforeEach(async () => {
    sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-imggen-"));
  });
  afterEach(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
  });

  it("SVG → PNG 落盘 assets/ 且返回可引用路径", async () => {
    const tool = await toolWith(sandbox);
    const result = (await tool.execute!(
      { name: "arch-diagram", svg: SAMPLE_SVG },
      { messages: [], toolCallId: "t1" }
    )) as { success: boolean; path: string; bytes: number };

    expect(result.success).toBe(true);
    expect(result.path).toBe("assets/arch-diagram.png");
    const buf = await fs.readFile(path.join(sandbox, result.path));
    expect(buf.subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    expect(result.bytes).toBeGreaterThan(100);
  });

  it("非法 svg（无 <svg> 标记）收敛为 toolFailure", async () => {
    const tool = await toolWith(sandbox);
    const result = (await tool.execute!(
      { name: "bad", svg: "不是 svg 内容" },
      { messages: [], toolCallId: "t2" }
    )) as { error?: string };
    expect(JSON.stringify(result)).toContain("generate_image");
  });

  it("文件名危险字符被清洗（防穿越）", async () => {
    const tool = await toolWith(sandbox);
    const result = (await tool.execute!(
      { name: "../../evil", svg: SAMPLE_SVG },
      { messages: [], toolCallId: "t3" }
    )) as { success: boolean; path: string };
    expect(result.success).toBe(true);
    expect(result.path).not.toContain("..");
    expect(result.path.startsWith("assets/")).toBe(true);
  });
});
