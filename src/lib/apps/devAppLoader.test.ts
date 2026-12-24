// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadDevApp, resolveBuildEntry, resolveClientEntryPath } from "./devAppLoader";
import { listDevLinks, resetDevLinksForTesting } from "./devLinks";

/**
 * devAppLoader：从链接目录加载构建后的 install 定义。
 *
 * fixture 应用形态与官方应用一致：package.json（type: module +
 * publishConfig.exports["."] → dist/install.mjs）+ 单文件 ESM 产物。
 */
describe("devAppLoader", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-devapp-")));
    resetDevLinksForTesting();
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
    resetDevLinksForTesting();
  });

  /** 写一个最小可加载的 linked 应用 fixture */
  async function writeFixture(
    dir: string,
    options?: {
      manifest?: Record<string, unknown>;
      installSource?: string;
      clientEntry?: string;
      noDist?: boolean;
      brokenInstall?: boolean;
      pkgOverrides?: Record<string, unknown>;
    }
  ): Promise<string> {
    await fs.mkdir(dir, { recursive: true });
    const manifest = {
      id: "demo-app",
      name: "Demo App",
      description: "fixture",
      icon: "Bot",
      package: "@scope/app-demo",
      version: "0.1.0",
      // 0.4 收紧：合法 fixture 必须声明兼容字段（未声明拒绝有专项用例覆盖）
      engines: { platform: ">=0.3.0 <0.5.0" },
      clientAbi: 1,
      ...(options?.manifest ?? {}),
    };
    const installSource =
      options?.installSource ??
      `const def = { manifest: ${JSON.stringify(manifest)}, client: {}, server: {} };
export default def;`;
    if (!options?.noDist) {
      await fs.mkdir(path.join(dir, "dist"), { recursive: true });
      if (options?.brokenInstall) {
        await fs.writeFile(path.join(dir, "dist", "install.mjs"), "throw new Error('boom at import');");
      } else {
        await fs.writeFile(path.join(dir, "dist", "install.mjs"), installSource);
      }
    }
    if (options?.clientEntry) {
      await fs.mkdir(path.join(dir, "dist"), { recursive: true });
      await fs.writeFile(path.join(dir, "dist", path.basename(options.clientEntry)), "var __GINKGO_PLUGIN__ = {}; __GINKGO_PLUGIN__;");
    }
    const pkg = {
      name: "@scope/app-demo",
      type: "module",
      version: "0.1.0",
      publishConfig: {
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      },
      ...(options?.pkgOverrides ?? {}),
    };
    await fs.writeFile(path.join(dir, "package.json"), JSON.stringify(pkg));
    return dir;
  }

  it("成功加载合法 fixture：定义/包名/入口/状态就绪", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"));
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.app.manifest.id).toBe("demo-app");
    expect(result.packageName).toBe("@scope/app-demo");
    expect(result.entryPath).toBe(path.join(appRoot, "dist", "install.mjs"));
    expect(result.clientEntryPath).toBeUndefined();

    const record = listDevLinks().find((r) => r.appRoot === appRoot);
    expect(record?.status).toBe("ready");
    expect(record?.appId).toBe("demo-app");
  });

  it("相对路径输入归一化为 realpath；同一目录两次加载按 appRoot 去重", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"));
    const first = await loadDevApp(appRoot);
    const second = await loadDevApp(path.join(appRoot, "..", path.basename(appRoot)));
    expect(first.ok && second.ok).toBe(true);
    expect(listDevLinks()).toHaveLength(1);
  });

  it("目录不存在 → 可读错误并记录", async () => {
    const result = await loadDevApp(path.join(tmp, "missing"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("链接目录不可用");
  });

  it("构建入口不存在（未构建）→ 提示先构建", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), { noDist: true });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("构建入口不存在");
  });

  it("开发态 exports 指向 TS → 拒绝（要求 publishConfig 指向构建产物）", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      pkgOverrides: {
        publishConfig: undefined,
        exports: { ".": "./src/index.ts" },
      },
    });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("构建产物");
  });

  it("CJS 产物（非 module type + .js 入口）→ 拒绝", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      pkgOverrides: {
        type: "commonjs",
        publishConfig: { exports: { ".": { import: "./dist/install.js", default: "./dist/install.js" } } },
      },
    });
    await fs.rm(path.join(appRoot, "dist", "install.mjs"));
    await fs.writeFile(path.join(appRoot, "dist", "install.js"), "module.exports = {};");

    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("ESM");
  });

  it("import 阶段抛错 → 失败保留入口信息", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), { brokenInstall: true });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("构建入口加载失败");
      expect(result.entryPath).toBeTruthy();
    }
  });

  it("manifest.package 与 package.json name 不一致 → 拒绝（防冒名）", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      manifest: { package: "@scope/other" },
    });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("不一致");
  });

  it("manifest.version 与 package.json 漂移 → 以包版本为准对齐（展示事实单一来源）", async () => {
    // manifest 字面量停留 0.1.0，package.json 已 bump 到 0.9.9——
    // dev-link 是开发显式意图：对齐展示而非拒绝（安装/更新通道才硬校验）
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      pkgOverrides: { version: "0.9.9" },
    });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.app.manifest.version).toBe("0.9.9");
  });

  it("engines.platform 不兼容 → 拒绝并记录", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      manifest: { engines: { platform: ">=99.0.0" } },
    });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("兼容性");
  });

  it("未声明 engines/clientAbi → 拒绝装载（0.4 收紧，与安装链路同口径）", async () => {
    const appRoot = await writeFixture(path.join(tmp, "app"), {
      manifest: { engines: undefined, clientAbi: undefined },
    });
    const result = await loadDevApp(appRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("未声明");
  });

  it("clientEntry 文件缺失 → 失败；存在 → 记录绝对路径", async () => {
    const missing = await loadDevApp(
      await writeFixture(path.join(tmp, "app-missing-client"), {
        // 不写客户端 IIFE 文件，仅声明 clientEntry → 加载失败
        manifest: { clientEntry: "dist/client-runtime.global.js" },
      })
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("clientEntry 文件不存在");

    const okDir = await writeFixture(path.join(tmp, "app-ok-client"), {
      clientEntry: "client-runtime.global.js",
      manifest: { clientEntry: "dist/client-runtime.global.js" },
    });
    const ok = await loadDevApp(okDir);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.clientEntryPath).toBe(path.join(okDir, "dist", "client-runtime.global.js"));
  });

  it("resolveBuildEntry：路径越界拒绝", () => {
    const result = resolveBuildEntry(
      { publishConfig: { exports: { ".": { import: "../../etc/passwd.mjs" } } } },
      "/app"
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("越出应用目录");
  });

  it("resolveClientEntryPath：越界拒绝；空声明返回 undefined", () => {
    expect(resolveClientEntryPath(undefined, "/app")).toEqual({ ok: true });
    const bad = resolveClientEntryPath("../evil.js", "/app");
    expect(bad.ok).toBe(false);
  });
});
