import fs from "node:fs/promises";
import path from "node:path";
import { loadPlatformInfo, FALLBACK_PLATFORM_VERSION } from "./sdk-runtime.mjs";
import { APP_ID_RE, SCOPED_PACKAGE_RE } from "./app-vocab.mjs";

/**
 * ginkgo create（应用脚手架初始化）CLI 侧实现——纯函数/IO 封装，
 * 供 bin/ginkgo.mjs 的 create 子命令消费，可被单测覆盖。
 *
 * 设计契约（docs/cli-create-app-plan.md §3；O8 硬化，TASK-129）：
 * - 模板源：CLI 包内 templates/app/（assemble 同步分发）优先；仓库开发回退
 *   ../ginkgo-app-build/template（兄弟目录，注释锁定）；
 * - 盖章：deps 版本 = CLI 版本；engines.platform / clientAbi = 当前平台契约
 *   （sdk-runtime 解析）——**解析失败即硬失败**（显式报错退出并指引重装/升级，
 *   不再用静态回退值盖章：回退值一旦落后于平台，生成的兼容声明会在装载期
 *   被拒绝，把「环境缺件」放大成「产物不可用」）；
 * - 校验词汇与宿主同源（app-vocab.mjs 单一来源）。
 */

/** 平台契约静态回退（派生自 sdk-runtime 的版本字面量；守卫测试与 app-sdk 对齐） */
export const FALLBACK_PLATFORM_RANGE = (() => {
  const [major = 0, minor = 0] = FALLBACK_PLATFORM_VERSION.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const upper = major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`;
  return `>=${FALLBACK_PLATFORM_VERSION} <${upper}`;
})();

/**
 * create 的 token 词汇（单一来源：buildTokens 的键集合与此严格相等；
 * cli-template-guard 消费本清单做模板占位符白名单）。
 */
export const CREATE_APP_TOKENS = Object.freeze([
  "__APP_ID__",
  "__APP_NAME__",
  "__PACKAGE_NAME__",
  "__APP_DESCRIPTION__",
  "__GINKGO_VERSION__",
  "__PLATFORM_RANGE__",
  "__CLIENT_ABI__",
  "__REACT_VERSION__",
  "__ZOD_VERSION__",
]);

const KNOWN_TEMPLATES = new Set(["basic"]);

/**
 * 解析 create 子命令参数：位置参数 = 目标目录；其余为选项。
 * 返回 { dir, options, error }（error 非空即用法错误）。
 */
export function parseCreateArgs(args) {
  const options = {
    id: undefined,
    name: undefined,
    packageName: undefined,
    description: undefined,
    template: "basic",
    yes: false,
    install: false,
  };
  const dirs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const takeValue = (flag) => {
      const value = args[i + 1];
      if (!value || value.startsWith("-")) {
        return { error: `${flag} 需要一个值` };
      }
      i += 1;
      return { value };
    };
    if (arg === "--yes" || arg === "-y") {
      options.yes = true;
    } else if (arg === "--install") {
      options.install = true;
    } else if (arg === "--id") {
      const r = takeValue(arg);
      if (r.error) return { error: r.error };
      options.id = r.value;
    } else if (arg === "--name") {
      const r = takeValue(arg);
      if (r.error) return { error: r.error };
      options.name = r.value;
    } else if (arg === "--package") {
      const r = takeValue(arg);
      if (r.error) return { error: r.error };
      options.packageName = r.value;
    } else if (arg === "--description") {
      const r = takeValue(arg);
      if (r.error) return { error: r.error };
      options.description = r.value;
    } else if (arg === "--template") {
      const r = takeValue(arg);
      if (r.error) return { error: r.error };
      options.template = r.value;
    } else if (arg.startsWith("-")) {
      return { error: `未知选项：${arg}` };
    } else {
      dirs.push(arg);
    }
  }
  if (dirs.length !== 1) {
    return { error: "用法: ginkgo create <目录> [--id <appId>] [--name <显示名>] [--package <@scope/name>] [--description <描述>] [--template basic] [--install] [--yes]" };
  }
  return { dir: dirs[0], options };
}

/** 目录名 → 合法 appId（小写、非法字符折成 -、去首部非法、裁剪长度） */
export function normalizeAppId(dirName) {
  const normalized = dirName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 64)
    .replace(/[-_]+$/, "");
  return normalized || "my-app";
}

/**
 * 平台 API 版本 → 兼容范围（与官方应用声明口径一致）：
 * 0.x 锁 minor（^0.3.0 → >=0.3.0 <0.4.0）；>=1.0 锁 major。
 */
export function platformRangeFor(apiVersion) {
  const parts = String(apiVersion)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const [major = 0, minor = 0, patch = 0] = parts;
  const base = `${major}.${minor}.${patch}`;
  const upper =
    major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`;
  return `>=${base} <${upper}`;
}

/**
 * 平台契约盖章取值：sdk-runtime.loadPlatformInfo 读取当前平台常量。
 * **fallback 即硬失败（O8 / TASK-129 硬化）**：模板生成物的兼容声明
 * （engines.platform / clientAbi）必须与宿主一致——静态回退值一旦落后于
 * 平台，生成物在装载期被拒绝。解析失败时显式抛错（调用方转为错误退出并
 * 指引重装/升级），不再用回退值盖章。
 *
 * 返回 { platformRange, clientAbi, source: "app-sdk" }；
 * loadInfo 参数仅供测试注入 fallback 形态。
 * @param {string} cliPkgRoot
 * @param {(root: string) => Promise<{source: string, platformVersion: string, clientAbi: number}>} [loadInfo]
 */
export async function loadPlatformContract(cliPkgRoot, loadInfo = loadPlatformInfo) {
  const info = await loadInfo(cliPkgRoot);
  if (info.source !== "app-sdk") {
    throw new Error(
      "[create] 未能从当前平台解析 app-sdk 契约常量（PLATFORM_APP_API_VERSION / CLIENT_RUNTIME_ABI_VERSION）。\n" +
        "模板生成物的兼容声明必须与宿主一致，拒绝用静态回退值盖章（O8 硬化）。\n" +
        "请确认 @ginkgolab/cli 安装完整后重试：npm i -g @ginkgolab/cli@latest（或 pnpm cli:assemble 同步仓库开发形态）"
    );
  }
  return {
    platformRange: platformRangeFor(info.platformVersion),
    clientAbi: info.clientAbi,
    source: "app-sdk",
  };
}

/** 模板目录解析：CLI 包内 templates/app 优先；仓库开发回退 app-build 兄弟包 */
export async function resolveTemplateDir(cliPkgRoot, template = "basic") {
  const candidates = [
    path.join(cliPkgRoot, "templates", template === "basic" ? "app" : template),
    path.join(cliPkgRoot, "..", "ginkgo-app-build", "template"),
  ];
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) return candidate;
    } catch {
      // 下一个
    }
  }
  return null;
}

