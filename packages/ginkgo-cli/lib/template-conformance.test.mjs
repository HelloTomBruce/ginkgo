import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildTokens,
  createApp,
  loadPlatformContract,
  readReactVersion,
  readZodVersion,
  resolveTemplateDir,
} from "./create-app.mjs";

/**
 * 模板自检测试（TASK-129，O8/T5.3：脚手架双形态 conformance）。
 *
 * `ginkgo create` 的产物必须是一份「双面最小 conformance 示例」：
 * - 服务端四接缝（buildSystemPrompt / getTools / dispatchAction / httpHandlers）
 *   + 权限/执行策略四声明成对齐全（permissions / toolPermissions /
 *   actionPolicies / httpHandlers.policy，RFC-2 §10.2 声明样式）；
 * - warn 遥测出口示例在位（AppToolsContext 接缝，DEC-1798186520574③）；
 * - 依赖单向：无宿主 `@/` import、tsconfig 无 `@/*` 穿透；
 * - 产物可装载（dev 源码通道同构 import：defineApp runtime 档校验 + getTools/
 *   dispatchAction 行为断言——真实双通道安装冒烟归 TASK-130）。
 *
 * 模板单一事实来源 packages/ginkgo-app-build/template（分发副本由 assemble
 * 步骤 13 同步，cli-template-guard 防漂移）——本测试消费分发副本，同时覆盖
 * create 盖章后的最终形态。
 */

const CLI_PKG_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

/** 生成一份盖章后的产物（真实 createApp 链路，消费分发副本） */
async function scaffoldProduct() {
  const templateDir = await resolveTemplateDir(CLI_PKG_ROOT, "basic");
  if (!templateDir) throw new Error("模板缺失（templates/app）");
  const contract = await loadPlatformContract(CLI_PKG_ROOT);
  const tokens = buildTokens({
    appId: "conformance-app",
    appName: "模板自检应用",
    packageName: "@team/conformance-app",
    description: "模板自检",
    cliVersion: "9.9.9",
    contract,
    reactVersion: await readReactVersion(CLI_PKG_ROOT),
    zodVersion: await readZodVersion(CLI_PKG_ROOT),
  });
  // 产物生成在 CLI 包内的临时子目录（不在系统临时区）：装载断言里 install.ts
  // 的裸说明符（@ginkgolab/app-sdk / ai）要经 Node 逐级向上解析命中 workspace
  // 的 node_modules——系统临时目录会走丢解析链。afterAll 全量清理。
  const stamp = `${process.pid}-${Date.now()}`;
  const parent = path.join(CLI_PKG_ROOT, `.tmp-conformance-${stamp}`);
  const target = path.join(parent, "app");
  const result = await createApp({ targetDir: target, templateDir, tokens });
  return { parent, target, result, contract };
}

