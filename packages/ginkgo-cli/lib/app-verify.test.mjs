import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fssync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  APP_PERMISSION_VOCAB,
  CLIENT_RUNTIME_SLOT_KEYS,
  CURRENT_EXECUTION_POLICY_VERSION,
  PLATFORM_WARN_CODE_VOCAB,
  evaluateClientIife,
  verifySource,
  verifyTarball,
  summarizeIssues,
} from "./app-verify.mjs";

/**
 * ginkgo app verify 自检（TASK-130，O8/T5.4：双形态 conformance 校验）。
 *
 * 覆盖面：
 * 1. 词表对齐守卫（权限七值/策略代际 ↔ app-sdk 运行时常量——词表漂移即红）；
 * 2. 正例：官方 app-general source + tarball（真实 pack→装载→装配→动作冒烟；
 *    build 面由 create 产物覆盖——同一套 jsdom+vm 求值器，官方 build 模式
 *    手动验证通过，见 tasks/phase0/T5.4-app-verify-matrix.md）；
 * 3. 正例：真实 `ginkgo create` 产物 all 模式（dev/tarball 双通道冒烟 + 
 *    DEC-1798188152984① ai 外置形态裁决实验的 CI 固化）；
 * 4. 负例三 fixture（双层嵌套导出 / process 泄漏 / 缺 clientEntry）——verify
 *    必须全部拦截且错误信息可定位；
 * 5. 求值器单元面（jsdom+vm 真实求值：平铺形状/双层嵌套/泄漏/抛错）。
 *
 * 全程离线（npm pack 本地 + tar 系统命令，零 registry 依赖——CI 稳定；
 * npm 走独立缓存目录，见 app-verify.mjs T1 注释）。
 */

const CLI_PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(CLI_PKG_ROOT, "..", "..");
const CLI_BIN = path.join(CLI_PKG_ROOT, "bin", "ginkgo.mjs");
const GENERAL_APP = path.join(REPO_ROOT, "packages", "apps", "app-general");

/** 官方 app-general 已登记的自身问题（漂移修复后清空——见矩阵文档 §官方应用验证） */
const KNOWN_GENERAL_ERRORS = new Set(["manifest.version", "tarball.manifest"]);

/** 平台契约真实值（测试直接取 app-sdk 权威常量——npm 包版本 ≠ 平台 API 版本） */
async function platformContract() {
  const { pathToFileURL } = await import("node:url");
  const mod = await import(
    pathToFileURL(path.join(REPO_ROOT, "packages", "ginkgo-app-sdk", "src", "index.ts")).href
  );
  return { platformVersion: mod.PLATFORM_APP_API_VERSION, clientAbi: mod.CLIENT_RUNTIME_ABI_VERSION };
}