/** 盖章值非法字符（引号/反斜杠/换行/控制符会破坏生成的 TS/JSON） */
const UNSAFE_TEXT_RE = /["\\\n\r\u0000-\u001f]/;

/** 输入校验（返回错误文案数组，空数组 = 通过） */
export function validateCreateInput({ appId, packageName, template, name, description }) {
  const errors = [];
  if (!KNOWN_TEMPLATES.has(template)) {
    errors.push(
      `未知模板 "${template}"（当前仅支持：${[...KNOWN_TEMPLATES].join(", ")}）`
    );
  }
  if (!APP_ID_RE.test(appId)) {
    errors.push(
      `appId 非法：${appId}（要求 /^[a-z0-9][a-z0-9_-]{0,63}$/，如 "my-app"）`
    );
  }
  if (!SCOPED_PACKAGE_RE.test(packageName)) {
    errors.push(
      `包名非法：${packageName}（要求 @scope/name 形态，如 "@my-team/my-app"；发布安装需要 scoped 包名）`
    );
  }
  for (const [label, value] of [["显示名", name], ["描述", description]]) {
    if (typeof value === "string" && UNSAFE_TEXT_RE.test(value)) {
      errors.push(
        `${label}含非法字符（引号/反斜杠/换行/控制符会破坏生成文件），请改用纯文本`
      );
    }
  }
  return errors;
}

/** 目录必须不存在或为空（非空直接拒绝，不做 --force 覆盖） */
export async function assertTargetDirEmpty(targetDir) {
  let entries;
  try {
    entries = await fs.readdir(targetDir);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
  if (entries.length > 0) {
    throw new Error(
      `目标目录非空：${targetDir}（含 ${entries.length} 个条目）——请换空目录或先清空`
    );
  }
}

const TOKEN_RE = /__[A-Z][A-Z0-9_]*__/g;

/**
 * 非占位符的平台运行时全局（模板内容合法出现，不参与替换也不报残留）：
 * IIFE 全局名与宿主运行时桥（指南 §3.0 契约，稳定词汇）。
 * 导出供 cli-template-guard 守卫复用（单一来源）。
 */
export const NON_PLACEHOLDER_GLOBALS = new Set([
  "__GINKGO_PLUGIN__",
  "__GINKGO_RUNTIME__",
]);

/** 应用 token 替换（split/join，无正则注入面）；返回替换后内容与残留占位符 */
export function applyTokens(content, tokens) {
  let result = content;
  for (const [token, value] of Object.entries(tokens)) {
    result = result.split(token).join(value);
  }
  const leftovers = [
    ...new Set(
      (result.match(TOKEN_RE) ?? []).filter(
        (match) => !NON_PLACEHOLDER_GLOBALS.has(match)
      )
    ),
  ];
  return { content: result, leftovers };
}

/**
 * 递归复制模板并应用 token。文本文件（不含 NUL 字节）做 token 替换；
 * 二进制文件（图片/字体等，含 NUL）整 buffer 原样复制——统一 utf-8 读写
 * 会对其做有损转换。返回写入的文件相对路径与残留占位符汇总。
 */
export async function createApp({ targetDir, templateDir, tokens }) {
  await assertTargetDirEmpty(targetDir);
  const written = [];
  const leftoverSet = new Set();

  const copyRecursive = async (srcDir, destDir) => {
    await fs.mkdir(destDir, { recursive: true });
    for (const entry of await fs.readdir(srcDir, { withFileTypes: true })) {
      const src = path.join(srcDir, entry.name);
      const dest = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        await copyRecursive(src, dest);
        continue;
      }
      if (!entry.isFile()) continue;
      const buffer = await fs.readFile(src);
      if (buffer.includes(0)) {
        // 二进制：原样复制（不做任何替换）
        await fs.writeFile(dest, buffer);
        written.push(path.relative(targetDir, dest));
        continue;
      }
      const { content, leftovers } = applyTokens(buffer.toString("utf-8"), tokens);
      for (const leftover of leftovers) leftoverSet.add(leftover);
      await fs.writeFile(dest, content, "utf-8");
      written.push(path.relative(targetDir, dest));
    }
  };

  await copyRecursive(templateDir, targetDir);
  return { written: written.sort(), leftovers: [...leftoverSet].sort() };
}

/**
 * react devDep 盖章取值：CLI runtime 捆绑的 react（发布态/assemble 态）
 * → cwd node_modules 的 react（仓库开发态）→ 回退主版本字面量。
 * 只用于 devDependencies（类型与转译），运行时 react 由宿主注入（shim 改写），
 * 因此无需精确 pin——major 对齐即可。
 */
export async function readReactVersion(cliPkgRoot) {
  const candidates = [
    path.join(cliPkgRoot, "runtime", "node_modules", "react", "package.json"),
    path.join(process.cwd(), "node_modules", "react", "package.json"),
  ];
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(await fs.readFile(file, "utf-8"));
      if (typeof pkg.version === "string" && pkg.version.trim()) {
        return pkg.version.trim();
      }
    } catch {
      // 下一个候选
    }
  }
  return "19.0.0";
}

