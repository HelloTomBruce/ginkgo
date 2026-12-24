import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseManifestSource,
  rangeSatisfies,
  validateApp,
  formatViolations,
} from "./validate-app.mjs";

/** 写一个最小合法应用工程（与模板同构），options 覆盖制造违规 */
async function writeProject(dir, options = {}) {
  await fs.mkdir(path.join(dir, "src"), { recursive: true });

  const manifest = {
    id: "demo-app",
    name: "Demo",
    description: "fixture",
    icon: "Bot",
    version: "0.1.0",
    package: "@scope/app-demo",
    engines: { platform: ">=0.3.0 <0.4.0" },
    clientAbi: 1,
    clientEntry: "dist/client-runtime.global.js",
    bundledDeps: ["@ginkgolab/app-sdk"],
    ...(options.manifest ?? {}),
  };
  const fields = Object.entries(manifest)
    .map(([k, v]) =>
      typeof v === "object" && v !== null && !Array.isArray(v)
        ? `  ${k}: ${JSON.stringify(v).replace(/"([^"]+)":/g, "$1:")},`
        : `  ${k}: ${JSON.stringify(v)},`
    )
    .join("\n");
  await fs.writeFile(
    path.join(dir, "src", "manifestMeta.ts"),
    `import type { AppManifest } from "@ginkgolab/app-sdk";\n\nexport const appManifest: AppManifest = {\n${fields}\n};\n`,
    "utf-8"
  );

  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: options.pkgName ?? "@scope/app-demo",
      type: "module",
      publishConfig: {
        exports: {
          ".": { import: "./dist/install.js", default: "./dist/install.js" },
        },
      },
      ...(options.pkgOverrides ?? {}),
    }),
    "utf-8"
  );

  if (options.noClientEntry !== true) {
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "dist", "client-runtime.global.js"),
      "var x = 1;",
      "utf-8"
    );
  }
  if (options.noDist !== true) {
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(path.join(dir, "dist", "install.js"), "export default {};", "utf-8");
  }
  return dir;
}

const byCheck = (violations, check) => violations.find((v) => v.check === check);

describe("parseManifestSource", () => {
  it("提取全部关注字段", () => {
    const parsed = parseManifestSource(
      [
        "import type { AppManifest } from \"@ginkgolab/app-sdk\";",
        "export const appManifest: AppManifest = {",
        '  id: "demo",',
        '  package: "@s/demo",',
        "  engines: { platform: \">=0.3.0 <0.4.0\" },",
        "  clientAbi: 1,",
        '  clientEntry: "dist/client-runtime.global.js",',
        '  bundledDeps: ["@ginkgolab/app-sdk", "ajv"],',
        "};",
      ].join("\n")
    );
    expect(parsed).toMatchObject({
      id: "demo",
      package: "@s/demo",
      enginesPlatform: ">=0.3.0 <0.4.0",
      clientAbi: 1,
      clientEntry: "dist/client-runtime.global.js",
      bundledDeps: ["@ginkgolab/app-sdk", "ajv"],
    });
  });
});

describe("rangeSatisfies", () => {
  it("与 app-sdk compatibility 同语义子集", () => {
    expect(rangeSatisfies("0.3.0", ">=0.3.0 <0.4.0")).toBe(true);
    expect(rangeSatisfies("0.4.0", ">=0.3.0 <0.4.0")).toBe(false);
    expect(rangeSatisfies("0.3.5", "^0.3.0")).toBe(true);
    expect(rangeSatisfies("0.4.0", "^0.3.0")).toBe(false);
    expect(rangeSatisfies("1.2.3", "1.2.3")).toBe(true);
    expect(rangeSatisfies("0.3.0", ">=0.2.0")).toBe(true);
    expect(rangeSatisfies("0.2.9", ">=0.3.0")).toBe(false);
  });
});

