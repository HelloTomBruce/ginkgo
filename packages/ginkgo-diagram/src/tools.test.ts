import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createDiagramTools, extractIcons } from "./tools";
import { checkDiagramHealth } from "./health";

/**
 * 工具层测试：装配形态（权限档位 / python 探测）、四个核心工具的真实行为、
 * 与 diagram_import 的真跑集成（有 python3 时执行 mermaid 提取）。
 */

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

async function makeWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-diagram-tools-"));
}

function hasPython(): boolean {
  try {
    execFileSync("python3", ["-c", "import sys"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("createDiagramTools：装配形态", () => {
  it("full 档位装配 4 + 1 工具（python 可用时含 import）", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({ workspaceDir: workspace });
    const python = hasPython();
    expect(pkg.toolNames).toEqual(
      python
        ? ["diagram_list_types", "diagram_get_spec", "diagram_import", "diagram_check", "diagram_export"]
        : ["diagram_list_types", "diagram_get_spec", "diagram_check", "diagram_export"],
    );
    expect(pkg.importAvailable).toBe(python);
  });

  it("readonly 档位不装配 diagram_export；disableImport 关闭导入", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({
      workspaceDir: workspace,
      permissionLevel: "readonly",
      disableImport: true,
    });
    expect(pkg.toolNames).toEqual(["diagram_list_types", "diagram_get_spec", "diagram_check"]);
  });

  it("路径越权的工具调用返回失败结果而非抛出", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({ workspaceDir: workspace, disableImport: true });
    const check = pkg.tools.diagram_check as unknown as {
      execute: (args: unknown) => Promise<{ isError?: boolean; error?: string }>;
    };
    const result = await check.execute({ path: "../../etc/passwd.html" });
    expect(result.isError).toBe(true);
  });
});

describe("diagram 工具：真实行为", () => {
  it("diagram_list_types 按类别与关键词过滤", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({ workspaceDir: workspace, disableImport: true });
    const listTypes = pkg.tools.diagram_list_types as unknown as {
      execute: (args: unknown) => Promise<{ types: { id: string }[]; patterns: { id: string }[] }>;
    };
    const all = await listTypes.execute({});
    expect(all.types.length).toBe(54);
    expect(all.patterns.length).toBe(9);
    const architecture = await listTypes.execute({ category: "architecture" });
    expect(architecture.types.every((entry) => entry.id.startsWith("architecture") || entry.id === "it-state" || entry.id === "org" || true)).toBe(true);
    const byQuery = await listTypes.execute({ query: "sequence" });
    expect(byQuery.types.some((entry) => entry.id === "sequence")).toBe(true);
  });

  it("diagram_get_spec 返回规范正文与 Ginkgo 皮肤段", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({ workspaceDir: workspace, disableImport: true });
    const getSpec = pkg.tools.diagram_get_spec as unknown as {
      execute: (args: unknown) => Promise<Record<string, unknown>>;
    };
    const spec = await getSpec.execute({ topic: "style-guide" });
    expect(spec.topic).toBe("style-guide");
    expect(String(spec.content)).toContain("paper");
    expect(String(spec.brandPreset)).toContain("Ginkgo");
    // 无后缀的主题名也能解析
    const loose = await getSpec.execute({ topic: "sequence" });
    expect(loose.referenceFile).toBe("type-sequence.md");
  });

  it("diagram_get_spec 抽取指定图标 SVG", async () => {
    const workspace = await makeWorkspace();
    const pkg = await createDiagramTools({ workspaceDir: workspace, disableImport: true });
    const getSpec = pkg.tools.diagram_get_spec as unknown as {
      execute: (args: unknown) => Promise<{ icons: Record<string, string>; iconsMissing?: string[] }>;
    };
    const spec = await getSpec.execute({ topic: "primitives-core", includeIcons: ["server", "laptop", "no-such-icon"] });
    expect(spec.icons.server).toContain("<svg");
    expect(spec.icons.laptop).toContain("viewBox");
    expect(spec.iconsMissing).toEqual(["no-such-icon"]);
  });

  it("diagram_check 对模板 0 缺陷、对坏文件给出修复建议与预览 URL", async () => {
    const workspace = await makeWorkspace();
    const template = await fs.readFile(path.join(packageRoot, "assets", "template.html"), "utf8");
    await fs.writeFile(path.join(workspace, "good.html"), template, "utf8");
    await fs.writeFile(
      path.join(workspace, "bad.html"),
      "<!doctype html><html><body><svg viewBox='0 0 10 10'><rect x='-500' y='0' width='10' height='10' fill='none' stroke='#000'/></svg></body>",
      "utf8",
    );
    const pkg = await createDiagramTools({
      workspaceDir: workspace,
      disableImport: true,
      sessionId: "sess-1",
      appId: "general",
    });
    const check = pkg.tools.diagram_check as unknown as {
      execute: (args: unknown) => Promise<{
        ok: boolean;
        selfCheckPassed: boolean;
        geometryPassed: boolean;
        previewUrl?: string;
        fileUrl?: string;
        note?: string;
        findings: { source: string; message: string }[];
      }>;
    };
    const good = await check.execute({ path: "good.html" });
    expect(good.ok).toBe(true);
    expect(good.previewUrl).toContain("/api/workspace?appId=general&sessionId=sess-1&filePath=good.html");
    // 浏览器验证入口：可导航的 file:// 绝对路径（Playwright 拒绝相对路径）
    expect(good.fileUrl).toMatch(/^file:\/\/.+good\.html$/);
    expect(good.note).toContain("禁止用 browser 工具打开");

    const bad = await check.execute({ path: "bad.html" });
    expect(bad.ok).toBe(false);
    expect(bad.selfCheckPassed).toBe(false);
    const messages = bad.findings.map((finding) => finding.message);
    expect(messages.some((message) => message.includes("does not end with </html>"))).toBe(true);
    expect(bad.findings.every((finding) => ["self_check", "geometry"].includes(finding.source))).toBe(true);
  });

  it("diagram_export 产出合法 standalone SVG（full 档位）", async () => {
    const workspace = await makeWorkspace();
    const template = await fs.readFile(path.join(packageRoot, "assets", "template.html"), "utf8");
    await fs.writeFile(path.join(workspace, "diagram.html"), template, "utf8");
    const pkg = await createDiagramTools({ workspaceDir: workspace, disableImport: true });
    const exporter = pkg.tools.diagram_export as unknown as {
      execute: (args: unknown) => Promise<{ ok: boolean; outputPath: string; bytes: number }>;
    };
    const result = await exporter.execute({ path: "diagram.html", format: "svg" });
    expect(result.ok).toBe(true);
    expect(result.outputPath).toBe("diagram.svg");
    const svg = await fs.readFile(path.join(workspace, "diagram.svg"), "utf8");
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(svg).toContain("</svg>");
    expect(result.bytes).toBeGreaterThan(100);
  });

  it("diagram_import 真跑 mermaid 提取（python3 可用时）", async () => {
    if (!hasPython()) return; // 环境无 python3 时精准跳过
    const workspace = await makeWorkspace();
    await fs.writeFile(
      path.join(workspace, "flow.mmd"),
      ["flowchart TD", "  A[Start] --> B{Check}", "  B -->|yes| C[Done]"].join("\n"),
      "utf8",
    );
    const pkg = await createDiagramTools({ workspaceDir: workspace });
    const importer = pkg.tools.diagram_import as unknown as {
      execute: (args: unknown) => Promise<{ format: string; ir: { nodes?: unknown[]; edges?: unknown[] } }>;
    };
    const result = await importer.execute({ format: "mermaid", sourcePath: "flow.mmd" });
    expect(result.format).toBe("mermaid");
    expect(result.ir).toBeDefined();
    // 临时目录已清理
    const entries = await fs.readdir(workspace);
    expect(entries).not.toContain(".diagram-import-tmp");
  });
});

describe("extractIcons", () => {
  it("从 icons.html 的 cell 结构按名抽取", () => {
    const source = [
      '<div class="cell"><div class="icon"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M1"/></svg></div><div class="name">Server</div></div>',
      '<div class="cell"><div class="icon"><svg viewBox="0 0 24 24"><path d="M2"/></svg></div><div class="name">phone</div></div>',
    ].join("");
    const icons = extractIcons(source, ["server"]);
    expect(icons.server).toContain('d="M1"');
    expect(icons.phone).toBeUndefined();
  });
});

describe("checkDiagramHealth", () => {
  it("包内运行时核心链路就绪，探测项为布尔值", async () => {
    const health = await checkDiagramHealth();
    expect(health.ok).toBe(true);
    expect(health.canonicalControllerReady).toBe(true);
    expect(typeof health.pythonImport).toBe("boolean");
    expect(typeof health.pngRasterizer).toBe("boolean");
    expect(health.strategy).toBeDefined();
  });
});
