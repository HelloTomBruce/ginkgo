/**
 * 应用包的「运行时依赖」推导（发布期契约的唯一事实来源）。
 *
 * 背景：应用有两种依赖，语义完全不同——
 *   1. **构建期内联依赖**（Tier 2：`@ginkgolab/*`、`zod`、`ai` 等由 tsup
 *      noExternal 打进 dist）→ 运行期不需要出现在消费方依赖树。把它们写进
 *      published `dependencies` 就是**幽灵声明**：安装器仍会去解析/下载它们，
 *      还把它们拖进 peer 冲突（典型：`@ginkgolab/harness-core` → `@ai-sdk/*`
 *      → `peer zod@^3`，而平台是 zod 4）。
 *   2. **运行期外部依赖**（Tier 3：pg / mysql2 / pptxgenjs / sharp / ajv …）→
 *      必须声明，否则安装态 `require` 直接 MODULE_NOT_FOUND（历史上 ajv 就是
 *      靠"另一个应用的幽灵树"偶然供给的）。
 *
 * 本模块从**构建产物**里读出真正的外部依赖（服务端入口的裸 require/import），
 * 因此发布出去的 `dependencies` 可以精确等于"运行期真的会解析的东西"。
 *
 * 扫描范围只含服务端入口：`install` / `server` / tsup 共享 chunk。
 * `definition` / `client` / `client-runtime` 由宿主构建或浏览器 shim 消费，
 * 其外部依赖不属于 npm 安装树（写进 dependencies 同样是幽灵）。
 */
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";

const BUILTIN = new Set(builtinModules);

/**
 * 客户端件（不进 npm 依赖树）：它们的 external 由**宿主构建**或浏览器 shim 消费，
 * 写进 published `dependencies` 就是幽灵声明。
 *
 * 判定方向刻意是**排除表**而不是"匹配服务端入口 + 8 位哈希 chunk"：后者在 tsup
 * 换哈希长度 / 关掉 splitting 时会**静默漏扫** → 少声明 → 安装态 MODULE_NOT_FOUND。
 * 未知的新产物默认按"服务端件"纳入（多声明只是多几次解析，少声明会炸）。
 */
const CLIENT_FILE_RE = /^(client|definition|manifestMeta|isomorphic|dashboard)/;

/** 该 dist 产物是否参与服务端更新（install/server/chunk 等） */
export function isServerRuntimeFile(file) {
  return file.endsWith(".js") && !CLIENT_FILE_RE.test(file);
}

/**
 * 静态扫描看不到、但运行期确实需要的依赖（**逐条给理由**，禁止无理由添加）。
 */
export const RUNTIME_EXTERNAL_ALLOWLIST = {
  // duckdbLoader 用 createRequire 动态加载（绕过 Turbopack 的 eager external 提升）
  "@ginkgolab/app-analytics": ["@duckdb/node-api"],
  // video 的 CLI 二进制（envCheck/渲染链路按进程内解析定位，不走 require）
  "@ginkgolab/app-video": ["hyperframes"],
  // diagram 的**资产目录**（references/assets/scripts）从 runtime 镜像供给：
  // 代码已内联，但 assetResolver 需要真实包目录，安装器据此落地
  "@ginkgolab/app-general": ["@ginkgolab/diagram"],
  "@ginkgolab/app-ppt": ["@ginkgolab/diagram"],
};