/** ai 依赖版本静态回退（守卫测试与 harness-core 的 ai 依赖声明对齐） */
export const FALLBACK_AI_VERSION = "5.0.299";

/**
 * ai dependencies 盖章取值（与 readReactVersion 同款解析链）：
 * CLI runtime 捆绑的 ai（发布态/assemble 态）→ cwd node_modules 的 ai
 * （仓库开发态）→ 回退字面量。`ai` 是模板 server 工具构造的外置运行时依赖
 * （产物不内联、由宿主供给），盖章与当前平台一致防类型/运行时漂移。
 */
/** 读 zod 版本（CLI runtime 捆绑 → cwd node_modules → 回退字面量）——
 * 模板 defineTool inputSchema 的运行时依赖（bundledDeps 内联），
 * 盖章与当前平台一致防类型/运行时漂移。（__AI_VERSION__ 随 C1 模板迁移移除：
 * 旧「ai 外置运行时依赖」的盖章机制与占位符一并退役，DEC-1798544770458） */
export async function readZodVersion(cliPkgRoot) {
  const candidates = [
    path.join(cliPkgRoot, "runtime", "node_modules", "zod", "package.json"),
    path.join(process.cwd(), "node_modules", "zod", "package.json"),
  ];
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(await fs.readFile(file, "utf-8"));
      if (typeof pkg.version === "string" && pkg.version.trim()) {
        return pkg.version.trim();
      }
    } catch {
      // 下一个候选
    }
  }
  return "4.6.7";
}

