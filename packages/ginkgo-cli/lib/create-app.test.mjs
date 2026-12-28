import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseCreateArgs,
  normalizeAppId,
  platformRangeFor,
  validateCreateInput,
  assertTargetDirEmpty,
  applyTokens,
  createApp,
  buildTokens,
  detectPackageManager,
  resolveTemplateDir,
  loadPlatformContract,
  nextStepsMessage,
  readReactVersion,
  readAiVersion,
  CREATE_APP_TOKENS,
  FALLBACK_PLATFORM_RANGE,
} from "./create-app.mjs";
import { FALLBACK_CLIENT_ABI, FALLBACK_PLATFORM_VERSION } from "./sdk-runtime.mjs";

const CLI_PKG_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

describe("parseCreateArgs", () => {
  it("CREATE_APP_TOKENS 与 buildTokens 键集合严格相等（单一来源契约）", () => {
    const tokens = buildTokens({
      appId: "a",
      appName: "b",
      packageName: "@s/c",
      description: "d",
      cliVersion: "1.0.0",
      contract: { platformRange: ">=0.3.0 <0.4.0", clientAbi: 1 },
      reactVersion: "19.0.0",
    });
    expect(Object.keys(tokens)).toEqual([...CREATE_APP_TOKENS]);
  });

  it("位置参数 + 默认值", () => {
    const r = parseCreateArgs(["my-app"]);
    expect(r.error).toBeUndefined();
    expect(r.dir).toBe("my-app");
    expect(r.options).toMatchObject({
      template: "basic",
      yes: false,
      install: false,
    });
  });

  it("完整选项", () => {
    const r = parseCreateArgs([
      "x",
      "--id", "my-app",
      "--name", "我的应用",
      "--package", "@team/my-app",
      "--description", "描述",
      "--template", "basic",
      "--install",
      "--yes",
    ]);
    expect(r.error).toBeUndefined();
    expect(r.options).toMatchObject({
      id: "my-app",
      name: "我的应用",
      packageName: "@team/my-app",
      description: "描述",
      template: "basic",
      install: true,
      yes: true,
    });
  });

  it("用法错误：缺目录 / 多目录 / 未知选项 / 选项缺值", () => {
    expect(parseCreateArgs([]).error).toContain("用法");
    expect(parseCreateArgs(["a", "b"]).error).toContain("用法");
    expect(parseCreateArgs(["a", "--nope"]).error).toContain("未知选项");
    expect(parseCreateArgs(["a", "--id"]).error).toContain("--id 需要一个值");
  });
});

describe("normalizeAppId", () => {
  it("常规与非法字符规整", () => {
    expect(normalizeAppId("my-app")).toBe("my-app");
    expect(normalizeAppId("My Cool App!")).toBe("my-cool-app");
    expect(normalizeAppId("…前置")).toBe("my-app");
    expect(normalizeAppId("app--__--x")).toBe("app-__-x");
    expect(normalizeAppId("a".repeat(100))).toHaveLength(64);
  });
});

describe("platformRangeFor", () => {
  it("0.x 锁 minor；>=1.0 锁 major", () => {
    expect(platformRangeFor("0.3.0")).toBe(">=0.3.0 <0.4.0");
    expect(platformRangeFor("0.10.2")).toBe(">=0.10.2 <0.11.0");
    expect(platformRangeFor("1.2.3")).toBe(">=1.2.3 <2.0.0");
  });
});

describe("validateCreateInput", () => {
  it("合法输入零错误", () => {
    expect(
      validateCreateInput({
        appId: "my-app",
        packageName: "@team/my-app",
        template: "basic",
      })
    ).toEqual([]);
  });

  it("非法 appId / 包名 / 模板", () => {
    const errors = validateCreateInput({
      appId: "Bad Id!",
      packageName: "not-scoped",
      template: "nope",
    });
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain("未知模板");
    expect(errors[1]).toContain("appId 非法");
    expect(errors[2]).toContain("包名非法");
  });
});

describe("applyTokens", () => {
  it("替换并检出残留占位符", () => {
    const { content, leftovers } = applyTokens(
      "id=__APP_ID__, v=^__GINKGO_VERSION__, other=__UNKNOWN_TOKEN__",
      { __APP_ID__: "x", __GINKGO_VERSION__: "1.0.0" }
    );
    expect(content).toBe("id=x, v=^1.0.0, other=__UNKNOWN_TOKEN__");
    expect(leftovers).toEqual(["__UNKNOWN_TOKEN__"]);
  });
});

