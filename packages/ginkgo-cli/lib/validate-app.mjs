import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { loadPlatformInfo, FALLBACK_PLATFORM_VERSION, FALLBACK_CLIENT_ABI } from "./sdk-runtime.mjs";
import { APP_ID_RE, SCOPED_PACKAGE_RE, JS_ENTRY_RE } from "./app-vocab.mjs";

/**
 * ginkgo app validate（应用静态预检）——运行时守卫的前移
 * （docs/cli-create-app-plan.md §4.4）。
 *
 * 不做构建、不执行应用代码：只读 package.json + src/manifestMeta.ts 做静态
 * 体检，每条违规都带 guideRef（接入指南锚点），错误文案可直接跳到规范条目。
 * 与运行时强制链（devAppLoader / 安装预检 / bundledDeps 构建断言）互补：
 * validate 是「事前」，那些是「事中/事后」。
 */

/**
 * @typedef {Object} Violation
 * @property {string} check 检查项 id（对齐 capabilityCatalog 的 kind.id 词形）
 * @property {string} message 人读违规说明（含修复指引）
 * @property {string} guideRef 接入指南锚点
 */

/**
 * @typedef {Object} ParsedManifest
 * @property {string} [id]
 * @property {string} [package]
 * @property {string} [version]
 * @property {string} [clientEntry]
 * @property {string} [enginesPlatform]
 * @property {number} [clientAbi]
 * @property {string[]} [bundledDeps]
 */

/**
 * 从 src/manifestMeta.ts（TS 源）静态提取 manifest 字段。
 * 刻意不 import/不求值（预检发生在构建前，且不信任第三方源码执行）；
 * 正则提取失败的字段按缺失处理，由对应检查项给出可读报错。
 */