function runNode(args, cwd = REPO_ROOT, timeoutMs = 240000) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: "utf-8", timeout: timeoutMs });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** 离线 fabricate create 产物的 node_modules（createAppE2E 同款 + .bin/tsup） */
function fabricateNodeModules(projectDir) {
  const nm = path.join(projectDir, "node_modules", "@ginkgolab");
  fssync.mkdirSync(nm, { recursive: true });
  const copyDir = (src, dest) => {
    fssync.mkdirSync(dest, { recursive: true });
    for (const e of fssync.readdirSync(src, { withFileTypes: true })) {
      const from = path.join(src, e.name);
      const to = path.join(dest, e.name);
      if (e.isDirectory()) copyDir(from, to);
      else if (e.isFile()) fssync.copyFileSync(from, to);
    }
  };
  const sdkDir = path.join(nm, "app-sdk");
  copyDir(path.join(REPO_ROOT, "packages", "ginkgo-app-sdk", "src"), path.join(sdkDir, "src"));
  fssync.writeFileSync(
    path.join(sdkDir, "package.json"),
    JSON.stringify(
      {
        name: "@ginkgolab/app-sdk",
        version: "0.0.0-e2e-fabricated",
        type: "module",
        main: "./src/index.ts",
        exports: {
          ".": "./src/index.ts",
          "./secrets": "./src/secrets.ts",
          "./package-resolution": "./src/packageResolution.ts",
          "./storage": "./src/storage.ts",
          "./logger": "./src/logger.ts",
        },
      },
      null,
      2
    )
  );
  const buildDir = path.join(nm, "app-build");
  fssync.mkdirSync(buildDir, { recursive: true });
  for (const f of ["index.mjs", "presets.mjs", "bundledDeps.mjs", "manifestVersion.mjs", "package.json"]) {
    fssync.copyFileSync(path.join(REPO_ROOT, "packages", "ginkgo-app-build", f), path.join(buildDir, f));
  }
  copyDir(path.join(REPO_ROOT, "packages", "ginkgo-app-build", "shims"), path.join(buildDir, "shims"));

  const tsupReal = (() => {
    const override = process.env.GINKGO_TSUP_ENTRY?.trim();
    if (override) return fssync.realpathSync(path.dirname(path.resolve(override)));
    for (const pkg of ["ginkgo-app-build", "ginkgo-app-sdk", "ginkgo-cli"]) {
      const c = path.join(REPO_ROOT, "packages", pkg, "node_modules", "tsup");
      if (fssync.existsSync(path.join(c, "package.json"))) return fssync.realpathSync(c);
    }
    throw new Error("未找到 tsup（packages/*/node_modules/tsup）——请先 pnpm install");
  })();
  fssync.symlinkSync(tsupReal, path.join(projectDir, "node_modules", "tsup"), "dir");
  // C1：模板 server.ts 运行期 import zod（defineTool inputSchema，bundledDeps
  // 内联）——fabricate 补 zod 符号链接（createAppE2E 同款）
  const zodLink = path.join(projectDir, "node_modules", "zod");
  if (!fssync.existsSync(zodLink)) {
    const zodReal = path.join(REPO_ROOT, "node_modules", "zod");
    if (fssync.existsSync(zodReal)) {
      fssync.symlinkSync(zodReal, zodLink, "dir");
    }
  }
  // .bin/tsup（npm run build 的标准解析面；手动实验踩坑：只 symlink 包本体 127）
  const manifest = JSON.parse(fssync.readFileSync(path.join(tsupReal, "package.json"), "utf-8"));
  const binRel = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.tsup;
  const binDir = path.join(projectDir, "node_modules", ".bin");
  fssync.mkdirSync(binDir, { recursive: true });
  fssync.symlinkSync(path.join(tsupReal, binRel), path.join(binDir, "tsup"), "file");
  return tsupReal;
}

// ===== 1. 词表对齐守卫 =====

