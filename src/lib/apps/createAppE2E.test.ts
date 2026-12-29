// @vitest-environment node
// （真实 ESM 产物加载必须走 Node realm——jsdom/vm 沙箱的三条加载通道全部失效，
//  与 devAppLoader.test 同款环境覆盖）
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PLATFORM_APP_API_VERSION, CLIENT_RUNTIME_ABI_VERSION } from "@ginkgolab/app-sdk";
import { platformRangeFor } from "../../../packages/ginkgo-cli/lib/create-app.mjs";
import { loadDevApp } from "./devAppLoader";

/**
 * 脚手架端到端冒烟（docs/cli-create-app-plan.md §5）——「模板漂移即坏」从此 CI 显形。
 *
 * 全程离线（零 registry 依赖，CI 稳定）：
 *   1. `ginkgo create <tmp> --yes`（真实 CLI 子命令进程）；
 *   2. **本地 fabricate node_modules**：@ginkgolab/app-sdk 指向 workspace 源码
 *      （esbuild 直接吃 TS），@ginkgolab/app-build 指向包内 .mjs——模拟 install
 *      的模块解析语义，不等同真实 npm 安装（发布链路另有 pkg:smoke 覆盖）；
 *   3. tsup 双入口构建（workspace devDep 的 tsup bin，pnpm install 后即存在）；
 *   4. `devAppLoader.loadDevApp()` 断言 ok——与 dev-link 装载同一实现；
 *   5. 负向路径：篡改生成物 manifest（删 engines/clientAbi）重建 → loadDevApp
 *      必须拒绝（0.4 兼容声明强制链的端到端验证）。
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CLI_BIN = path.join(REPO_ROOT, "packages", "ginkgo-cli", "bin", "ginkgo.mjs");
const SDK_SRC = path.join(REPO_ROOT, "packages", "ginkgo-app-sdk");
const APP_BUILD_PKG = path.join(REPO_ROOT, "packages", "ginkgo-app-build");

/** 平台契约期望值（与 create 盖章同一来源：app-sdk 常量 + platformRangeFor） */
const EXPECTED_RANGE = platformRangeFor(PLATFORM_APP_API_VERSION);
const EXPECTED_ABI = CLIENT_RUNTIME_ABI_VERSION;

function runNode(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("exit", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.on("error", (err) => {
      stderr += String(err);
      resolve({ code: 1, stdout, stderr });
    });
  });
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

/**
 * 离线 fabricate 生成工程的 node_modules：
 * - @ginkgolab/app-sdk → workspace src（esbuild 直接编译 TS，零预构建依赖）；
 * - @ginkgolab/app-build → 包内 .mjs 原件（零依赖包，无需构建产物）。
 */
async function fabricateNodeModules(projectDir: string): Promise<void> {
  const nm = path.join(projectDir, "node_modules", "@ginkgolab");
  await fs.mkdir(nm, { recursive: true });

  const sdkDir = path.join(nm, "app-sdk");
  await copyDir(path.join(SDK_SRC, "src"), path.join(sdkDir, "src"));
  await fs.writeFile(
    path.join(sdkDir, "package.json"),
    JSON.stringify({
      name: "@ginkgolab/app-sdk",
      version: "0.0.0-e2e-fabricated",
      type: "module",
      main: "./src/index.ts",
      exports: {
        ".": "./src/index.ts",
        "./secrets": "./src/secrets.ts",
        "./package-resolution": "./src/packageResolution.ts",
        // TASK-129 模板新增消费：httpHandlers 教学点用 createAppStorage
        "./storage": "./src/storage.ts",
      },
    }, null, 2)
  );

  const buildDir = path.join(nm, "app-build");
  await fs.mkdir(buildDir, { recursive: true });
  for (const file of ["index.mjs", "presets.mjs", "bundledDeps.mjs", "manifestVersion.mjs", "package.json"]) {
    await fs.copyFile(path.join(APP_BUILD_PKG, file), path.join(buildDir, file));
  }
  await copyDir(path.join(APP_BUILD_PKG, "shims"), path.join(buildDir, "shims"));

  // tsup 同样 fabricate（符号链接到 workspace 真实存储——pnpm 结构下 realpath
  // 解析自带依赖闭包）：tsup 打包 tsup.config.ts 时从 `tsup` 包导入 defineConfig
  const nmRoot = path.join(projectDir, "node_modules");
  const tsupLink = path.join(nmRoot, "tsup");
  if (!fssync.existsSync(tsupLink)) {
    const tsupReal = await resolveTsupRealDir();
    await fs
      .symlink(tsupReal, tsupLink, process.platform === "win32" ? "junction" : "dir")
      .catch(() => {});
  }
  // C1：模板 server.ts 运行期 import zod（defineTool inputSchema，bundledDeps
  // 内联）——fabricate 补 zod 符号链接（根 node_modules 直链，与真实安装同构）
  const zodLink = path.join(nmRoot, "zod");
  if (!fssync.existsSync(zodLink)) {
    const zodReal = path.join(REPO_ROOT, "node_modules", "zod");
    if (fssync.existsSync(zodReal)) {
      await fs
        .symlink(zodReal, zodLink, process.platform === "win32" ? "junction" : "dir")
        .catch(() => {});
    }
  }
}