/** 构造 token 映射（盖章的唯一组装点） */
export function buildTokens({
  appId,
  appName,
  packageName,
  description,
  cliVersion,
  contract,
  reactVersion,
  zodVersion,
}) {
  return {
    __APP_ID__: appId,
    __APP_NAME__: appName,
    __PACKAGE_NAME__: packageName,
    __APP_DESCRIPTION__: description,
    __GINKGO_VERSION__: cliVersion,
    __PLATFORM_RANGE__: contract.platformRange,
    __CLIENT_ABI__: String(contract.clientAbi),
    __REACT_VERSION__: reactVersion,
    __ZOD_VERSION__: zodVersion,
  };
}

/** 包管理器探测（npm_config_user_agent 优先，缺省 npm） */
export function detectPackageManager(env = process.env) {
  const agent = env.npm_config_user_agent ?? "";
  if (agent.startsWith("pnpm")) return "pnpm";
  if (agent.startsWith("yarn")) return "yarn";
  return "npm";
}

/** 创建完成后的下一步指引（计划 §3.6 闭环文案） */
export function nextStepsMessage({ targetDir, packageName, packageManager }) {
  const dirLabel = targetDir === process.cwd() ? "." : targetDir;
  // npm 对非内建脚本必须带 run（pnpm/yarn 允许裸跑）
  const run = packageManager === "npm" ? "npm run" : packageManager;
  return [
    `下一步：`,
    `  cd ${dirLabel}`,
    `  ${packageManager} install`,
    `  ${run} dev              # tsup --watch（保持运行）`,
    `另开一个终端：`,
    `  ginkgo dev ${dirLabel}   # 平台加载链接产物，构建变化自动重启`,
    `发布：`,
    `  ${run} build && npm publish   # 去掉 private、换成你的 scope`,
    `  然后在「应用中心」安装（或 POST /api/apps/install { "packageSpec": "${packageName}" }）`,
    `能力速查：`,
    `  ginkgo capabilities        # 可注入的能力与可开发的扩展点`,
    `  cat CONTRACT.md            # 本项目的契约速查（create 按当前平台生成）`,
  ].join("\n");
}