describe("模板产物 conformance（TASK-129）", () => {
  let parent;
  let target;
  let result;

  beforeAll(async () => {
    ({ parent, target, result } = await scaffoldProduct());
  });

  afterAll(async () => {
    if (parent) {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  // ===== 产物完整性（盖章无残留） =====

  it("createApp 全量产出且零占位符残留", () => {
    expect(result.leftovers).toEqual([]);
    expect(result.written).toEqual(
      expect.arrayContaining([
        "package.json",
        "tsconfig.json",
        "tsup.config.ts",
        "src/manifestMeta.ts",
        "src/server.ts",
        "src/install.ts",
        "src/clientContract.ts",
        "src/clientRuntime.tsx",
      ])
    );
  });

  // ===== 四声明成对齐全（RFC-2 §10.2 声明样式 / 指南 §4.9） =====

  it("manifest 声明齐全：permissions 非空 + 兼容声明 + clientEntry + bundledDeps", async () => {
    const src = await fs.readFile(
      path.join(target, "src", "manifestMeta.ts"),
      "utf-8"
    );
    const permissions = /permissions\s*:\s*\[([^\]]*)\]/.exec(src)?.[1] ?? "";
    expect(permissions.trim().length).toBeGreaterThan(0);
    for (const perm of [...permissions.matchAll(/"([^"]+)"/g)].map((m) => m[1])) {
      expect(perm).toMatch(
        /^(datasources\.read|workspace\.read|workspace\.write|shell\.execute|network\.outbound|mcp\.access|app\.storage)$/
      );
    }
    expect(src).toContain('engines: { platform: ">=');
    expect(src).toMatch(/clientAbi:\s*\d+/);
    expect(src).toContain('clientEntry: "dist/client-runtime.global.js"');
    expect(src).toContain('"@ginkgolab/app-sdk"');
  });

  it("server 四接缝最小实现齐备", async () => {
    const src = await fs.readFile(path.join(target, "src", "server.ts"), "utf-8");
    expect(src).toContain("buildSystemPrompt");
    expect(src).toContain("getTools");
    // dispatchAction 三参签名（第三参 ctx: AppActionContext——RFC-2 F4.6 透出口）
    expect(src).toMatch(
      /dispatchAction\s*\(\s*action\s*:\s*string\s*,\s*payload\s*:\s*Record<[^>]*>\s*,\s*ctx\s*:\s*AppActionContext\s*\)/
    );
    expect(src).toContain("httpHandlers");
  });

  it("toolPermissions 与 getTools 工具名成对（未登记 = default deny 丢弃）", async () => {
    const src = await fs.readFile(path.join(target, "src", "server.ts"), "utf-8");
    // getTools 定义点（带冒号属性形态；注释里的提及不算）后的第一个 return 即工具集
    const getToolsIdx = src.search(/getTools\s*:\s*\(/);
    expect(getToolsIdx).toBeGreaterThan(-1);
    const returned = /\breturn\s+(?:defineTools\()\s*\{([^}]*)\}/.exec(src.slice(getToolsIdx))?.[1] ?? "";
    const returnedTools = [...returned.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map(
      (m) => m[1]
    );
    expect(returnedTools.length).toBeGreaterThan(0);
    // toolPermissions 的键必须是 getTools 返回工具的子集（模板最小形态为恒等）
    const tpBlock = /toolPermissions\s*:\s*\{([\s\S]*?)\}/.exec(src)?.[1] ?? "";
    const tpKeys = [...tpBlock.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map(
      (m) => m[1]
    );
    expect(tpKeys.length).toBeGreaterThan(0);
    for (const key of tpKeys) {
      expect(returnedTools).toContain(key);
    }
    // 每个映射值是合法权限词汇
    for (const perm of [...tpBlock.matchAll(/"([a-z.]+)"/g)].map((m) => m[1])) {
      expect([
        "datasources.read",
        "workspace.read",
        "workspace.write",
        "shell.execute",
        "network.outbound",
        "mcp.access",
        "app.storage",
      ]).toContain(perm);
    }
  });

  it("actionPolicies / httpHandlers policy：ExecutionPolicy 词汇合法且 policyVersion 引用平台常量", async () => {
    const src = await fs.readFile(path.join(target, "src", "server.ts"), "utf-8");
    // policyVersion 一律引用平台常量（硬编码数字会在代际演进时失配 policy-invalid）
    expect(src).not.toMatch(/policyVersion\s*:\s*\d/);
    expect(src).toContain("EXECUTION_POLICY_VERSION");
    // sideEffect 词汇三值；modeScopes ⊆ {plan, build} 且非空
    for (const m of src.matchAll(/sideEffect\s*:\s*"([^"]+)"/g)) {
      expect(["read-only", "mutating", "external"]).toContain(m[1]);
    }
    for (const scope of src.match(/modeScopes\s*:\s*\[[^\]]*\]/g) ?? []) {
      expect(scope).toMatch(/\["(plan|build)"/);
      for (const m of scope.matchAll(/"(plan|build)"/g)) {
        expect(["plan", "build"]).toContain(m[1]);
      }
    }
    // actionPolicies 与 httpHandlers policy 两个声明面都在
    expect(src).toContain("actionPolicies:");
    expect(src).toMatch(/policy\s*:\s*\{/);
    // 两种教学形态齐备：plan/build 双档放行（read-only）+ 仅 Build（mutating）
    const apBlock = /actionPolicies\s*:\s*\{([\s\S]*?)\n\s*\}/.exec(src)?.[1] ?? "";
    expect(apBlock).toMatch(/PLAN_SAFE/);
    expect(apBlock).toMatch(/BUILD_ONLY_MUTATING/);
  });

  it("声明一致性：所有 requiredPermissions / toolPermissions 值 ⊆ manifest.permissions", async () => {
    const [serverSrc, manifestSrc] = await Promise.all([
      fs.readFile(path.join(target, "src", "server.ts"), "utf-8"),
      fs.readFile(path.join(target, "src", "manifestMeta.ts"), "utf-8"),
    ]);
    const declared = new Set(
      [
        ...(manifestSrc.match(/permissions\s*:\s*\[([^\]]*)\]/)?.[1] ?? "").matchAll(
          /"([^"]+)"/g
        ),
      ].map((m) => m[1])
    );
    expect(declared.size).toBeGreaterThan(0);
    for (const m of serverSrc.matchAll(/requiredPermissions\s*:\s*\[([^\]]*)\]/g)) {
      for (const p of [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1])) {
        expect(
          declared.has(p),
          `server 声明的 requiredPermissions "${p}" 未在 manifest.permissions 申请（default deny 注入面会缺席）`
        ).toBe(true);
      }
    }
    // toolPermissions 值同样 ⊆ manifest.permissions
    const tpBlock = /toolPermissions\s*:\s*\{([\s\S]*?)\}/.exec(serverSrc)?.[1] ?? "";
    for (const p of [...tpBlock.matchAll(/"([a-z.]+)"/g)].map((m) => m[1])) {
      expect(declared.has(p)).toBe(true);
    }
  });

  // ===== warn 遥测示例（DEC-1798186520574③） =====

  it("warn 使用示例在位（AppToolsContext 接缝；仅 getTools 通道消费）", async () => {
    const src = await fs.readFile(path.join(target, "src", "server.ts"), "utf-8");
    // AppToolsContext 类型面 + 可选调用形态（不抛断）+ 裁决挂钩注释
    expect(src).toContain("AppToolsContext");
    expect(src).toMatch(/ctx\.warn\?\.\(/);
    expect(src).toContain("DEC-1798186520574");
    // warn 只出现在 getTools 段（buildSystemPrompt 通道不注入，通道分离纪律）
    const getToolsIdx = src.indexOf("getTools");
    const warnIdx = src.indexOf("ctx.warn?.(");
    expect(warnIdx).toBeGreaterThan(getToolsIdx);
  });

  // ===== 依赖单向（应用包禁穿透宿主） =====

  it("产物无宿主 @/ import；tsconfig 无 @/* 穿透", async () => {
    const srcFiles = result.written.filter((f) => f.startsWith("src/"));
    expect(srcFiles.length).toBeGreaterThan(0);
    for (const rel of srcFiles) {
      const content = await fs.readFile(path.join(target, rel), "utf-8");
      expect(
        content.match(/from\s+["']@\/|import\s+["']@\//),
        `${rel} 出现宿主 @/ import（依赖单向红线）`
      ).toBeNull();
    }
    const tsconfig = JSON.parse(
      await fs.readFile(path.join(target, "tsconfig.json"), "utf-8")
    );
    expect(tsconfig.compilerOptions.paths).toBeUndefined();
    expect(JSON.stringify(tsconfig)).not.toContain("@/*");
  });

  it("client 面最小时隙：welcomeMessage + IIFE 平铺导出（防静默降级形态）", async () => {
    const contractSrc = await fs.readFile(
      path.join(target, "src", "clientContract.ts"),
      "utf-8"
    );
    expect(contractSrc).toMatch(/welcomeMessage\s*:\s*["'`]/);
    const runtimeSrc = await fs.readFile(
      path.join(target, "src", "clientRuntime.tsx"),
      "utf-8"
    );
    // 平铺 named export = 插槽键（嵌套对象导出会被宿主静默回落通用视图）
    expect(runtimeSrc).toMatch(/export\s*\{[^}]*as\s+WorkspaceComponent\s*\}/);
    // 真实 import 语句不得出现 react-dom/client（挂载归宿主；注释提及不算）
    expect(runtimeSrc).not.toMatch(/import\s+[^"']*["']react-dom\/client["']/);
    // IIFE 全局名由 app-build 预设固定
    expect(runtimeSrc).toContain("__GINKGO_PLUGIN__");
  });

  it("package.json：C1 形态——defineTools + zod 进 dependencies（bundledDeps 内联），ai 外置依赖移除", async () => {
    const pkg = JSON.parse(
      await fs.readFile(path.join(target, "package.json"), "utf-8")
    );
    expect(pkg.dependencies["@ginkgolab/app-sdk"]).toMatch(/^\^/);
    expect(pkg.dependencies.zod).toMatch(/^\^/); // defineTool inputSchema 运行时依赖（bundledDeps 内联）
    expect(pkg.dependencies.ai).toBeUndefined(); // C1 迁移：示例改 defineTools，ai 依赖移除（DEC-1798188152984① 验证面由外仓应用承载）
    // react 只进 devDependencies（运行时由宿主 shim 注入）
    expect(pkg.devDependencies.react).toMatch(/^\^/);
    expect(pkg.dependencies.react).toBeUndefined();
  });

  // ===== 产物可装载（dev 源码通道同构最小 import） =====

  it("generated install.ts 可装载：defineApp runtime 校验通过 + warn/getTools/dispatchAction 行为正确", async () => {
    // ai/app-sdk 解析链与 dev 通道同构：临时工程向上命中 workspace node_modules。
    // GINKGO_HOME 隔离到临时目录（storage.ts 解析链的宿主引导前提）。
    const prevHome = process.env.GINKGO_HOME;
    const sandboxHome = path.join(parent, "ginkgo-home");
    process.env.GINKGO_HOME = sandboxHome;
    try {
      const mod = await import(pathToFileURL(path.join(target, "src", "install.ts")).href);
      const app = mod.default;
      // defineApp 装载成功 = runtime 档结构校验通过（id/welcomeMessage 必填面）
      expect(app.manifest.id).toBe("conformance-app");
      expect(app.manifest.permissions).toContain("app.storage");
      expect(app.client.welcomeMessage.trim().length).toBeGreaterThan(0);

      // warn 遥测行为：未注入 storage 时经 ctx.warn 上报（不抛断）
      const warnings = [];
      const tools = app.server.getTools({
        mode: "build",
        warn: (code, detail) => warnings.push({ code, detail }),
      });
      expect(warnings.length).toBe(1);
      expect(warnings[0].code).toContain("template.");
      // 工具名与 toolPermissions 恒等（default deny 成对纪律）
      expect(Object.keys(tools)).toEqual(Object.keys(app.server.toolPermissions));

      // storage 注入态：不产生 warn（通道齐备）
      const noWarn = [];
      const channel = {
        collection: () => ({
          get: async () => undefined,
          set: async () => undefined,
          update: async (fn) => fn(undefined),
        }),
      };
      app.server.getTools({ mode: "build", storage: channel, warn: (c) => noWarn.push(c) });
      expect(noWarn.length).toBe(0);

      // dispatchAction：ctx.mode 经宿主归一消费（AppActionContext）
      const reply = await app.server.dispatchAction("ping", { x: 1 }, { mode: "plan" });
      expect(reply).toMatchObject({ ok: true, action: "ping", mode: "plan" });
      // 写类动作（BUILD_ONLY_MUTATING）：Build 授权下可执行，双策略形态可跑通
      expect(await app.server.dispatchAction("notes_clear", {}, { mode: "build" })).toMatchObject({ ok: true });
      expect((await app.server.dispatchAction("nope", {}, {})).ok).toBe(false);
      // actionPolicies 覆盖两个教学形态：双档放行 + 仅 Build
      expect(app.server.actionPolicies.ping.modeScopes).toEqual(["plan", "build"]);
      expect(app.server.actionPolicies.notes_clear).toMatchObject({
        sideEffect: "mutating",
        modeScopes: ["build"],
        requiredPermissions: ["app.storage"],
      });

      // httpHandlers policy：ExecutionPolicy 词汇与平台代际常量同源
      const { EXECUTION_POLICY_VERSION } = await import("@ginkgolab/app-sdk");
      const handler = app.server.httpHandlers[0];
      expect(handler.method).toBe("GET");
      expect(handler.policy.policyVersion).toBe(EXECUTION_POLICY_VERSION);
      expect(handler.policy.sideEffect).toBe("read-only");
      expect(handler.policy.modeScopes).toEqual(["plan", "build"]);
      expect(handler.policy.requiredPermissions).toEqual(["app.storage"]);
      // handler 可执行（只读 collection；GINKGO_HOME 已隔离）
      const res = await handler.handler({ raw: new Request("http://x/notes"), params: {} });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, total: 0 });
    } finally {
      if (prevHome === undefined) delete process.env.GINKGO_HOME;
      else process.env.GINKGO_HOME = prevHome;
    }
  });
});