describe("词表对齐守卫（词表漂移即红）", () => {
  it("权限七值词表与 app-sdk 运行时 APP_PERMISSION_LABELS 键集逐字一致", async () => {
    const { pathToFileURL } = await import("node:url");
    const mod = await import(
      pathToFileURL(path.join(REPO_ROOT, "packages", "ginkgo-app-sdk", "src", "permissions.ts")).href
    );
    const sdkKeys = Object.keys(mod.APP_PERMISSION_LABELS).sort();
    expect([...APP_PERMISSION_VOCAB].sort()).toEqual(sdkKeys);
  });

  it("策略代际与 app-sdk EXECUTION_POLICY_VERSION 一致", async () => {
    const { pathToFileURL } = await import("node:url");
    const mod = await import(
      pathToFileURL(path.join(REPO_ROOT, "packages", "ginkgo-app-sdk", "src", "contracts", "execution.ts")).href
    );
    expect(CURRENT_EXECUTION_POLICY_VERSION).toBe(mod.EXECUTION_POLICY_VERSION);
  });

  it("客户端插槽键覆盖 AppClientRuntime 全键（client.ts 契约面）", () => {
    // 插槽词表 = 宿主 useAppClientEntry 平铺读取面的全集；漏键会让该插槽的
    // 缺失检测失真（漏判双层嵌套）。契约新增插槽键时此处红 → 同步词表。
    const clientSrc = fssync.readFileSync(
      path.join(REPO_ROOT, "packages", "ginkgo-app-sdk", "src", "contracts", "client.ts"),
      "utf-8"
    );
    const iface = /export interface AppClientRuntime \{([\s\S]*?)\n\}/.exec(clientSrc)?.[1] ?? "";
    const contractKeys = [...iface.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
    expect(contractKeys.length).toBeGreaterThan(5);
    for (const key of contractKeys) {
      expect(CLIENT_RUNTIME_SLOT_KEYS).toContain(key);
    }
  });

  it("平台 warn 保留词非空且为大写 SCREAMING 形态（llm 平面 emit 面）", () => {
    expect(PLATFORM_WARN_CODE_VOCAB.length).toBeGreaterThanOrEqual(7);
    for (const code of PLATFORM_WARN_CODE_VOCAB) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });
});

// ===== 2. 求值器单元面（jsdom+vm 真实求值） =====

describe("evaluateClientIife（jsdom+vm）", () => {
  const supplyRoots = [CLI_PKG_ROOT, REPO_ROOT];

  it("平铺 named export 形状：顶层插槽键可读、无嵌套/泄漏误报", async () => {
    const code = `var __GINKGO_PLUGIN__ = (function(){ const C = () => null; return { WorkspaceComponent: C }; })();`;
    const { plugin, errors } = await evaluateClientIife(code, { supplyRoots });
    expect(errors).toEqual([]);
    expect(Object.keys(plugin ?? {})).toContain("WorkspaceComponent");
  });

  it("双层嵌套导出被识别：顶层只有嵌套 __GINKGO_PLUGIN__ 键", async () => {
    const code = `var __GINKGO_PLUGIN__ = { __GINKGO_PLUGIN__: { WorkspaceComponent: () => null } };`;
    const { plugin, errors } = await evaluateClientIife(code, { supplyRoots });
    expect(errors.filter((e) => e.includes("Node 全局"))).toEqual([]);
    expect(Object.keys(plugin ?? {})).toEqual(["__GINKGO_PLUGIN__"]);
  });

  it("process 泄漏被识别：求值后沙箱出现 Node 全局", async () => {
    const code = `var __GINKGO_PLUGIN__ = { WorkspaceComponent: () => null }; this.process = { env: {} };`;
    const { errors } = await evaluateClientIife(code, { supplyRoots });
    expect(errors.some((e) => e.includes('"process"'))).toBe(true);
  });

  it("求值抛错可定位（错误信息含异常名）", async () => {
    const code = `throw new TypeError("boom-in-iife");`;
    const { errors } = await evaluateClientIife(code, { supplyRoots });
    expect(errors.some((e) => e.includes("求值抛错") && e.includes("TypeError"))).toBe(true);
  });
});

// ===== 3+4. 官方应用正例 + create 产物双通道 + 负例三 fixture =====

describe("ginkgo app verify 端到端（TASK-130）", () => {
  /** @type {{parent: string, product: string}} */
  let env;
  const negatives = {};

  beforeAll(async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-verify-130-"));
    // 真实 CLI 子命令 create（产物在系统临时区：tarball 装载走闭包供给，
    // 不依赖向上解析 workspace node_modules）
    const product = path.join(parent, "app");
    const created = runNode([CLI_BIN, "create", product, "--yes"]);
    expect(created.code, `create 失败：${created.stderr}`).toBe(0);
    fabricateNodeModules(product);
    // 构建（tsup bin 直调——npm run build 的 .bin 已 fabricate）
    const manifest = JSON.parse(
      fssync.readFileSync(path.join(fssync.realpathSync(path.join(product, "node_modules", "tsup")), "package.json"), "utf-8")
    );
    const binRel = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.tsup;
    const built = runNode(
      [path.join(fssync.realpathSync(path.join(product, "node_modules", "tsup")), binRel)],
      product,
      180000
    );
    expect(built.code, `tsup 失败：\n${built.stdout}\n${built.stderr}`).toBe(0);
    expect(fssync.existsSync(path.join(product, "dist", "install.js"))).toBe(true);
    expect(fssync.existsSync(path.join(product, "dist", "client-runtime.global.js"))).toBe(true);
    env = { parent, product };

    // 负例三 fixture（从真实产物改造——比手写模板更贴近真实漂移形态）
    const mkNegative = async (name, mutate) => {
      const dir = path.join(parent, `neg-${name}`);
      await fs.cp(product, dir, {
        recursive: true,
        filter: (src) => !src.includes(`${path.sep}node_modules`),
      });
      await mutate(dir);
      return dir;
    };
    negatives.nested = await mkNegative("nested", async (dir) => {
      // 双层嵌套导出：globalName 被再包一层（宿主平铺读取落空 → 静默降级）
      const p = path.join(dir, "dist", "client-runtime.global.js");
      const code = await fs.readFile(p, "utf-8");
      const wrapped = `var __GINKGO_PLUGIN__ = { __GINKGO_PLUGIN__: (function(){ ${code.replace(/var __GINKGO_PLUGIN__\s*=/, "__GINKGO_PLUGIN__ =")} ; return __GINKGO_PLUGIN__; })() };`;
      await fs.writeFile(p, wrapped, "utf-8");
    });
    negatives.leak = await mkNegative("leak", async (dir) => {
      // process 泄漏：产物引用 Node 全局（浏览器执行 ReferenceError）
      const p = path.join(dir, "dist", "client-runtime.global.js");
      const code = await fs.readFile(p, "utf-8");
      await fs.writeFile(p, `${code}\ntry { console.log(String(process.env.GINKGO_VERIFY_LEAK)); } catch (e) {}\n`, "utf-8");
    });
    negatives.noclient = await mkNegative("noclient", async (dir) => {
      // 缺 clientEntry：manifest 删声明（IIFE 通道缺席）
      const p = path.join(dir, "src", "manifestMeta.ts");
      const src = await fs.readFile(p, "utf-8");
      await fs.writeFile(p, src.replace(/\s*clientEntry:\s*"[^"]+",/, ""), "utf-8");
    });
  }, 300000);

  afterAll(async () => {
    if (env?.parent) await fs.rm(env.parent, { recursive: true, force: true }).catch(() => {});
  });

  it(
    "正例：官方 app-general source 模式——除已登记漂移外零 error",
{ timeout: 60000 },
    async () => {
      const issues = await verifySource(GENERAL_APP, await platformContract());
      const unexpected = issues.filter((i) => i.severity === "error" && !KNOWN_GENERAL_ERRORS.has(i.check));
      expect(
        unexpected,
        `官方应用出现未登记 error：${JSON.stringify(unexpected)}`
      ).toEqual([]);
      // 跨文件联合解析生效：manifestMeta.ts 无 package（install.ts 补声明）→ 不报 manifest.package
      expect(issues.some((i) => i.check === "manifest.package" && i.severity === "error")).toBe(false);
      // 已知漂移在案（version 构建期字面量 vs package.json）
      expect(issues.some((i) => i.check === "manifest.version" && i.severity === "error")).toBe(true);
      // 推广期 warn 口径：toolPermissions 缺失只告警（种子豁免通道不受影响）
      expect(issues.some((i) => i.check === "permissions.toolPermissions" && i.severity === "warn")).toBe(true);
    },
  );

  it(
    "正例：官方 app-general tarball 模式——真实装载 + 37 工具装配 + read-only 动作端到端",
{ timeout: 300000 },
    async () => {
      const { issues, artifact } = await verifyTarball(GENERAL_APP, {
        cliPkgRoot: CLI_PKG_ROOT,
        tmpRoot: path.join(env.parent, "general-tarball"),
      });
      const unexpected = issues.filter((i) => i.severity === "error" && !KNOWN_GENERAL_ERRORS.has(i.check));
      expect(unexpected, `未登记 error：${JSON.stringify(unexpected)}`).toEqual([]);
      // 真实装载成功：工具面来自 sandbox/browser/web/diagram 全链装配
      expect(artifact.tools?.length).toBeGreaterThan(10);
      expect(artifact.tools).toContain("browser_status");
      // read-only 动作端到端冒烟通过（隔离 GINKGO_HOME + workspaceDir 桩）
      expect(artifact.smokeActions).toContain("browser_status");
      // IIFE 插槽（tarball 内产物求值）
      expect(artifact.clientSlots).toContain("WorkspaceComponent");
      // 推广期 warn：未声明 toolPermissions（default deny 语义提示）
      expect(issues.some((i) => i.check === "tarball.tools" && i.severity === "warn")).toBe(true);
    },
  );

  it(
    "正例：create 产物 all 模式——双通道 conformance 全绿（DEC-1798188152984① ai 外置形态裁决证据）",
{ timeout: 300000 },
    async () => {
      // source：静态契约（ai 外置 = dependencies 声明面，合法形态）
      const srcIssues = await verifySource(env.product, await platformContract());
      const srcErrors = srcIssues.filter((i) => i.severity === "error");
      expect(srcErrors, JSON.stringify(srcErrors)).toEqual([]);

      // tarball：真实 pack → 闭包供给（zod symlink → bundledDeps 内联）→ 装载
      // → 装配断言 → 动作冒烟。
      // C1 形态迁移（DEC-1798188152984① 演进，record_decision 留痕）：模板
      // 示例已迁移至 defineTools + zod（产物零 ai 依赖——比旧「ai 外置」更简
      // 形态）；DEC-1798188152984① 的 ai 外置裁决验证面由仍 import ai 的外仓
      // 应用（analytics 等）承载。断言反转：产物不得再出现 ai 内联或外置。
      const installJs = fssync.readFileSync(path.join(env.product, "dist", "install.js"), "utf-8");
      expect(installJs).not.toContain('from "ai"');
      expect(installJs).not.toContain('from "zod"'); // zod 按 bundledDeps 内联，不外置
      const { issues, artifact } = await verifyTarball(env.product, {
        cliPkgRoot: CLI_PKG_ROOT,
        tmpRoot: path.join(env.parent, "product-tarball"),
      });
      const errors = issues.filter((i) => i.severity === "error");
      expect(errors, JSON.stringify(errors)).toEqual([]);
      expect(artifact.tools).toEqual(["notes_append"]);
      expect(artifact.smokeActions).toContain("ping");
      expect(artifact.clientSlots).toContain("WorkspaceComponent");
      // warn 通道观测：最小上下文（无 storage 注入）触发模板示例 warn 恰 1 条
      const warnChannel = issues.filter((i) => i.check === "tarball.warnChannel");
      expect(warnChannel.length).toBe(1);
      expect(warnChannel[0].message).toContain("template.storage-channel-missing");
    },
  );

  it("负例 1：双层嵌套导出——build 模式拦截且错误可定位", async () => {
    const { verifyBuildIife } = await import("./app-verify.mjs");
    const issues = await verifyBuildIife(negatives.nested, { skipBuild: true });
    const errs = issues.filter((i) => i.severity === "error");
    expect(summarizeIssues(issues).passed).toBe(false);
    expect(errs.some((i) => i.check === "iife.shape" && i.message.includes("双层嵌套"))).toBe(true);
  });

  it("负例 2：process 泄漏——build 模式拦截且错误可定位", async () => {
    const { verifyBuildIife } = await import("./app-verify.mjs");
    const issues = await verifyBuildIife(negatives.leak, { skipBuild: true });
    const errs = issues.filter((i) => i.severity === "error");
    expect(summarizeIssues(issues).passed).toBe(false);
    expect(errs.some((i) => i.check === "iife.nodeLeak" && i.message.includes("process.env"))).toBe(true);
  });

  it("负例 3：缺 clientEntry——build 模式拦截且错误可定位", async () => {
    const { verifyBuildIife } = await import("./app-verify.mjs");
    const issues = await verifyBuildIife(negatives.noclient, { skipBuild: true });
    const errs = issues.filter((i) => i.severity === "error");
    expect(summarizeIssues(issues).passed).toBe(false);
    expect(errs.some((i) => i.check === "manifest.clientEntry" && i.message.includes("缺少 clientEntry"))).toBe(true);
  });

  it("负例 4：policy 词汇非法——source 模式拦截（sideEffect 词汇外/未知字段/权限越面）", async () => {
    const dir = path.join(env.parent, "neg-policy");
    await fs.cp(env.product, dir, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}node_modules`),
    });
    const p = path.join(dir, "src", "server.ts");
    const src = await fs.readFile(p, "utf-8");
    const tampered = src
      .replace('sideEffect: "read-only"', 'sideEffect: "destroy-everything"')
      .replace(/const PLAN_SAFE: ExecutionPolicy = \{/, "const PLAN_SAFE: ExecutionPolicy = {\n  bogusField: true,");
    await fs.writeFile(p, tampered, "utf-8");
    const issues = await verifySource(dir, await platformContract());
    const errs = issues.filter((i) => i.severity === "error");
    expect(errs.some((i) => i.check === "policy.sideEffect" && i.message.includes("destroy-everything"))).toBe(true);
    expect(errs.some((i) => i.check === "policy.field" && i.message.includes("bogusField"))).toBe(true);
  });
});