/** 解析 workspace 内 tsup 包目录（真实存储位置，供 fabricate 符号链接） */
async function resolveTsupRealDir(): Promise<string> {
  const override = process.env.GINKGO_TSUP_ENTRY?.trim();
  if (override) return path.dirname(path.resolve(override));
  for (const pkg of ["ginkgo-app-build", "ginkgo-app-sdk"]) {
    const candidate = path.join(REPO_ROOT, "packages", pkg, "node_modules", "tsup");
    if (fssync.existsSync(path.join(candidate, "package.json"))) {
      return fssync.realpathSync(candidate);
    }
  }
  throw new Error(
    "未找到 tsup（packages/*/node_modules/tsup）——请先 pnpm install；" +
      "或用 GINKGO_TSUP_ENTRY 指定 tsup 入口"
  );
}

/** 解析 workspace 内 tsup 的 JS 入口（devDep .bin 同款目标，跨平台稳） */
async function resolveTsupEntry(): Promise<string> {
  const tsupDir = await resolveTsupRealDir();
  const manifest = JSON.parse(
    await fs.readFile(path.join(tsupDir, "package.json"), "utf-8")
  ) as { bin?: Record<string, string> | string };
  const binRel =
    typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.tsup;
  if (!binRel) throw new Error("tsup package.json 缺少 bin 入口");
  return path.join(tsupDir, binRel);
}