describe("validateApp", () => {
  const HOST = { platformVersion: "0.3.0", clientAbi: 1 };

  it("合法工程零违规", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gk-val-ok-"));
    try {
      await writeProject(tmp);
      expect(await validateApp(tmp, HOST)).toEqual([]);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("逐项违规可检出且带 guideRef", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gk-val-bad-"));
    try {
      await writeProject(tmp, {
        manifest: {
          id: "Bad Id",
          package: "@other/name",
          engines: { platform: ">=9.0.0" },
          clientAbi: 99,
          clientEntry: "dist/missing.js",
          bundledDeps: undefined,
        },
        noClientEntry: true,
        pkgName: "@scope/app-demo",
        pkgOverrides: { publishConfig: { exports: { ".": "./src/install.ts" } } },
      });
      const v = await validateApp(tmp, HOST);
      expect(v.length).toBeGreaterThanOrEqual(7);
      expect(byCheck(v, "manifest.id")?.message).toContain("非法");
      expect(byCheck(v, "manifest.package")?.message).toContain("不一致");
      expect(byCheck(v, "manifest.engines")?.message).toContain("不含当前平台");
      expect(byCheck(v, "manifest.clientAbi")?.message).toContain("高于当前宿主");
      expect(byCheck(v, "manifest.clientEntry")?.message).toContain("不存在");
      expect(byCheck(v, "manifest.bundledDeps")).toBeTruthy();
      expect(byCheck(v, "pkg.exports")?.message).toContain("JS 产物");
      for (const item of v) {
        expect(item.guideRef).toContain("指南 §");
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("缺 engines/clientAbi（0.4 强制）单独立项报错", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gk-val-legacy-"));
    try {
      // 显式 undefined 抵消 writeProject 缺省（spread 语义：缺键不删键）
      const manifest = {
        engines: undefined,
        clientAbi: undefined,
        clientEntry: "dist/client-runtime.global.js",
        bundledDeps: [],
      };
      await writeProject(tmp, { manifest, noClientEntry: true, noDist: true });
      const v = await validateApp(tmp, HOST);
      expect(byCheck(v, "manifest.engines")?.message).toContain("未声明 engines.platform");
      expect(byCheck(v, "manifest.clientAbi")?.message).toContain("未声明 clientAbi");
      // dist 整体缺失 = 未构建 → clientEntry 存在性跳过（create → validate 首跑即绿）
      expect(byCheck(v, "manifest.clientEntry")).toBeUndefined();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("manifest.version 与 package.json 漂移/缺失 → 单独立项报错，同步后通过", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gk-val-drift-"));
    try {
      // 漂移：manifest 字面量停留 0.1.0，package.json 已 bump 到 0.2.0
      await writeProject(tmp, { pkgOverrides: { version: "0.2.0" } });
      const v = await validateApp(tmp, HOST);
      expect(byCheck(v, "manifest.version")?.message).toContain("0.1.0");
      expect(byCheck(v, "manifest.version")?.message).toContain("0.2.0");

      // 同步一致 → 该项不再报错（其余项本就干净）
      await fs.writeFile(
        path.join(tmp, "package.json"),
        JSON.stringify({
          name: "@scope/app-demo",
          type: "module",
          version: "0.1.0",
          publishConfig: {
            exports: { ".": { import: "./dist/install.js", default: "./dist/install.js" } },
          },
        })
      );
      expect(await validateApp(tmp, HOST)).toEqual([]);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("缺 package.json / manifestMeta：可读错误", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gk-val-empty-"));
    try {
      const v1 = await validateApp(tmp, HOST);
      expect(v1).toHaveLength(1);
      expect(v1[0].check).toBe("pkg.read");
      // 空 package.json：pkg.name + pkg.exports 两条 → 再加 manifest.read 即返回
      await fs.writeFile(path.join(tmp, "package.json"), "{}");
      const v2 = await validateApp(tmp, HOST);
      expect(v2).toHaveLength(3);
      expect(v2[2].check).toBe("manifest.read");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("formatViolations", () => {
  it("通过与违规两种输出", () => {
    expect(formatViolations([], "/x")).toContain("预检通过");
    const out = formatViolations(
      [{ check: "c", message: "m", guideRef: "指南 §1" }],
      "/x"
    );
    expect(out).toContain("1 个问题");
    expect(out).toContain("指南 §1");
  });
});