describe("assertTargetDirEmpty", () => {
  it("不存在 / 空目录通过；非空拒绝", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-create-test-"));
    try {
      await assertTargetDirEmpty(path.join(tmp, "not-exist"));
      await assertTargetDirEmpty(tmp);
      await fs.writeFile(path.join(tmp, "a.txt"), "x");
      await expect(assertTargetDirEmpty(tmp)).rejects.toThrow("非空");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("模板解析与端到端创建", () => {
  it("resolveTemplateDir 优先命中 CLI 分发副本（templates/app）", async () => {
    const dir = await resolveTemplateDir(CLI_PKG_ROOT, "basic");
    expect(dir).not.toBeNull();
    // 分发副本存在（assemble 同步）时优先于仓库回退；
    // 若当前 checkout 未 assemble，则回退到 app-build/template——两者必居其一
    expect(dir.replace(/\\/g, "/")).toMatch(
      /ginkgo-cli\/templates\/app|ginkgo-app-build\/template$/
    );
  });

  it("分发副本缺失时回退仓库模板（app-build/template）", async () => {
    // 用不存在的假根触发回退链第二候选
    const fakeRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ginkgo-create-noroot-")
    );
    try {
      // 假根旁边放 app-build/template 的相对位置不可控，改为直接验证：
      // 临时改名 CLI templates/app 期间应回退成功
      const distDir = path.join(CLI_PKG_ROOT, "templates", "app");
      const distBak = path.join(
        CLI_PKG_ROOT,
        "templates",
        `.app.bak-${process.pid}`
      );
      const hasDist = await fs.stat(distDir).then(() => true).catch(() => false);
      if (hasDist) await fs.rename(distDir, distBak);
      try {
        const dir = await resolveTemplateDir(CLI_PKG_ROOT, "basic");
        expect(dir).not.toBeNull();
        expect(dir.replace(/\\/g, "/")).toContain("ginkgo-app-build/template");
      } finally {
        if (hasDist) await fs.rename(distBak, distDir);
      }
    } finally {
      await fs.rm(fakeRoot, { recursive: true, force: true });
    }
  });

  it("loadPlatformContract 解析到 app-sdk 常量（仓库形态不回退）", async () => {
    const contract = await loadPlatformContract(CLI_PKG_ROOT);
    expect(contract.platformRange).toMatch(/^>=\d+\.\d+\.\d+ <\d+\.\d+\.\d+$/);
    expect(contract.clientAbi).toBeGreaterThanOrEqual(1);
    // 仓库形态应命中 app-sdk（runtime 副本或 workspace 兄弟包），不回退
    expect(contract.source).toBe("app-sdk");
    expect(contract.platformRange).toBe(">=0.3.0 <0.4.0");
  });

  it("loadPlatformContract fallback = 硬失败（O8 硬化：拒绝回退值盖章并指引重装）", async () => {
    const fallbackLoader = async () => ({
      source: "fallback",
      platformVersion: FALLBACK_PLATFORM_VERSION,
      clientAbi: FALLBACK_CLIENT_ABI,
    });
    await expect(
      loadPlatformContract(CLI_PKG_ROOT, fallbackLoader)
    ).rejects.toThrow(/硬失败|回退值盖章|重装|cli:assemble/);
  });

  it("createApp：真实模板全量创建，无占位符残留，盖章正确", async () => {
    const templateDir = await resolveTemplateDir(CLI_PKG_ROOT, "basic");
    const target = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-create-e2e-"));
    try {
      const tokens = buildTokens({
        appId: "my-app",
        appName: "我的应用",
        packageName: "@team/my-app",
        description: "测试应用",
        cliVersion: "9.9.9",
        contract: { platformRange: ">=0.3.0 <0.4.0", clientAbi: 1 },
        reactVersion: "19.3.1",
        aiVersion: "5.0.299",
      });
      const result = await createApp({ targetDir: target, templateDir, tokens });
      expect(result.leftovers).toEqual([]);
      expect(result.written.length).toBeGreaterThanOrEqual(8);

      const pkg = JSON.parse(
        await fs.readFile(path.join(target, "package.json"), "utf-8")
      );
      expect(pkg.name).toBe("@team/my-app");
      expect(pkg.description).toBe("测试应用");
      expect(pkg.dependencies["@ginkgolab/app-sdk"]).toBe("^9.9.9");
      expect(pkg.devDependencies["@ginkgolab/app-build"]).toBe("^9.9.9");
      // ai：server 工具构造的外置运行时依赖（产物不内联，宿主供给）
      expect(pkg.dependencies.ai).toBe("^5.0.299");
      expect(pkg.devDependencies.ai).toBeUndefined();
      // react 仅 devDependencies（类型与转译；运行时由宿主 shim 注入）
      expect(pkg.devDependencies.react).toBe("^19.3.1");
      expect(pkg.dependencies.react).toBeUndefined();

      const manifest = await fs.readFile(
        path.join(target, "src", "manifestMeta.ts"),
        "utf-8"
      );
      expect(manifest).toContain('id: "my-app"');
      expect(manifest).toContain('package: "@team/my-app"');
      expect(manifest).toContain('platform: ">=0.3.0 <0.4.0"');
      expect(manifest).toContain("clientAbi: 1");

      // 标准 JSX 形态：客户端入口为 .tsx 且 tsconfig 声明 jsx
      expect(
        result.written.some((f) => f.endsWith("src/clientRuntime.tsx"))
      ).toBe(true);
      const tsconfig = JSON.parse(
        await fs.readFile(path.join(target, "tsconfig.json"), "utf-8")
      );
      expect(tsconfig.compilerOptions.jsx).toBe("react-jsx");
    } finally {
      await fs.rm(target, { recursive: true, force: true });
    }
  });
});

describe("detectPackageManager / nextStepsMessage", () => {
  it("readReactVersion 返回可用的 semver 版本（runtime 捆绑 → cwd → 回退链）", async () => {
    const version = await readReactVersion(CLI_PKG_ROOT);
    expect(version).toMatch(/^\d+\.\d+/);
  });

  it("readAiVersion 返回可用的 semver 版本（与平台 ai 依赖同链）", async () => {
    const version = await readAiVersion(CLI_PKG_ROOT);
    expect(version).toMatch(/^5\.\d+/);
  });

  it("user-agent 探测", () => {
    expect(detectPackageManager({ npm_config_user_agent: "pnpm/9.0.0" })).toBe("pnpm");
    expect(detectPackageManager({ npm_config_user_agent: "yarn/1.22.0" })).toBe("yarn");
    expect(detectPackageManager({})).toBe("npm");
  });

  it("闭环指引含关键步骤", () => {
    const msg = nextStepsMessage({
      targetDir: "/tmp/my-app",
      packageName: "@team/my-app",
      packageManager: "pnpm",
    });
    expect(msg).toContain("pnpm install");
    expect(msg).toContain("ginkgo dev");
    expect(msg).toContain("ginkgo capabilities");
  });
});

/**
 * 静态回退值守卫：与 app-sdk 源码常量对齐（防漂移）。
 * 仓库形态直接读兄弟包源码；独立 CLI 包测试环境无兄弟包时跳过。
 */
describe("平台契约静态回退守卫", () => {
  it("FALLBACK_PLATFORM_RANGE / FALLBACK_CLIENT_ABI 与 app-sdk 常量一致", async () => {
    const sdkSrcPath = path.join(
      CLI_PKG_ROOT,
      "..",
      "ginkgo-app-sdk",
      "src",
      "compatibility.ts"
    );
    const src = await fs.readFile(sdkSrcPath, "utf-8").catch(() => null);
    if (!src) {
      // 独立 CLI 包环境（无 workspace 兄弟包）：跳过
      return;
    }
    const apiVersion = /PLATFORM_APP_API_VERSION = "([^"]+)"/.exec(src)?.[1];
    const clientAbi = Number(
      /CLIENT_RUNTIME_ABI_VERSION = (\d+)/.exec(src)?.[1]
    );
    expect(apiVersion).toBeTruthy();
    expect(platformRangeFor(apiVersion)).toBe(FALLBACK_PLATFORM_RANGE);
    expect(clientAbi).toBe(FALLBACK_CLIENT_ABI);
  });

  it("FALLBACK_AI_VERSION 与平台 ai 依赖声明一致（harness-core 同源防漂移）", async () => {
    const hcPkgPath = path.join(
      CLI_PKG_ROOT,
      "..",
      "ginkgo-harness-core",
      "package.json"
    );
    const pkg = JSON.parse(await fs.readFile(hcPkgPath, "utf-8").catch(() => "null"));
    if (typeof pkg !== "object" || !pkg) {
      // 独立 CLI 包环境（无 workspace 兄弟包）：跳过
      return;
    }
    const { FALLBACK_AI_VERSION } = await import("./create-app.mjs");
    expect(pkg.dependencies?.ai).toBe(FALLBACK_AI_VERSION);
  });

  it("app-vocab 词汇与宿主加载器字面量一致（同源校验防漂移）", async () => {
    const { APP_ID_RE, SCOPED_PACKAGE_RE, JS_ENTRY_RE } = await import(
      "./app-vocab.mjs"
    );
    const loaderSrc = await fs
      .readFile(
        path.join(CLI_PKG_ROOT, "..", "..", "src", "lib", "apps", "devAppLoader.ts"),
        "utf-8"
      )
      .catch(() => null);
    const appSpecSrc = await fs
      .readFile(
        path.join(CLI_PKG_ROOT, "..", "..", "src", "lib", "apps", "appSpec.ts"),
        "utf-8"
      )
      .catch(() => null);
    if (!loaderSrc || !appSpecSrc) return; // 独立 CLI 包环境：跳过
    // id 词汇：devAppLoader 的 APP_ID_RE 字面量
    expect(loaderSrc).toContain("[a-z0-9_-]{0,63}");
    // JS 产物判定：devAppLoader 的 JS_ENTRY_RE 字面量
    expect(loaderSrc).toContain("\\.(?:m?js)$");
    // scoped 包名：appSpec 的 SCOPED_NPM_SPEC 包名段字面量
    expect(appSpecSrc).toContain("[a-z0-9._-]*\\/");
    // 三条 CLI 侧词汇与宿主语义同构
    expect(APP_ID_RE.test("demo-app")).toBe(true);
    expect(APP_ID_RE.test("Bad Id")).toBe(false);
    expect(SCOPED_PACKAGE_RE.test("@s/demo")).toBe(true);
    expect(SCOPED_PACKAGE_RE.test("not-scoped")).toBe(false);
    expect(JS_ENTRY_RE.test("dist/install.js")).toBe(true);
    expect(JS_ENTRY_RE.test("src/install.ts")).toBe(false);
  });
});