export function parseManifestSource(source) {
  const manifest = {};
  const objectMatch =
    /export\s+const\s+\w+[^\s=]*\s*:\s*AppManifest\s*=\s*\{([\s\S]*?)\n\};/.exec(source) ??
    /export\s+const\s+\w+\s*=\s*\{([\s\S]*?)\n\};\s*$/m.exec(source);
  const body = objectMatch?.[1] ?? source;

  const pickString = (field) => {
    const m = new RegExp(`(?:^|\\n)\\s*${field}\\s*:\\s*["']([^"']+)["']`).exec(body);
    return m?.[1];
  };
  manifest.id = pickString("id");
  manifest.package = pickString("package");
  manifest.version = pickString("version");
  manifest.clientEntry = pickString("clientEntry");

  const enginesMatch = /engines\s*:\s*\{\s*platform\s*:\s*["']([^"']+)["']/.exec(body);
  manifest.enginesPlatform = enginesMatch?.[1];

  const abiMatch = /\bclientAbi\s*:\s*(\d+)/.exec(body);
  manifest.clientAbi = abiMatch ? Number(abiMatch[1]) : undefined;

  const bundledMatch = /\bbundledDeps\s*:\s*\[([^\]]*)\]/.exec(body);
  if (bundledMatch) {
    manifest.bundledDeps = [...bundledMatch[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
  }
  return manifest;
}

/**
 * 平台契约读取（sdk-runtime 共享桥；source 供调用方裁决）。
 * 返回 { contract: { platformVersion, clientAbi }, source }——source 为
 * "fallback" 时调用方（app-cmds）**硬失败退出**（O8 / TASK-129：回退值判定
 * 兼容声明会产出不可信结论），本函数不再兜底放行。
 */
export async function loadPlatformContractForValidate(cliPkgRoot) {
  const info = await loadPlatformInfo(cliPkgRoot);
  return {
    contract: { platformVersion: info.platformVersion, clientAbi: info.clientAbi },
    source: info.source,
  };
}

/**
 * 最小 semver range 判定（与 app-sdk compatibility.ts 同语义子集：
 * x.y.z / ^x.y.z / >=a.b.c / <a.b.c 与空格组合）。纯函数可测。
 */
export function rangeSatisfies(version, range) {
  const parse = (v) => v.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [vmaj = 0, vmin = 0, vpat = 0] = parse(version);
  return range
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => {
      const spec = part.replace(/^=+/, "");
      if (spec === "*" || spec === "x") return true;
      const [rmaj = 0, rmin = 0, rpat = 0] = parse(spec.replace(/^[><=^]+/, ""));
      const compare = () =>
        vmaj !== rmaj ? vmaj - rmaj : vmin !== rmin ? vmin - rmin : vpat - rpat;
      if (spec.startsWith(">=")) return compare() >= 0;
      if (spec.startsWith(">")) return compare() > 0;
      if (spec.startsWith("<=")) return compare() <= 0;
      if (spec.startsWith("<")) return compare() < 0;
      if (spec.startsWith("^")) {
        if (rmaj > 0) return vmaj === rmaj && compare() >= 0;
        if (rmin > 0) return vmaj === 0 && vmin === rmin && compare() >= 0;
        return vmaj === 0 && vmin === 0 && vpat === rpat;
      }
      return compare() === 0;
    });
}

/**
 * 静态预检主体：返回违规清单（空数组 = 通过）。
 * @param {string} appRoot 应用目录（须含 package.json 与 src/manifestMeta.ts）
 * @param {{ platformVersion?: string, clientAbi?: number }} [contract] 平台契约（缺省回退静态值）
 */
export async function validateApp(appRoot, contract) {
  const violations = [];
  const add = (check, message, guideRef) => violations.push({ check, message, guideRef });

  const pkgPath = path.join(appRoot, "package.json");
  let pkgJson;
  try {
    pkgJson = JSON.parse(await fs.readFile(pkgPath, "utf-8"));
  } catch (err) {
    add(
      "pkg.read",
      `无法读取 package.json：${err instanceof Error ? err.message : String(err)}`,
      "指南 §2"
    );
    return violations;
  }

  // 1. 包名与出口形态（§4.10/§4.11 出口约定）
  if (typeof pkgJson.name !== "string" || !pkgJson.name.trim()) {
    add("pkg.name", "package.json 缺少 name", "指南 §2");
  } else if (!SCOPED_PACKAGE_RE.test(pkgJson.name)) {
    add(
      "pkg.name",
      `包名 "${pkgJson.name}" 不是 @scope/name 形态——发布安装要求 scoped 包名`,
      "指南 §4.11"
    );
  }
  const publishExports = pkgJson.publishConfig?.exports;
  const rootExport =
    publishExports?.["."]?.import ?? publishExports?.["."]?.default ?? (typeof publishExports?.["."] === "string" ? publishExports["."] : undefined);
  if (!rootExport) {
    add(
      "pkg.exports",
      '缺少 publishConfig.exports["."]（安装根出口）——宿主安装/装载经它解析',
      "指南 §4.11"
    );
  } else if (!JS_ENTRY_RE.test(rootExport)) {
    add(
      "pkg.exports",
      `publishConfig.exports["."] 必须指向构建后的 JS 产物（当前 ${rootExport}；开发态 TS 源不可作为安装出口）`,
      "指南 §4.11"
    );
  }

  // 2. manifest 源读取
  const manifestPath = path.join(appRoot, "src", "manifestMeta.ts");
  let manifest = {};
  try {
    manifest = parseManifestSource(await fs.readFile(manifestPath, "utf-8"));
  } catch {
    add(
      "manifest.read",
      "无法读取 src/manifestMeta.ts——静态预检以它为 manifest 事实来源",
      "指南 §2"
    );
    return violations;
  }

  // 3. id 词汇（§2；宿主 devAppLoader/安装器同正则）
  if (!manifest.id) {
    add("manifest.id", "manifest 缺少 id", "指南 §2");
  } else if (!APP_ID_RE.test(manifest.id)) {
    add(
      "manifest.id",
      `manifest.id "${manifest.id}" 非法（要求 /^[a-z0-9][a-z0-9_-]{0,63}$/）`,
      "指南 §2"
    );
  }

  // 4. package 与包名交叉一致（防冒名）
  if (!manifest.package) {
    add("manifest.package", "manifest 缺少 package 声明", "指南 §3.1");
  } else if (
    typeof pkgJson.name === "string" &&
    manifest.package !== pkgJson.name
  ) {
    add(
      "manifest.package",
      `manifest.package (${manifest.package}) 与 package.json name (${pkgJson.name}) 不一致——安装器交叉校验将拒绝`,
      "指南 §3.1"
    );
  }

  // 5. version 一致性（npm 包版本是唯一事实来源：应用中心展示、client-entry
  //    缓存键、更新检测都认它；manifestMeta 的 version 是构建期字面量，
  //    与 package.json 漂移会让安装后列表显示错误版本——安装/更新握手同样拒绝）
  if (!manifest.version) {
    add("manifest.version", "manifest 缺少 version 声明", "指南 §3.1");
  } else if (
    typeof pkgJson.version === "string" &&
    manifest.version !== pkgJson.version
  ) {
    add(
      "manifest.version",
      `manifest.version (${manifest.version}) 与 package.json version (${pkgJson.version}) 不一致——安装/更新握手将拒绝，请同步后重新构建`,
      "指南 §3.1"
    );
  }

  // 6. 兼容声明（0.4 起强制：未声明拒绝装载）
  const host = {
    platformVersion: contract?.platformVersion ?? FALLBACK_PLATFORM_VERSION,
    clientAbi: contract?.clientAbi ?? FALLBACK_CLIENT_ABI,
  };
  if (!manifest.enginesPlatform) {
    add(
      "manifest.engines",
      "manifest 未声明 engines.platform（0.4 起拒绝装载）",
      "指南 §3.1"
    );
  } else if (!rangeSatisfies(host.platformVersion, manifest.enginesPlatform)) {
    add(
      "manifest.engines",
      `engines.platform "${manifest.enginesPlatform}" 不含当前平台 ${host.platformVersion}——装载将被拒绝`,
      "指南 §3.1"
    );
  }
  if (manifest.clientAbi === undefined) {
    add(
      "manifest.clientAbi",
      "manifest 未声明 clientAbi（0.4 起拒绝装载）",
      "指南 §3.1"
    );
  } else if (manifest.clientAbi > host.clientAbi) {
    add(
      "manifest.clientAbi",
      `clientAbi ${manifest.clientAbi} 高于当前宿主 ${host.clientAbi}——应用比宿主新，装载将被拒绝`,
      "指南 §3.1"
    );
  }

  // 7. clientEntry 产物存在性（声明了就必须有构建产物；
  //    整个 dist 缺失 = 项目尚未构建 → 跳过，让 create → validate 首跑即绿）
  if (manifest.clientEntry) {
    if (!JS_ENTRY_RE.test(manifest.clientEntry)) {
      add(
        "manifest.clientEntry",
        `clientEntry 不是 JS 产物路径（当前 ${manifest.clientEntry}）`,
        "指南 §3.0"
      );
    } else {
      const clientFile = path.join(appRoot, manifest.clientEntry.replace(/^\.\//, ""));
      const distBuilt = fssync.existsSync(path.join(appRoot, "dist"));
      if (distBuilt && !fssync.existsSync(clientFile)) {
        add(
          "manifest.clientEntry",
          `clientEntry 文件不存在：${manifest.clientEntry}——构建产物缺失或陈旧，请重新构建（pnpm build）`,
          "指南 §3.0"
        );
      }
    }
  }

  // 8. bundledDeps 声明（构建期断言的消费面；缺失会让安装器走旧供给路径）
  if (!Array.isArray(manifest.bundledDeps)) {
    add(
      "manifest.bundledDeps",
      "manifest 未声明 bundledDeps（0.4 形态必声明；构建期断言会锁死它与产物内联面一致）",
      "指南 §4.10"
    );
  }

  return violations;
}

/** 人读输出（bin 消费） */
export function formatViolations(violations, appRoot) {
  if (violations.length === 0) {
    return `✓ ${appRoot} 预检通过`;
  }
  const lines = [`✗ ${appRoot} 预检发现 ${violations.length} 个问题：`];
  for (const v of violations) {
    lines.push(`  - [${v.check}] ${v.message}`);
    lines.push(`    规范：${v.guideRef}（docs/app-integration-guide.md）`);
  }
  return lines.join("\n");
}
