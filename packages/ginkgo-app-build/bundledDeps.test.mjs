import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  packageRootOf,
  extractExternalSpecifiers,
  parseBundledDepsFromDist,
  computeBundledDeps,
  assertBundledDeps,
} from "./bundledDeps.mjs";

/** 构造临时应用目录 fixture：package.json + dist 入口文件 */
async function makeFixture({ dependencies, installJs, manifestJs, entries }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-bundled-deps-"));
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture-app", type: "module", dependencies }),
    "utf-8"
  );
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  for (const [file, content] of Object.entries(entries ?? {
    "install.js": installJs ?? "",
    "manifestMeta.js": manifestJs ?? "",
  })) {
    await fs.writeFile(path.join(dir, "dist", file), content, "utf-8");
  }
  return dir;
}

describe("packageRootOf / extractExternalSpecifiers", () => {
  it("包根归一：scoped 取前两段，普通取第一段", () => {
    expect(packageRootOf("@ginkgolab/diagram/prompts")).toBe("@ginkgolab/diagram");
    expect(packageRootOf("lodash/fp")).toBe("lodash");
    expect(packageRootOf("ajv")).toBe("ajv");
  });

  it("只抓裸包名：排除相对路径与 Node 内置模块", () => {
    const src = [
      'import { a } from "@ginkgolab/diagram/prompts";',
      'import path from "path";',
      'import fs from "node:fs";',
      'import { x } from "./local.js";',
      'import { y } from "../up.js";',
      'const d = import("dsh-browser-view/mcp");',
    ].join("\n");
    const spec = extractExternalSpecifiers(src);
    expect(spec).toContain("@ginkgolab/diagram/prompts");
    expect(spec).toContain("dsh-browser-view/mcp");
    expect(spec).not.toContain("path");
    expect(spec).not.toContain("node:fs");
    expect(spec).not.toContain("./local.js");
    expect(spec).not.toContain("../up.js");
  });

  it("不把内联 codegen 模板字符串里的 require 字面量当外部依赖（ajv 实测假阳性）", () => {
    const src = [
      'import { b } from "dep-b";',
      'const code = `_a.formats = (0, codegen_1._)\`require("ajv-formats/dist/formats")\``;',
      'const code2 = "require(\'ajv/dist/runtime/equal\')";',
    ].join("\n");
    expect(extractExternalSpecifiers(src)).toEqual(["dep-b"]);
  });

  it("不把字符串里的伪 import 当依赖（行首锚定 + 包名形状校验）", () => {
    const src = `const msg = 'If you are on zod@3.25+, use import from "zod-v4-hint"';\n`;
    expect(extractExternalSpecifiers(src)).toEqual([]);
  });
});

describe("parseBundledDepsFromDist", () => {
  it("从产物源码里解析 bundledDeps 字面量数组；缺失返回 undefined", () => {
    const src = 'var m = { id: "x", bundledDeps: ["@ginkgolab/app-sdk", "lucide-react"], name: "X" };';
    expect(parseBundledDepsFromDist(src)).toEqual(["@ginkgolab/app-sdk", "lucide-react"]);
    expect(parseBundledDepsFromDist('var m = { id: "x", name: "X" };')).toBeUndefined();
  });
});

describe("computeBundledDeps / assertBundledDeps", () => {
  it("bundled = 声明依赖 − 产物外部 import 包（按包根归一）", async () => {
    const dir = await makeFixture({
      dependencies: { "@ginkgolab/app-sdk": "workspace:*", "@ginkgolab/diagram": "workspace:*", lucide: "1.0.0" },
      installJs: [
        'import { collect } from "@ginkgolab/diagram/prompts";',
        'import path from "path";',
      ].join("\n"),
      manifestJs: 'var m = { id: "fixture", name: "F", bundledDeps: ["@ginkgolab/app-sdk", "lucide"] };',
    });
    const report = await computeBundledDeps({ cwd: dir });
    expect(report.external).toEqual(["@ginkgolab/diagram"]);
    expect(report.bundled).toEqual(["@ginkgolab/app-sdk", "lucide"]);
    expect(report.undeclaredExternals).toEqual([]);
    expect(report.manifestBundledDeps).toEqual(["@ginkgolab/app-sdk", "lucide"]);
    await expect(assertBundledDeps({ cwd: dir })).resolves.toBeTruthy();
  });

  it("manifest.bundledDeps 与产物内联面不一致 → 抛错（带漏/多声明明细）", async () => {
    const dir = await makeFixture({
      dependencies: { "dep-a": "1.0.0", "dep-b": "1.0.0" },
      installJs: 'import { b } from "dep-b";',
      manifestJs: 'var m = { id: "fixture", name: "F", bundledDeps: ["dep-b"] };',
    });
    await expect(assertBundledDeps({ cwd: dir })).rejects.toThrow(/漏声明.*dep-a/);
  });

  it("manifest 未声明 bundledDeps → 抛错并给出本次计算面", async () => {
    const dir = await makeFixture({
      dependencies: { "dep-a": "1.0.0" },
      installJs: "",
      manifestJs: 'var m = { id: "fixture", name: "F" };',
    });
    await expect(assertBundledDeps({ cwd: dir })).rejects.toThrow(/未声明 bundledDeps/);
  });

  it("产物外置了未声明的包（phantom）→ 抛错", async () => {
    const dir = await makeFixture({
      dependencies: { "dep-a": "1.0.0" },
      installJs: 'import { m } from "@modelcontextprotocol/sdk";',
      manifestJs: 'var m = { id: "fixture", name: "F", bundledDeps: ["dep-a"] };',
    });
    await expect(assertBundledDeps({ cwd: dir })).rejects.toThrow(/phantom.*@modelcontextprotocol\/sdk/);
  });

  it("无任何可扫描产物 → 抛错", async () => {
    const dir = await makeFixture({
      dependencies: { "dep-a": "1.0.0" },
      entries: { "other.js": "export const x = 1;" },
    });
    await expect(computeBundledDeps({ cwd: dir })).rejects.toThrow(/未找到可扫描的安装形态产物/);
  });
});