/** 从 bare specifier 取包名（过滤相对路径、node 内置、模板字符串残片） */
export function packageNameOf(spec) {
  if (!spec || /^\$\{/.test(spec) || /\s/.test(spec)) return null;
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:")) return null;
  if (BUILTIN.has(spec) || BUILTIN.has(spec.split("/")[0])) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

async function scanFile(file, out) {
  const content = await fs.readFile(file, "utf8");
  const patterns = [
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of content.matchAll(re)) {
      const name = packageNameOf(match[1]);
      if (name) out.add(name);
    }
  }
  return out;
}

/** 服务端产物里真实出现的外部包名集合（不含 allowlist） */
export async function collectRuntimeExternals(distDir) {
  const found = new Set();
  let files;
  try {
    files = await fs.readdir(distDir);
  } catch (err) {
    // **不静默返回空集**：空集会让 verify-pack 的断言变成空转（假绿）。
    throw new Error(
      `${distDir} 不存在——先构建（pnpm -r --filter "./packages/apps/**" run build）：` +
        `${err instanceof Error ? err.message : String(err)}`
    );
  }
  for (const file of files) {
    if (!isServerRuntimeFile(file)) continue;
    await scanFile(path.join(distDir, file), found);
  }
  return found;
}

/**
 * 推导发布用 `dependencies`：扫描结果 ∪ allowlist，且必须能在源清单里找到版本。
 *
 * 返回 `missing`（dist 要但清单没有 → 发布后必炸）与 `dropped`（清单里有但不进
 * 运行期依赖树 → 幽灵，发布时会被剥掉），供 verify-pack 断言与日志展示。
 */
export async function deriveRuntimeDependencies(packageDir) {
  const manifest = JSON.parse(
    await fs.readFile(path.join(packageDir, "package.json"), "utf-8")
  );
  const declared = { ...(manifest.dependencies ?? {}) };
  const devDeclared = { ...(manifest.devDependencies ?? {}) };
  const externals = await collectRuntimeExternals(path.join(packageDir, "dist"));
  const allow = RUNTIME_EXTERNAL_ALLOWLIST[manifest.name] ?? [];

  const wanted = [...new Set([...externals, ...allow])].sort();
  const dependencies = {};
  const missing = [];
  for (const name of wanted) {
    const spec = declared[name] ?? devDeclared[name];
    if (!spec) missing.push(name);
    else dependencies[name] = spec;
  }
  const dropped = Object.keys(declared).filter((name) => !wanted.includes(name));
  return { manifest, dependencies, externals: [...externals].sort(), allow, missing, dropped };
}

/**
 * 内联/外置"双源"检测（W6(a)）。
 *
 * 判据：应用声明了某依赖（`dependencies`）、产物里**没有**它的裸 require（说明被
 * 内联进 dist），而 runtime 平铺根里**有**同一个包 → 运行期同时存在两份（应用内联
 * 的那份 + 宿主/类型解析用的那份）。两份之间不共享模块状态：单例、缓存、注册表都
 * 各一份（zod 就是典型：应用内联 4.6.7，runtime 也有一份给宿主）。
 *
 * 当前只做**告警**（返回清单，由 verify-pack 打印）：W2 Step 2 会把有状态 L2 改为
 * external + runtime 供给，届时这类双源应清零，再升级为硬失败。
 */
/**
 * 只对"**有状态**库"做双源判定。
 *
 * 纯 UI 库（lucide-react / recharts / @openuidev/*）被打进客户端 IIFE 是设计使然
 * （浏览器侧自包含），与 runtime 里的副本互不影响，报出来只会训练人忽略告警。
 * 真正要清零的是运行期共享状态的包：zod（schema 注册/校验行为）、ai（流式与工具
 * 协议）、`@ginkgolab/*`（单例、缓存、注册表）。`diagram` 例外（资产走镜像）。
 */
const DUAL_SOURCE_SENSITIVE = [
  /^zod$/,
  /^ai$/,
  /^@ai-sdk\//,
  // 有状态 L2（与 src/lib/apps/contractAllowlist.ts 的 RUNTIME_SUPPLIED_L2 同一份
  // 名单，经 pluginTree re-export 保持引用面；
  // 纯包 app-sdk/chart-spec/models 虽经镜像供给外部化 L2 的传递需要，但无状态，
  // 应用内联副本与镜像副本并存无害，不报）
  "^@ginkgolab/datasources$",
  "^@ginkgolab/harness-core$",
  "^@ginkgolab/sandbox$",
  "^@ginkgolab/llm$",
];

export async function detectDualSource(packageDir, externals, runtimeNm) {
  const manifest = JSON.parse(
    fssync.readFileSync(path.join(packageDir, "package.json"), "utf-8")
  );
  const declared = Object.keys(manifest.dependencies ?? {});
  const inlined = declared.filter((name) => !externals.includes(name));
  const dual = [];
  const sensitive = DUAL_SOURCE_SENSITIVE.map((entry) =>
    typeof entry === "string" ? new RegExp(entry) : entry
  );
  for (const name of inlined) {
    if (!sensitive.some((re) => re.test(name))) continue;
    if (fssync.existsSync(path.join(runtimeNm, name, "package.json"))) {
      dual.push(name);
    }
  }
  return dual;
}