describe("脚手架端到端冒烟：create → build → loadDevApp", () => {
  it(
    "正向：create 产物构建成功且 dev-link 装载通过（模板漂移即坏）",
    { timeout: 180_000 },
    async () => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-e2e-"));
      try {
        // 1. create（真实 CLI 子命令进程）
        const created = await runNode([CLI_BIN, "create", tmp, "--yes"], REPO_ROOT);
        expect(created.code, `create 失败：${created.stderr}`).toBe(0);
        expect(created.stdout).toContain("应用已创建");
        expect(created.stderr).not.toContain("占位符");

        const appId = path.basename(tmp).toLowerCase();
        const generatedPkg = JSON.parse(
          await fs.readFile(path.join(tmp, "package.json"), "utf-8")
        ) as { name: string; dependencies: Record<string, string> };
        expect(generatedPkg.name).toBe(`@local/${appId}`);
        const cliVersion = JSON.parse(
          await fs.readFile(path.join(REPO_ROOT, "packages", "ginkgo-cli", "package.json"), "utf-8")
        ) as { version: string };
        expect(generatedPkg.dependencies["@ginkgolab/app-sdk"]).toBe(`^${cliVersion.version}`);

        const manifestSrc = await fs.readFile(path.join(tmp, "src", "manifestMeta.ts"), "utf-8");
        expect(manifestSrc).toContain(`platform: "${EXPECTED_RANGE}"`);
        expect(manifestSrc).toContain(`clientAbi: ${EXPECTED_ABI}`);

        // 2. fabricate node_modules + 3. 构建
        await fabricateNodeModules(tmp);
        const tsupEntry = await resolveTsupEntry();
        const built = await runNode([tsupEntry], tmp);
        expect(
          built.code,
          `tsup 失败：\n${built.stdout}\n${built.stderr}`
        ).toBe(0);
        expect(fssync.existsSync(path.join(tmp, "dist", "install.js"))).toBe(true);
        expect(fssync.existsSync(path.join(tmp, "dist", "client-runtime.global.js"))).toBe(true);

        // IIFE 全局形态断言（防「插槽嵌套一层 → 宿主静默降级」回归）：
        // 宿主 useAppClientEntry 平铺读取 window.__GINKGO_PLUGIN__ 顶层键，
        // named export = 插槽键才是约定形态。在 Node realm 求值真实产物验证。
        const clientCode = await fs.readFile(
          path.join(tmp, "dist", "client-runtime.global.js"),
          "utf-8"
        );
        const hostRequire = createRequire(path.join(REPO_ROOT, "package.json"));
        const prevRuntime = (globalThis as { __GINKGO_RUNTIME__?: unknown }).__GINKGO_RUNTIME__;
        (globalThis as { __GINKGO_RUNTIME__?: unknown }).__GINKGO_RUNTIME__ = {
          React: hostRequire("react"),
          jsxRuntime: hostRequire("react/jsx-runtime"),
        };
        let plugin: Record<string, unknown> | undefined;
        try {
          plugin = new Function(
            `${clientCode}\n;return typeof __GINKGO_PLUGIN__ !== "undefined" ? __GINKGO_PLUGIN__ : undefined;`
          )() as Record<string, unknown> | undefined;
        } finally {
          (globalThis as { __GINKGO_RUNTIME__?: unknown }).__GINKGO_RUNTIME__ = prevRuntime;
        }
        expect(
          plugin?.WorkspaceComponent,
          "产物 IIFE 全局顶层必须可直接取到插槽键（named export = 插槽键约定）"
        ).toBeTypeOf("function");
        expect(
          plugin && "__GINKGO_PLUGIN__" in plugin,
          "产物全局出现嵌套 __GINKGO_PLUGIN__ 键 = 导出形态错误（宿主将静默降级）"
        ).toBe(false);

        // 4. dev-link 装载（与 ginkgo dev 同一加载实现）
        const loaded = await loadDevApp(tmp);
        expect(
          loaded.ok,
          `loadDevApp 失败：${loaded.ok ? "" : loaded.error}`
        ).toBe(true);
        if (loaded.ok) {
          expect(loaded.app.manifest.id).toBe(appId);
          expect(loaded.app.manifest.engines?.platform).toBe(EXPECTED_RANGE);
          expect(loaded.clientEntryPath).toBeTruthy();
        }
      } finally {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    }
  );

  it(
    "负向：生成物删除 engines/clientAbi 后重建，loadDevApp 必须拒绝",
    { timeout: 180_000 },
    async () => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-e2e-neg-"));
      try {
        await runNode([CLI_BIN, "create", tmp, "--yes"], REPO_ROOT);
        await fabricateNodeModules(tmp);
        const tsupEntry = await resolveTsupEntry();

        // 篡改生成物 manifest：删除兼容声明行（模拟模板漂移回旧形态）
        const manifestPath = path.join(tmp, "src", "manifestMeta.ts");
        const tampered = (await fs.readFile(manifestPath, "utf-8"))
          .replace(/engines:\s*\{[^}]*\},?\n?/, "")
          .replace(/clientAbi:\s*\d+,?\n?/, "");
        expect(tampered).not.toContain("engines:");
        expect(tampered).not.toContain("clientAbi:");
        await fs.writeFile(manifestPath, tampered, "utf-8");

        // 重建（构建期断言不管兼容声明，应成功）→ 装载必须拒绝
        const rebuilt = await runNode([tsupEntry], tmp);
        expect(rebuilt.code, `tsup 失败：\n${rebuilt.stdout}\n${rebuilt.stderr}`).toBe(0);

        const loaded = await loadDevApp(tmp);
        expect(loaded.ok).toBe(false);
        if (!loaded.ok) {
          expect(loaded.error).toContain("engines.platform");
        }
      } finally {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    }
  );
});
