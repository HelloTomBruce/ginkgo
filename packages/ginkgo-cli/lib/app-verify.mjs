import fssync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { APP_ID_RE, SCOPED_PACKAGE_RE, JS_ENTRY_RE } from "./app-vocab.mjs";
import { parseManifestSource, rangeSatisfies } from "./validate-app.mjs";

/**
 * ginkgo app verify —— 应用双形态 conformance 校验（O8 / TASK-130 / plan §5）。
 *
 * 与 `ginkgo app validate`（事前单文件静态预检）互补，verify 是**全链路 conformance**：
 *
 *   模式一 source   静态源码契约校验：manifest 纯数据（permissions 词表）、
 *                   ExecutionPolicy 六字段词汇（actionPolicies/httpHandlers policy）、
 *                   toolPermissions 映射与 manifest.permissions 成对、依赖单向
 *                   （无宿主 @/ import、tsconfig 无 @/* 穿透）、warn code 词表
 *                   （DEC-1798186520574③ 推广期：未知 code 只告警不失败）。
 *                   对 manifest.package 做**跨文件联合解析**（manifestMeta.ts 缺
 *                   package 时从 install.ts 等声明面补齐——官方应用 install 形态
 *                   运行时展开补 package 的声明方式合法）。
 *
 *   模式二 build    构建应用（或 --skip-build 对已有 dist）→ **jsdom+vm 真实求值**
 *                   clientEntry IIFE → 断言 `__GINKGO_PLUGIN__` 导出形状（顶层平铺
 *                   插槽键、非双层嵌套）+ Node 全局泄漏拦截（process/require）。
 *                   求值环境注入 `__GINKGO_RUNTIME__` 桩（真实 react + 探测式能力桩）
 *                   ——验证「模块初始化可执行 + 导出形状」，组件渲染期行为不在范围。
 *
 *   模式三 tarball  npm pack 真实 tarball → 解包进**隔离 GINKGO_HOME 的安装布局**
 *                   （plugins/apps/<enc>/node_modules/<pkg>，与宿主 pluginTree
 *                   appPackageDir 同构）→ 依赖闭包 symlink 供给（宿主 runtime
 *                   hoisted 供给的开发态等价物）→ Node realm 真实装载 dist/install.js
 *                   → 装配断言：manifest 交叉一致 / actionPolicies+httpHandlers
 *                   policy 词汇 / 工具面 getTools 与 toolPermissions 成对 /
 *                   read-only 动作端到端调用冒烟。
 *                   深度分级：布局就位 + 真实装载成功 = 「启动注册」可用性证明
 *                   （registry.register 的输入齐备）；不写 apps-state（verify 只读，
 *                   真实安装流回归由 fourChannelAbi 矩阵测试覆盖）。
 *
 * 产出统一 issue 流：{ severity: "error"|"warn", mode, check, message }。
 * error > 0 → 退出码 1；仅 warn → 0（推广期口径：warn 不阻塞）。
 */

// ===== 词汇表（与 app-sdk 契约对齐；alignment.test 守卫漂移） =====

/** AppPermission 七值词表（app-sdk contracts/manifest.ts 逐字冻结） */
export const APP_PERMISSION_VOCAB = Object.freeze([
  "datasources.read",
  "workspace.read",
  "workspace.write",
  "shell.execute",
  "network.outbound",
  "mcp.access",
  "mcp.tools",
  "app.storage",
]);

/** ExecutionPolicy 六字段完整词汇（F6.6：新增字段须改 RFC-2） */
export const EXECUTION_POLICY_FIELDS = Object.freeze([
  "policyVersion",
  "requiredPermissions",
  "modeScopes",
  "sideEffect",
  "approvalRuleId",
  "resources",
]);

/** sideEffect 三值（F6.5 语义） */
export const SIDE_EFFECT_VOCAB = Object.freeze(["read-only", "mutating", "external"]);
/** modeScopes 二值（= TurnMode 词汇） */
export const MODE_SCOPE_VOCAB = Object.freeze(["plan", "build"]);
/** resources 约束键（形状骨架冻结，RFC-2 Q6.2） */
export const RESOURCE_CONSTRAINT_FIELDS = Object.freeze([
  "timeoutMs",
  "maxResultBytes",
  "maxCallsPerTurn",
]);

/** 当前执行策略声明代际（app-sdk EXECUTION_POLICY_VERSION；测试守卫对齐） */
export const CURRENT_EXECUTION_POLICY_VERSION = 1;

/** 客户端 IIFE 运行时插槽键（AppClientRuntime 全键；宿主 useAppClientEntry 平铺读取面） */
export const CLIENT_RUNTIME_SLOT_KEYS = Object.freeze([
  "WorkspaceComponent",
  "InputAccessoryComponent",
  "sidebarTabs",
  "sidebarQuickActions",
  "settingsSections",
  "uiSpecLibrary",
  "toolRenderers",
  "approvalRules",
  "resolvePresetQueries",
  "MessageBlockExtension",
]);

/**
 * 平台遥测 warn 保留 code 词表（llm 平面 emit 的 type:"warn" code 全集；
 * DEC-1798186520574③：应用调用点命中保留命名空间 → 告警级提示不失败）。
 */
export const PLATFORM_WARN_CODE_VOCAB = Object.freeze([
  "SUMMARY_FAILED",
  "CRED_GUARD_REJECTED",
  "NO_API_KEY",
  "QUOTA_EXCEEDED",
  "CONCURRENCY_REJECTED",
  "AUTH_REJECTED",
  "MCP_SERVER_LOAD_FAILED",
  "MCP_CONFIG_LOAD_FAILED",
  "APP_TOOLS_LOAD_FAILED",
  "TOOL_APPROVAL_SUSPENDED",
  "TOOL_APPROVAL_EVAL_FAILED",
  "TOOL_APPROVAL_PENDING_OVERWRITTEN",
  "TOOL_APPROVAL_SUSPEND_HOOK_FAILED",
  "TOOL_APPROVAL_DECISION_STALE",
  "TOOL_APPROVAL_DISABLED",
]);

// ===== issue 帮助 =====

/**
 * @typedef {Object} VerifyIssue
 * @property {"error"|"warn"} severity
 * @property {"source"|"build"|"tarball"} mode
 * @property {string} check 检查项 id
 * @property {string} message 人读说明（含定位与修复指引）
 */

function makeCollector(mode) {
  /** @type {VerifyIssue[]} */
  const issues = [];
  return {
    issues,
    error: (check, message) => issues.push({ severity: "error", mode, check, message }),
    warn: (check, message) => issues.push({ severity: "warn", mode, check, message }),
  };
}

// ===== 通用工具 =====

/** 从 `{` 起做平衡大括号提取（感知字符串/转义/注释——TS 对象字面量安全切片） */
export function sliceBalancedBraces(source, startIdx) {
  let depth = 0;
  let inStr = null;
  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inStr = ch;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return { body: source.slice(startIdx + 1, i), end: i };
    }
  }
  return null;
}

/**
 * 在源码中按 header 正则定位锚点，提取每个锚点后第一个 `{...}` 平衡块。
 * 返回 [{ header: 完整命中文本, body: 花括号内文本, index }]。
 */
export function extractBraceBlocks(source, headerRe) {
  const out = [];
  const re = new RegExp(headerRe.source, headerRe.flags.includes("g") ? headerRe.flags : headerRe.flags + "g");
  let m;
  while ((m = re.exec(source)) !== null) {
    const braceStart = source.indexOf("{", m.index + m[0].length - 1);
    if (braceStart === -1) continue;
    const sliced = sliceBalancedBraces(source, braceStart);
    if (!sliced) continue;
    out.push({ header: m[0], body: sliced.body, index: m.index });
    re.lastIndex = sliced.end + 1;
  }
  return out;
}

/** 解析对象体文本的顶层键值条目（depth-0 的 `key:` 切片；valueText 保留原文） */
export function parseTopLevelEntries(body) {
  const entries = [];
  let depth = 0;
  let inStr = null;
  let entryStart = -1;
  let key = null;
  const isKeyChar = (c) => /[A-Za-z0-9_$]/.test(c);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inStr = ch;
      continue;
    }
    if (ch === "/" && body[i + 1] === "/") {
      while (i < body.length && body[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && body[i + 1] === "*") {
      i += 2;
      while (i < body.length && !(body[i] === "*" && body[i + 1] === "/")) i++;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      continue;
    }
    if (depth === 0) {
      if (ch === "," ) {
        if (key !== null && entryStart >= 0) {
          entries.push({ key, text: body.slice(entryStart, i).trim() });
        }
        key = null;
        entryStart = -1;
        continue;
      }
      if (ch === ":" && key === null) {
        // 回溯取 key（标识符或字符串）
        let j = i - 1;
        while (j >= 0 && /\s/.test(body[j])) j--;
        if (j >= 0 && body[j] === '"' || body[j] === "'" || body[j] === "`") {
          const q = body[j];
          let k = j - 1;
          while (k >= 0 && body[k] !== q) k--;
          key = body.slice(k + 1, j);
        } else {
          let k = j;
          while (k >= 0 && isKeyChar(body[k])) k--;
          key = body.slice(k + 1, j + 1);
        }
        entryStart = i + 1;
        continue;
      }
    }
  }
  if (key !== null && entryStart >= 0) {
    entries.push({ key, text: body.slice(entryStart).trim() });
  }
  return entries;
}

/** 从数组字面量文本提取字符串元素（["a","b"] → ["a","b"]） */
function stringsFromArrayText(text) {
  if (!text) return undefined;
  const inner = /\[([\s\S]*)\]/.exec(text)?.[1];
  if (inner === undefined) return undefined;
  return [...inner.matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
}

/** 递归收集目录下 .ts/.tsx 源文件（跳过 node_modules/dist） */
export async function collectSourceFiles(appRoot) {
  const out = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) out.push(full);
    }
  };
  await walk(path.join(appRoot, "src"));
  return out.sort();
}

/** 沿候选根向上找 node_modules/<name>，返回真实目录（供 require/symlink 供给） */
export function resolveDependencyDir(name, rootCandidates) {
  for (const root of rootCandidates) {
    if (!root) continue;
    let dir = path.resolve(root);
    for (let up = 0; up < 8 && dir !== path.dirname(dir); up++) {
      const candidate = path.join(dir, "node_modules", name);
      if (fssync.existsSync(candidate)) return candidate;
      dir = path.dirname(dir);
    }
  }
  return null;
}

/** 构造从候选根解析依赖的 require 函数（供给源解析；支持 react/jsx-runtime 等子路径） */
export function makeRequireFrom(rootCandidates) {
  return (name) => {
    const pkgName = name.startsWith("@")
      ? name.split("/").slice(0, 2).join("/")
      : name.split("/")[0];
    const dir = resolveDependencyDir(pkgName, rootCandidates);
    if (!dir) throw new Error(`无法解析依赖 "${name}"（供给根：${rootCandidates.filter(Boolean).join(", ") || "无"}）`);
    return createRequire(pathToFileURL(path.join(dir, "package.json")))(name);
  };
}

/** 子进程执行（收集输出；超时强杀；可注入 env 覆盖） */
export function runCmd(cmd, args, cwd, timeoutMs = 180000, envOverride) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...envOverride } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\n${String(err)}` });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function tail(text, lines = 8) {
  const arr = String(text).trim().split("\n").filter(Boolean);
  return arr.slice(-lines).join("\n");
}

// ===== 共享检查：ExecutionPolicy（静态文本面 / 运行时对象面） =====

/**
 * 校验静态提取的 policy 字段条目（source 模式；TS 文本切片）。
 * @param {{key:string,text:string}[]} entries
 * @param {{ where:string, declaredPerms:Set<string> }} ctx
 */
export function evalPolicyFieldsStatic(entries, ctx) {
  /** @type {VerifyIssue[]} */
  const issues = [];
  const err = (check, message) => issues.push({ severity: "error", mode: "source", check, message });
  const warn = (check, message) => issues.push({ severity: "warn", mode: "source", check, message });
  const { where, declaredPerms } = ctx;
  const known = new Set(EXECUTION_POLICY_FIELDS);
  for (const e of entries) {
    if (!known.has(e.key)) {
      err(
        "policy.field",
        `${where}：未知 policy 字段 "${e.key}"（词汇 = ${EXECUTION_POLICY_FIELDS.join("/")}）——声明未过校验安装期即拒（F4.3 policy-invalid）`
      );
    }
  }
  const get = (k) => entries.find((e) => e.key === k);

  // policyVersion：引用平台常量 / 等于当前代际的字面量 / 缺失
  const pv = get("policyVersion");
  if (!pv) {
    err("policy.version", `${where}：policy 缺少 policyVersion（宿主只接受当前代际 ${CURRENT_EXECUTION_POLICY_VERSION}）`);
  } else {
    const t = pv.text.replace(/["']/g, "").trim();
    if (t.includes("EXECUTION_POLICY_VERSION")) {
      // 引用平台常量：推荐形态
    } else if (/^\d+$/.test(t)) {
      if (Number(t) === CURRENT_EXECUTION_POLICY_VERSION) {
        warn("policy.version", `${where}：policyVersion 硬编码 ${t}（当前代际碰巧一致）——建议引用平台常量 EXECUTION_POLICY_VERSION，代际演进时硬编码会静默失配为 policy-invalid`);
      } else {
        err("policy.version", `${where}：policyVersion ${t} ≠ 当前代际 ${CURRENT_EXECUTION_POLICY_VERSION}——装载即 policy-invalid`);
      }
    } else {
      warn("policy.version", `${where}：policyVersion 引用变量 "${pv.text}"，静态无法判定代际——请确认其值为平台常量 EXECUTION_POLICY_VERSION`);
    }
  }

  // sideEffect：必填三值
  const se = get("sideEffect");
  if (!se) {
    err("policy.sideEffect", `${where}：policy 缺少 sideEffect（必填；plan-safe 资格判定的必要条件，F6.4）`);
  } else {
    const v = se.text.replace(/["']/g, "").trim();
    if (!SIDE_EFFECT_VOCAB.includes(v)) {
      err("policy.sideEffect", `${where}：sideEffect "${v}" 非法（词汇 = ${SIDE_EFFECT_VOCAB.join("/")}）`);
    }
  }

  // modeScopes：可省（省略 = 档位门全拒 fail-closed）但值必须合法且非空
  const ms = get("modeScopes");
  if (!ms) {
    warn("policy.modeScopes", `${where}：policy 未声明 modeScopes——fail-closed 语义下 plan/build 档全部拒绝（条目不可达），若属有意请忽略`);
  } else {
    const scopes = stringsFromArrayText(ms.text) ?? [];
    if (scopes.length === 0) {
      err("policy.modeScopes", `${where}：modeScopes 为空数组——条目在所有档位被拒`);
    }
    for (const s of scopes) {
      if (!MODE_SCOPE_VOCAB.includes(s)) {
        err("policy.modeScopes", `${where}：modeScopes 含非法值 "${s}"（词汇 = ${MODE_SCOPE_VOCAB.join("/")}）`);
      }
    }
  }

  // requiredPermissions：可选；值必须 ∈ 权限词表 且 ⊆ manifest.permissions
  const rp = get("requiredPermissions");
  if (rp) {
    const perms = stringsFromArrayText(rp.text) ?? [];
    for (const p of perms) {
      if (!APP_PERMISSION_VOCAB.includes(p)) {
        err("policy.permissions", `${where}：requiredPermissions 含未知权限 "${p}"（词表 = ${APP_PERMISSION_VOCAB.join("/")}）`);
      } else if (!declaredPerms.has(p)) {
        err(
          "policy.permissions",
          `${where}：requiredPermissions "${p}" 未在 manifest.permissions 申请——default deny 下注入通道缺席，运行期 permission-not-granted`
        );
      }
    }
  }

  // resources：可选；键与值类型约束
  const rs = get("resources");
  if (rs) {
    const rEntries = parseTopLevelEntries(rs.text.replace(/^\{/, "").replace(/\}$/, ""));
    for (const r of rEntries) {
      if (!RESOURCE_CONSTRAINT_FIELDS.includes(r.key)) {
        err("policy.resources", `${where}：resources 含未知约束 "${r.key}"（词汇 = ${RESOURCE_CONSTRAINT_FIELDS.join("/")}）`);
      } else if (!/^-?\d+(\.\d+)?$/.test(r.text.trim())) {
        warn("policy.resources", `${where}：resources.${r.key} 非数字字面量（"${r.text}"）——静态无法判定类型`);
      }
    }
  }
  return issues;
}

/**
 * 校验运行时 policy 对象（tarball 模式；真实装载后的值）。
 * 与静态版同词表；动态值（常量引用已在装载期求值）直接判定。
 */
export function evalPolicyObjectRuntime(policy, ctx) {
  /** @type {VerifyIssue[]} */
  const issues = [];
  const err = (check, message) => issues.push({ severity: "error", mode: "tarball", check, message });
  const warn = (check, message) => issues.push({ severity: "warn", mode: "tarball", check, message });
  const { where, declaredPerms } = ctx;
  if (!policy || typeof policy !== "object") {
    err("policy.shape", `${where}：policy 缺失或非对象`);
    return issues;
  }
  const known = new Set(EXECUTION_POLICY_FIELDS);
  for (const key of Object.keys(policy)) {
    if (!known.has(key)) {
      err("policy.field", `${where}：未知 policy 字段 "${key}"（词汇 = ${EXECUTION_POLICY_FIELDS.join("/")}）——policy-invalid（F4.3）`);
    }
  }
  const pv = policy.policyVersion;
  if (pv === undefined) {
    err("policy.version", `${where}：policy 缺少 policyVersion`);
  } else if (pv !== CURRENT_EXECUTION_POLICY_VERSION) {
    err("policy.version", `${where}：policyVersion ${pv} ≠ 当前代际 ${CURRENT_EXECUTION_POLICY_VERSION}——装载即 policy-invalid（宿主只接受 EXECUTION_POLICY_VERSION）`);
  }
  if (policy.sideEffect === undefined) {
    err("policy.sideEffect", `${where}：policy 缺少 sideEffect（必填，F6.4）`);
  } else if (!SIDE_EFFECT_VOCAB.includes(policy.sideEffect)) {
    err("policy.sideEffect", `${where}：sideEffect "${policy.sideEffect}" 非法（词汇 = ${SIDE_EFFECT_VOCAB.join("/")}）`);
  }
  const scopes = policy.modeScopes;
  if (scopes === undefined) {
    warn("policy.modeScopes", `${where}：未声明 modeScopes——fail-closed 下条目在所有档位被拒（不可达）`);
  } else {
    if (!Array.isArray(scopes) || scopes.length === 0) {
      err("policy.modeScopes", `${where}：modeScopes 必须是非空数组`);
    } else {
      for (const s of scopes) {
        if (!MODE_SCOPE_VOCAB.includes(s)) {
          err("policy.modeScopes", `${where}：modeScopes 含非法值 "${s}"`);
        }
      }
    }
  }
  const perms = policy.requiredPermissions;
  if (perms !== undefined) {
    if (!Array.isArray(perms)) {
      err("policy.permissions", `${where}：requiredPermissions 必须是数组`);
    } else {
      for (const p of perms) {
        if (!APP_PERMISSION_VOCAB.includes(p)) {
          err("policy.permissions", `${where}：requiredPermissions 含未知权限 "${p}"`);
        } else if (!declaredPerms.has(p)) {
          err("policy.permissions", `${where}：requiredPermissions "${p}" 未在 manifest.permissions 申请——运行期 permission-not-granted`);
        }
      }
    }
  }
  if (policy.resources !== undefined) {
    if (typeof policy.resources !== "object" || policy.resources === null) {
      err("policy.resources", `${where}：resources 必须是对象`);
    } else {
      for (const key of Object.keys(policy.resources)) {
        if (!RESOURCE_CONSTRAINT_FIELDS.includes(key)) {
          err("policy.resources", `${where}：resources 含未知约束 "${key}"`);
        }
      }
    }
  }
  return issues;
}

// ===== 模式一：source（静态源码契约校验） =====

/**
 * @param {string} appRoot
 * @param {{ platformVersion?: string, clientAbi?: number }} [contract] 平台契约（source=fallback 时由调用方注入 undefined 触发降级）
 * @returns {Promise<VerifyIssue[]>}
 */
export async function verifySource(appRoot, contract) {
  const { issues, error, warn } = makeCollector("source");

  // ---- package.json 基础面 ----
  let pkgJson;
  try {
    pkgJson = JSON.parse(await fs.readFile(path.join(appRoot, "package.json"), "utf-8"));
  } catch (err2) {
    error("pkg.read", `无法读取 package.json：${err2 instanceof Error ? err2.message : String(err2)}`);
    return issues;
  }
  if (typeof pkgJson.name !== "string" || !SCOPED_PACKAGE_RE.test(pkgJson.name)) {
    error("pkg.name", `包名 "${pkgJson.name}" 不是 @scope/name 形态——发布安装要求 scoped 包名`);
  }

  // ---- manifest 跨文件联合解析 ----
  // manifestMeta.ts 是 manifest 事实来源；package 等字段允许在 install.ts 的
  // 展开声明面补齐（官方应用 install 形态 { ...manifest, package: "..." } 合法）。
  const manifestPath = path.join(appRoot, "src", "manifestMeta.ts");
  let manifest;
  try {
    manifest = parseManifestSource(await fs.readFile(manifestPath, "utf-8"));
  } catch {
    error("manifest.read", "无法读取 src/manifestMeta.ts——verify 以它为 manifest 事实来源");
    return issues;
  }
  const srcFiles = await collectSourceFiles(appRoot);
  const srcTexts = new Map();
  for (const file of srcFiles) {
    srcTexts.set(file, await fs.readFile(file, "utf-8"));
  }
  // 联合解析 package：manifestMeta 缺失时从 src 声明面（package: "@scope/x" 字面量）补齐
  let manifestPackage = manifest.package;
  if (!manifestPackage) {
    const found = new Set();
    for (const text of srcTexts.values()) {
      for (const m of text.matchAll(/(^|\n)\s*package\s*:\s*["'](@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*)["']/g)) {
        found.add(m[2]);
      }
    }
    if (found.size === 1) manifestPackage = [...found][0];
    else if (found.size > 1) {
      warn("manifest.package", `src 多处出现不同 package 声明（${[...found].join(", ")}）——无法唯一解析，请收敛到单一声明面`);
    }
  }
  if (!manifestPackage) {
    error("manifest.package", "manifest 缺少 package 声明（manifestMeta.ts 与 install.ts 等声明面均未找到）——安装器交叉校验将拒绝");
  } else if (typeof pkgJson.name === "string" && manifestPackage !== pkgJson.name) {
    error("manifest.package", `manifest.package (${manifestPackage}) 与 package.json name (${pkgJson.name}) 不一致——安装器交叉校验将拒绝`);
  }

  // version 一致性（npm 包版本是唯一事实来源；构建期字面量漂移 = 握手拒绝）
  if (!manifest.version) {
    warn("manifest.version", "manifest 缺少 version 声明");
  } else if (typeof pkgJson.version === "string" && manifest.version !== pkgJson.version) {
    error(
      "manifest.version",
      `manifest.version (${manifest.version}) 与 package.json version (${pkgJson.version}) 不一致——安装/更新握手将拒绝；请同步后重新构建（可挂 @ginkgolab/app-build 的 assertManifestVersionConsistency 构建期断言防复发）`
    );
  }

  // ---- V1 permissions 纯数据 ----
  const manifestSrc = srcTexts.get(manifestPath) ?? "";
  const permsRaw = /permissions\s*:\s*\[([^\]]*)\]/.exec(manifestSrc)?.[1];
  const declaredPerms = new Set(stringsFromArrayText(permsRaw ? `[${permsRaw}]` : undefined) ?? []);
  if (!permsRaw || declaredPerms.size === 0) {
    warn(
      "manifest.permissions",
      "manifest 未声明 permissions（未声明 = 请求本机完整访问权的全权握手；最小化申请是第三方应用纪律——strict default-deny 下 third-party 通道按 grants 判定）"
    );
  } else {
    const rawItems = [...permsRaw.matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
    for (const p of rawItems) {
      if (!APP_PERMISSION_VOCAB.includes(p)) {
        error(
          "manifest.permissions",
          `permissions 含未知权限 "${p}"（词表 = ${APP_PERMISSION_VOCAB.join("/")}）——平台未登记的权限词汇即 policy-invalid 面`
        );
      }
    }
  }

  // ---- V3 policy 纯数据（ExecutionPolicy 六字段） ----
  // 覆盖两种声明形态：命名常量（const PLAN_SAFE: ExecutionPolicy = {...}）与内联
  // 对象（actionPolicies: { ping: {...} } / httpHandlers[].policy: {...}）。
  const policyConstantBodies = [];
  for (const [file, text] of srcTexts) {
    const rel = path.relative(appRoot, file);
    // 命名常量形态
    for (const block of extractBraceBlocks(text, /const\s+\w+[^=\n]*=\s*(?=\{)/)) {
      const body = block.body;
      if (/policyVersion|sideEffect|modeScopes/.test(body)) {
        policyConstantBodies.push({ where: rel, body });
      }
    }
  }
  const policySeen = new Set();
  for (const { where, body } of policyConstantBodies) {
    const sig = `${where}::${body.slice(0, 64)}`;
    if (policySeen.has(sig)) continue;
    policySeen.add(sig);
    issues.push(
      ...evalPolicyFieldsStatic(parseTopLevelEntries(body), { where: `${where}（policy 常量）`, declaredPerms })
    );
  }
  // 内联形态：actionPolicies 值 / httpHandlers policy 值。
  // spread 组合形态（{ ...PLAN_SAFE, requiredPermissions: [...] }）静态只判覆盖
  // 字段——被展开常量已在其定义面校验；全量词汇由 tarball 模式装载后复核。
  for (const [file, text] of srcTexts) {
    const rel = path.relative(appRoot, file);
    const inlinePolicyCheck = (body, where, spreadOf) => {
      if (body.trim().startsWith("...")) {
        warn(
          "policy.spread",
          `${where}：policy 为 spread 组合形态（${spreadOf} + 字段覆盖）——被展开常量已在其定义面校验，完整词汇由 tarball 模式装载后复核`
        );
        return;
      }
      issues.push(
        ...evalPolicyFieldsStatic(parseTopLevelEntries(body), { where, declaredPerms })
      );
    };
    for (const block of extractBraceBlocks(text, /actionPolicies\s*:\s*(?=\{)/)) {
      for (const entry of parseTopLevelEntries(block.body)) {
        if (entry.text.startsWith("{")) {
          inlinePolicyCheck(
            entry.text.replace(/^\{/, "").replace(/\}$/, ""),
            `${rel}（actionPolicies.${entry.key}）`,
            entry.text.match(/\.\.\.(\w+)/)?.[1] ?? "常量"
          );
        }
        // 标识符引用（命名常量）：常量定义面已校验，跳过
      }
    }
    for (const block of extractBraceBlocks(text, /policy\s*:\s*(?=\{)/)) {
      // httpHandlers[].policy 内联对象
      const sig = `${rel}::${block.index}`;
      if (policySeen.has(sig)) continue;
      policySeen.add(sig);
      inlinePolicyCheck(
        block.body,
        `${rel}（httpHandlers policy）`,
        block.body.match(/\.\.\.(\w+)/)?.[1] ?? "内联字面量"
      );
    }
  }
  // actionPolicies/httpHandlers 声明面存在性（推广期 warn：完全缺省 = plan 档全拒）
  const hasActionPolicies = [...srcTexts.values()].some((t) => /actionPolicies\s*:/.test(t));
  const hasHttpPolicy = [...srcTexts.values()].some((t) => /httpHandlers\s*:/.test(t) || /policy\s*:\s*\{/.test(t));
  if (!hasActionPolicies) {
    warn(
      "policy.actionPolicies",
      "未声明 actionPolicies——Plan 档对全部动作按 policy-missing 拒（fail-closed）；若应用无动作可忽略"
    );
  }
  if (!hasHttpPolicy) {
    warn(
      "policy.httpHandlers",
      "未声明 httpHandlers（或路由 policy）——应用无自有 HTTP 路由面可忽略"
    );
  }

  // ---- V4 toolPermissions 映射 + getTools 成对 ----
  const toolPermBlocks = [];
  for (const [file, text] of srcTexts) {
    const rel = path.relative(appRoot, file);
    for (const block of extractBraceBlocks(text, /toolPermissions\s*:\s*(?=\{)/)) {
      toolPermBlocks.push({ file, where: rel, body: block.body });
    }
  }
  const hasGetTools = [...srcTexts.values()].some((t) => /getTools\s*:/.test(t));
  if (toolPermBlocks.length === 0 && hasGetTools) {
    warn(
      "permissions.toolPermissions",
      "声明了 getTools 但未声明 toolPermissions——安装形态（third-party 通道）下全部工具按 policy-missing 剥离（default deny），模型侧工具面为空；种子豁免通道不受影响。建议补齐「工具 → 权限」显式映射（指南 §4.9）"
    );
  }
  for (const { file, where, body } of toolPermBlocks) {
    const entries = parseTopLevelEntries(body);
    if (entries.length === 0) {
      warn("permissions.toolPermissions", `${where}：toolPermissions 映射为空`);
    }
    for (const entry of entries) {
      const t = entry.text.replace(/["']/g, "").trim();
      if (!APP_PERMISSION_VOCAB.includes(t)) {
        if (/^[A-Za-z_$][\w$]*$/.test(t)) {
          warn(`permissions.toolPermissions`, `${where}：toolPermissions.${entry.key} 引用变量 "${t}"，静态无法判定词汇——tarball 模式装载后复核`);
        } else {
          error(
            "permissions.toolPermissions",
            `${where}：toolPermissions.${entry.key} = "${entry.text}" 非合法权限词汇（词表 = ${APP_PERMISSION_VOCAB.join("/")}）`
          );
        }
      } else if (!declaredPerms.has(t)) {
        error(
          "permissions.toolPermissions",
          `${where}：toolPermissions.${entry.key} 所需权限 "${t}" 未在 manifest.permissions 申请——该工具在 default deny 下必被剥离`
        );
      }
    }
    // getTools 返回工具名成对（同文件声明面；静态可提取形态：return { a, b: c } 无 spread）
    const srcText = srcTexts.get(file) ?? "";
    {
      const gt = /getTools\s*:\s*(?:async\s*)?\(/.exec(srcText);
      if (gt) {
        const after = srcText.slice(gt.index);
        // C1：返回面支持 `return { ... }` 与 `return defineTools({ ... })` 两种形态
        const ret = /\breturn\s+(?:defineTools\()?\s*\{/.exec(after);
        if (ret) {
          const braceStart = after.indexOf("{", ret.index);
          const sliced = sliceBalancedBraces(after, braceStart);
          if (sliced && !sliced.body.includes("...")) {
            const returnedTools = parseTopLevelEntries(sliced.body).map((e) => e.key);
            const declaredKeys = entries.map((e) => e.key);
            for (const key of declaredKeys) {
              if (!returnedTools.includes(key)) {
                error(
                  "permissions.toolPermissions",
                  `${where}：toolPermissions 声明了工具 "${key}"，但 getTools 返回面未见（静态提取）——声明了装配不出来，模型侧工具缺失`
                );
              }
            }
            for (const key of returnedTools) {
              if (!declaredKeys.includes(key)) {
                error(
                  "permissions.toolPermissions",
                  `${where}：getTools 装配了工具 "${key}"，但 toolPermissions 未登记——default deny 下被剥离（模型侧不可见）`
                );
              }
            }
          } else if (sliced && sliced.body.includes("...")) {
            warn(
              "permissions.toolPairs",
              `${where}：getTools 返回面含展开（spread）动态构建——静态成对校验跳过，tarball 模式装载后做真实装配断言`
            );
          }
        }
      }
    }
  }

  // ---- V5 依赖单向（无宿主 @/ import；tsconfig 无 @/* 穿透） ----
  for (const [file, text] of srcTexts) {
    const rel = path.relative(appRoot, file);
    const hit = text.match(/(?:from\s+|import\s+)["']@\//);
    if (hit) {
      error("deps.oneWay", `${rel} 出现宿主 @/ import（依赖单向红线：应用包禁穿透宿主；共享基建取自 @ginkgolab/components 或包内自持）`);
    }
  }
  try {
    const tsconfig = JSON.parse(await fs.readFile(path.join(appRoot, "tsconfig.json"), "utf-8"));
    if (tsconfig?.compilerOptions?.paths) {
      error("deps.tsconfig", "tsconfig.json 配置了 compilerOptions.paths（应用包禁配 @/* 指向宿主 src/）");
    }
    if (JSON.stringify(tsconfig).includes("@/*")) {
      error("deps.tsconfig", 'tsconfig.json 出现 "@/*" 穿透映射');
    }
  } catch {
    warn("deps.tsconfig", "无法读取 tsconfig.json（跳过 @/* 穿透检查）");
  }

  // ---- V6 warn code 词表（DEC-1798186520574③：推广期只告警不失败） ----
  // 仅匹配 AppToolsContext 接缝形态 ctx.warn?.()/ctx.warn()——logger.warn 等本地
  // 日志调用不属遥测 code 面，不误报。
  for (const [file, text] of srcTexts) {
    const rel = path.relative(appRoot, file);
    for (const m of text.matchAll(/\bctx\.warn(?:\?\.)?\(\s*(["'`])([^"'`\n]+)\1/g)) {
      const code = m[2];
      if (PLATFORM_WARN_CODE_VOCAB.includes(code)) {
        warn(
          "warn.vocab",
          `${rel}：warn code "${code}" 与平台遥测保留词撞名（保留命名空间：${PLATFORM_WARN_CODE_VOCAB.slice(0, 3).join("/")}…）——建议改为 "<应用前缀>.<kebab-code>" 形态避免遥测事件混淆`
        );
      } else if (!/^[a-z][a-z0-9._-]*$/.test(code)) {
        warn(
          "warn.vocab",
          `${rel}：warn code "${code}" 不符合推广期命名约定（小写 kebab / <应用前缀>.<code>，如 "template.storage-channel-missing"）——平台保留词为大写 SCREAMING 形态，请勿混用`
        );
      }
    }
  }

  // ---- V7 兼容声明与产物基础面 ----
  const host = {
    platformVersion: contract?.platformVersion,
    clientAbi: contract?.clientAbi,
  };
  if (!host.platformVersion || !Number.isFinite(host.clientAbi)) {
    error(
      "contract.load",
      "未能从当前平台解析 app-sdk 契约常量（source=fallback）——兼容声明判定跳过（静态回退值会产出不可信结论，O8/TASK-129 硬化口径）；请确认 @ginkgolab/cli 安装完整或仓库内 pnpm cli:assemble"
    );
  } else {
    if (!manifest.enginesPlatform) {
      error("manifest.engines", "manifest 未声明 engines.platform（0.4 起拒绝装载）");
    } else if (!rangeSatisfies(host.platformVersion, manifest.enginesPlatform)) {
      error("manifest.engines", `engines.platform "${manifest.enginesPlatform}" 不含当前平台 ${host.platformVersion}——装载将被拒绝`);
    }
    if (manifest.clientAbi === undefined) {
      error("manifest.clientAbi", "manifest 未声明 clientAbi（0.4 起拒绝装载）");
    } else if (manifest.clientAbi > host.clientAbi) {
      error("manifest.clientAbi", `clientAbi ${manifest.clientAbi} 高于当前宿主 ${host.clientAbi}——应用比宿主新，装载将被拒绝`);
    }
  }
  if (!manifest.id || !APP_ID_RE.test(manifest.id ?? "")) {
    error("manifest.id", `manifest.id "${manifest.id}" 缺失或非法（要求 ${APP_ID_RE}）`);
  }
  if (!Array.isArray(manifest.bundledDeps)) {
    warn("manifest.bundledDeps", "manifest 未声明 bundledDeps（0.4 形态必声明；构建期断言锁死它与产物内联面一致）");
  }
  // clientEntry 声明面（产物存在性归 build/tarball 模式真实验证；dist 缺失时此处不重复报）
  if (manifest.clientEntry && !JS_ENTRY_RE.test(manifest.clientEntry)) {
    error("manifest.clientEntry", `clientEntry 不是 JS 产物路径（当前 ${manifest.clientEntry}）`);
  }

  return issues;
}

// ===== C5：bundledDeps ↔ 产物外部 import 一致性（自写 tsup 绕过预设的检查面）=====
// esbuild 产物一个 import 一行；扫描外部裸包说明符，对照 manifest.bundledDeps：
// - bundledDeps 条目出现在外部 import = 「声明内联但实际外置」（漂移/绕过预设）
// - external 合法性判定：react 系为宿主强供给面；@ginkgolab/* 与 Tier 2/3
//   一律走 dependencies 声明判定（声明即供给契约）

const BUNDLED_SPECIFIER_PATTERNS = [
  /(?:^|\n)\s*(?:import|export)\b[^\n]*?\bfrom\s*["']([^"']+)["']/g,
  /(?:^|\n)\s*import\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function packageRootOfSpec(spec) {
  return spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
}

/** 扫描 dist 目录下产物 js 的外部裸包说明符（esbuild 产物形态）。
 *  仅扫**服务端入口**（install/server/manifestMeta——含 @ginkgolab/* 内联面）；
 *  client.js 是浏览器 IIFE，其 external 全是 runtime 供给面（react 系/shims），
 *  不在本扫描范围。node 内置模块（裸名与 node: 前缀）一律滤除。 */
export async function scanDistExternals(distDir) {
  const out = new Map(); // root -> 首个出现文件（诊断用）
  const SERVER_ENTRY_RE = /^(install|server|manifestMeta)(\.js|\.[A-Za-z0-9]+\.js)$/;
  const NODE_BUILTIN = new Set(["fs", "path", "os", "process", "stream", "events", "crypto", "url", "util", "child_process", "http", "https", "zlib", "buffer", "string_decoder", "timers", "net", "tls", "dns", "readline", "assert", "async_hooks", "worker_threads", "inspector", "module", "querystring", "perf_hooks", "v8", "vm", "tty", "constants", "sys"]);
  let files = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith(".js") && SERVER_ENTRY_RE.test(e.name)) files.push(full);
    }
  }
  await walk(distDir);
  const sources = await Promise.all(
    files.map((f) => fs.readFile(f, "utf-8").catch(() => "")),
  );
  for (const [i, src] of sources.entries()) {
    for (const re of BUNDLED_SPECIFIER_PATTERNS) {
      for (const m of src.matchAll(re)) {
        const spec = m[1];
        if (!spec || spec.startsWith(".") || spec.startsWith("/")) continue;
        const root = packageRootOfSpec(spec);
        if (NODE_BUILTIN.has(root) || root.startsWith("node:")) continue;
        if (!out.has(root)) out.set(root, path.relative(distDir, files[i] ?? distDir));
      }
    }
  }
  return out;
}


/**
 * bundledDeps 一致性（build/tarball 模式调用，C5 检查面）：
 * - bundledDeps 条目若出现在产物外部 import → error「声明内联但实际外置」
 *   （不经 app-build 预设手写 tsup 时典型的绕过形态；预设的
 *   assertBundledDeps 在构建期等价拦截，本检查让 verify 成为第二道闸）
 */
export async function verifyBundledConsistency(appDir, manifest, error) {
  const distDir = path.join(appDir, "dist");
  if (!fssync.existsSync(distDir)) return;
  let pkg;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(appDir, "package.json"), "utf-8"));
  } catch (e) {
    // C8 教训同款：静默 return 掩盖写面错误——这里显式留痕后仍跳过（外层
    // 已有 pkg.name 检查），但错误不再无声
    console.error("[verifyBundled] package.json 读取失败，跳过 bundled 一致性:", e.message.slice(0, 80));
    return;
  }
  const externals = await scanDistExternals(distDir);
  const bundled = new Set(manifest.bundledDeps ?? []);
  // runtime 供给面：宿主/运行时保证可解析的合法 external
  // 宿主强供给面（无需 dependencies 声明即保证可解析；@ginkgolab/* 与
  // Tier 2/3 一律走 dependencies 声明判定——声明即供给契约）
  const SUPPLIED = new Set(["react", "react-dom", "lucide-react"]);
  for (const [root, file] of externals) {
    if (bundled.has(root)) {
      error(
        "deps.bundled",
        `manifest.bundledDeps 声明内联 "${root}"，但产物外部 import 了它（${file}）——声明与产物不一致：预设断言被绕过（自写 tsup）或构建配置漂移。请恢复 @ginkgolab/app-build 预设或同步 bundledDeps`
      );
    }
    const declaredDep = (pkg.dependencies ?? {})[root] !== undefined;
    if (!SUPPLIED.has(root) && !declaredDep) {
      error(
        "deps.supply",
        `产物外部 import "${root}"（${file}）但既非 runtime 供给面也未在 dependencies 声明（Tier 2/3 外置契约）——安装形态运行期必炸`
      );
    }
  }
}


// ===== 模式二：build + IIFE（jsdom+vm 真实求值） =====

/** 探测式运行时桩：求值期可用的最小 __GINKGO_RUNTIME__ 能力面 */
function runtimeStubs(requireFrom) {
  const stubFn = () => () => ({});
  const runtime = {
    React: requireFrom("react"),
    jsxRuntime: requireFrom("react/jsx-runtime"),
    // 探测式能力桩：应用顶层初始化（如 createLibrary({...})）取返回值但不求值期调用
    createLibrary: stubFn("createLibrary"),
    createParser: stubFn("createParser"),
    defineComponent: stubFn("defineComponent"),
    useTriggerAction: stubFn("useTriggerAction"),
    useSetFieldValue: stubFn("useSetFieldValue"),
    Renderer: stubFn("Renderer"),
    api: stubFn("api"),
    useLocale: () => ({ locale: "zh-CN" }),
    useT: () => (key) => key,
    locale: "zh-CN",
    abiVersion: 0,
  };
  return runtime;
}

async function loadJsdom(makeRequire) {
  try {
    const mod = await import("jsdom");
    const JSDOM = mod.JSDOM ?? mod.default?.JSDOM;
    if (JSDOM) return JSDOM;
  } catch {
    // ESM 通道失败走 require 通道
  }
  const mod = makeRequire("jsdom");
  return mod.JSDOM;
}

/**
 * 在 jsdom+vm 沙箱中真实求值 clientEntry IIFE 并断言 `__GINKGO_PLUGIN__` 形状。
 * @param {string} code IIFE 产物源码
 * @param {{ supplyRoots: string[], filename?: string }} options
 * @returns {{ plugin: Record<string, unknown> | undefined, errors: string[] }}
 */
export async function evaluateClientIife(code, options) {
  const { supplyRoots, filename = "client-runtime.global.js" } = options;
  const errors = [];
  const requireFrom = makeRequireFrom(supplyRoots);
  const JSDOM = await loadJsdom(requireFrom);
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://ginkgo.local/ginkgo-app-verify",
    runScripts: "outside-only",
  });
  const vmContext = dom.getInternalVMContext();
  const runtime = runtimeStubs(requireFrom);
  vmContext.__GINKGO_RUNTIME__ = runtime;
  try {
    vm.runInContext(code, vmContext, { filename });
  } catch (err) {
    errors.push(`IIFE 求值抛错：${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
  }
  const plugin = vmContext.__GINKGO_PLUGIN__;
  // 求值后 Node 全局泄漏检查（浏览器产物不应写入 process/require 等）
  for (const leak of ["process", "require", "module", "Buffer", "__dirname"]) {
    if (leak in vmContext) {
      errors.push(`求值后沙箱出现 Node 全局 "${leak}"——browser 产物泄漏进程/模块面（浏览器执行将 ReferenceError）`);
    }
  }
  try {
    dom.window.close();
  } catch {
    // 清理失败不影响结果
  }
  return { plugin, errors };
}

/**
 * 模式二：构建（可选）+ IIFE 形状与泄漏断言。
 * @param {string} appRoot
 * @param {{ skipBuild?: boolean, supplyRoots?: string[] }} [options]
 * @returns {Promise<VerifyIssue[]>}
 */
export async function verifyBuildIife(appRoot, options = {}) {
  const { issues, error } = makeCollector("build");
  const { skipBuild = false } = options;

  // B1 clientEntry 声明
  let manifest;
  try {
    manifest = parseManifestSource(await fs.readFile(path.join(appRoot, "src", "manifestMeta.ts"), "utf-8"));
  } catch {
    error("manifest.read", "无法读取 src/manifestMeta.ts——build 模式以它定位 clientEntry");
    return issues;
  }
  const clientEntry = manifest.clientEntry;
  if (!clientEntry) {
    error(
      "manifest.clientEntry",
      "manifest 缺少 clientEntry 声明——客户端 IIFE 通道缺席，宿主 client-entry 路由将不可用（安装形态工作台降级）"
    );
    return issues;
  }
  const clientFile = path.join(appRoot, clientEntry.replace(/^\.\//, ""));

  // B2 构建（skipBuild 跳过）
  if (!skipBuild) {
    let pkg;
    try {
      pkg = JSON.parse(await fs.readFile(path.join(appRoot, "package.json"), "utf-8"));
    } catch (err) {
      error("pkg.read", `无法读取 package.json：${err instanceof Error ? err.message : String(err)}`);
      return issues;
    }
    if (!pkg.scripts?.build) {
      error("build.script", "package.json 无 build 脚本，且未指定 --skip-build——无法构建产物");
      return issues;
    }
    const lock = fssync.existsSync(path.join(appRoot, "pnpm-lock.yaml"))
      ? "pnpm"
      : fssync.existsSync(path.join(appRoot, "yarn.lock"))
        ? "yarn"
        : "npm";
    const built = await runCmd(lock, ["run", "build"], appRoot, 300000);
    if (built.code !== 0) {
      error(
        "build.run",
        `构建失败（${lock} run build，exit ${built.code}）：\n${tail(built.stdout)}\n${tail(built.stderr)}`
      );
      return issues;
    }
  }

  // B2.5 bundledDeps ↔ 产物一致性（C5：自写 tsup 绕过预设的第二道闸）
  await verifyBundledConsistency(appRoot, manifest, error);

  // B3 读产物
  let code;
  try {
    code = await fs.readFile(clientFile, "utf-8");
  } catch {
    error(
      "manifest.clientEntry",
      `clientEntry 产物不存在：${clientEntry}${skipBuild ? "（--skip-build：请先构建或去掉跳过）" : "——构建未产出该文件，检查构建配置"}`
    );
    return issues;
  }

  // B4 求值前静态泄漏扫描（browser 产物出现 Node 全局引用 = 泄漏）
  const leakHits = [];
  for (const m of code.matchAll(/\bprocess\.(?:env|platform|version|cwd|exit|argv)\b/g)) leakHits.push(m[0]);
  for (const m of code.matchAll(/\brequire\s*\(/g)) leakHits.push(m[0]);
  for (const m of code.matchAll(/\b(?:__dirname|__filename)\b/g)) leakHits.push(m[0]);
  if (leakHits.length > 0) {
    error(
      "iife.nodeLeak",
      `clientEntry 产物含 Node 全局引用（${[...new Set(leakHits)].slice(0, 4).join(", ")}${leakHits.length > 4 ? ` 等 ${leakHits.length} 处` : ""}）——浏览器执行将 ReferenceError；检查 tsup clientRuntimeBuild 是否漏配 platform:"browser"`
    );
  }

  // B5+B6 jsdom+vm 真实求值与形状断言
  const supplyRoots = options.supplyRoots ?? [appRoot, process.cwd()];
  const { plugin, errors } = await evaluateClientIife(code, { supplyRoots, filename: clientEntry });
  for (const e of errors) {
    error(
      e.includes("Node 全局") ? "iife.nodeLeak" : "iife.eval",
      `${e}${e.includes("求值抛错") ? `（产物：${clientEntry}）` : ""}`
    );
  }
  if (!plugin || typeof plugin !== "object") {
    if (!errors.some((e) => e.includes("求值抛错"))) {
      error(
        "iife.shape",
        `IIFE 求值后未得到 __GINKGO_PLUGIN__ 全局（产物：${clientEntry}）——检查构建 globalName 是否为 __GINKGO_PLUGIN__`
      );
    }
    return issues;
  }
  const topKeys = Object.keys(plugin);
  const slotHits = topKeys.filter((k) => CLIENT_RUNTIME_SLOT_KEYS.includes(k));
  if (slotHits.length === 0) {
    if (topKeys.includes("__GINKGO_PLUGIN__")) {
      error(
        "iife.shape",
        `双层嵌套导出：__GINKGO_PLUGIN__ 顶层只有嵌套 __GINKGO_PLUGIN__ 键（顶层键：${topKeys.slice(0, 6).join(", ")}）——宿主 useAppClientEntry 平铺读取顶层插槽键，双层嵌套将静默回落通用视图；检查构建 globalName/导出包装`
      );
    } else {
      error(
        "iife.shape",
        `IIFE 顶层无已知插槽键（顶层键：${topKeys.slice(0, 8).join(", ") || "无"}；插槽词表：${CLIENT_RUNTIME_SLOT_KEYS.join("/")}）——named export 名即插槽键（宿主平铺读取约定）`
      );
    }
  }
  return issues;
}

// ===== 模式三：tarball（npm pack → 隔离安装布局 → 真实装载装配断言） =====

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
    else if (entry.isSymbolicLink()) {
      const target = await fs.readlink(from);
      await fs.symlink(target, to).catch(() => {});
    }
  }
}

/**
 * 模式三：tarball 安装流仿真 + 真实装配断言。
 * @param {string} appRoot
 * @param {{ cliPkgRoot?: string, tmpRoot?: string }} [options]
 * @returns {Promise<{ issues: VerifyIssue[], artifact: object }>} artifact 携带供文档/机读的观测值
 */
export async function verifyTarball(appRoot, options = {}) {
  const { issues, error, warn } = makeCollector("tarball");
  const cliPkgRoot =
    options.cliPkgRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tmpRoot = options.tmpRoot ?? (await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-verify-")));
  const artifact = { tarball: undefined, installedAt: undefined, tools: undefined, smokeActions: undefined };

  let pkg;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(appRoot, "package.json"), "utf-8"));
  } catch (err) {
    error("pkg.read", `无法读取 package.json：${err instanceof Error ? err.message : String(err)}`);
    return { issues, artifact };
  }
  if (typeof pkg.name !== "string" || !SCOPED_PACKAGE_RE.test(pkg.name)) {
    error("pkg.name", `包名 "${pkg.name}" 不是 @scope/name 形态——npm pack/安装流要求 scoped 包名`);
    return { issues, artifact };
  }

  // T1 npm pack（真实 tarball；workspace:* 协议由 npm 替换为真实版本）。
  // 独立 npm 缓存（fourChannelAbi.packTarball 同款纪律）：全局缓存可能含
  // root-owned 残留（npm 历史缺陷）导致 EPERM——pack 纯本地操作用临时缓存零成本。
  const packDir = path.join(tmpRoot, "pack");
  await fs.mkdir(packDir, { recursive: true });
  const packed = await runCmd(
    "npm",
    ["pack", "--json", "--pack-destination", packDir],
    appRoot,
    240000,
    { npm_config_cache: path.join(tmpRoot, "npm-cache") }
  );
  if (packed.code !== 0) {
    error("tarball.pack", `npm pack 失败（exit ${packed.code}）：\n${tail(packed.stdout)}\n${tail(packed.stderr)}`);
    return { issues, artifact };
  }
  let packInfo;
  try {
    const jsonStart = packed.stdout.indexOf("[");
    packInfo = JSON.parse(packed.stdout.slice(jsonStart));
  } catch {
    error("tarball.pack", `npm pack --json 输出解析失败：\n${tail(packed.stdout)}`);
    return { issues, artifact };
  }
  const tarball = path.join(packDir, packInfo?.[0]?.filename ?? "");
  if (!fssync.existsSync(tarball)) {
    error("tarball.pack", `npm pack 未产出 tarball（期望 ${packInfo?.[0]?.filename ?? "?"}）`);
    return { issues, artifact };
  }
  artifact.tarball = tarball;

  // T2 解包 → 安装布局（宿主 pluginTree appPackageDir 同构：plugins/apps/<enc>/node_modules/<pkg>）
  const staging = path.join(tmpRoot, "extract");
  await fs.mkdir(staging, { recursive: true });
  const untar = await runCmd("tar", ["-xzf", tarball, "-C", staging], staging, 120000);
  if (untar.code !== 0 || !fssync.existsSync(path.join(staging, "package"))) {
    error("tarball.unpack", `tar 解包失败（exit ${untar.code}）：\n${tail(untar.stderr)}`);
    return { issues, artifact };
  }
  const enc = pkg.name.replace(/[@/]/g, "_");
  const home = path.join(tmpRoot, "ginkgo-home");
  const appNodeModules = path.join(home, "plugins", "apps", enc, "node_modules");
  const appDir = path.join(appNodeModules, pkg.name);
  await copyDir(path.join(staging, "package"), appDir);
  artifact.installedAt = appDir;

  // T3 依赖闭包供给（宿主 runtime hoisted 供给的开发态等价物）。
  // 供给根顺序 = 宿主真实供给优先级：runtime assemble 闭包（dist 形态，可执行）
  // → cli 包根 → 应用目录 → cwd。**runtime 优先是正确性要求**：workspace 兄弟
  // 包是 TS 源码形态（exports → src/*.ts），Node ESM 无法执行无扩展名相对导入；
  // external 重依赖（@ginkgolab/sandbox 等 RUNTIME_SUPPLIED_L2）必须吃 dist 形态。
  const supplyRoots = [
    path.join(cliPkgRoot, "runtime"),
    cliPkgRoot,
    appRoot,
    process.cwd(),
  ];
  const missingSupply = [];
  // @ginkgolab/* 特例 staging（宿主 resolveRuntimePackageSource 同款语义）：
  // 未进 runtime hoisted 闭包的 heavy L2（diagram 等）以 dist 形态 staging 在
  // runtime/packages/<ginkgo-*>——verify 供给面与宿主逐一对齐。
  const resolveSupply = (dep, extraRoots = []) => {
    if (dep.startsWith("@ginkgolab/")) {
      const staging = path.join(
        cliPkgRoot,
        "runtime",
        "packages",
        dep.replace("@ginkgolab/", "ginkgo-")
      );
      if (fssync.existsSync(path.join(staging, "package.json"))) return staging;
    }
    return resolveDependencyDir(dep, [...extraRoots, ...supplyRoots]);
  };
  // BFS 全闭包落位（npm 平铺安装同构）：直接 + 传递依赖全部进入 appNodeModules。
  // 仅符号链接直接依赖不够——runtime 闭包缺席（干净 checkout / CI 未 assemble）
  // 时传递依赖会沿 realpath 穿透回 workspace 源码形态（exports → src/*.ts，
  // Node strip-only 模式拒执行）。src 形态包（publishConfig.exports → dist）
  // 物化为真目录：dist 真实拷贝（防 realpath 穿透），publishConfig 引用的
  // 非 dist 顶层条目（components 的 src/styles、app-build 的根 mjs）软链补齐。
  const seen = new Set();
  // 队列元素携带解析来源目录：pnpm 不 hoist 传递依赖到根 node_modules，
  // 传递依赖从**依赖者自身 node_modules** 解析（pnpm 布局的确定性位置）。
  // 两个纪律：① fromDir 必须 realpath——node_modules/<pkg> 是指向 .pnpm
  // 虚拟店的符号链接，不实解则传递依赖的兄弟目录（.pnpm/<pkg>/node_modules
  // 下的同层依赖）永远找不到；② 解析失败不标 seen——同一依赖从另一父级
  // 的 node_modules 可能解析成功（失败只记 missing，允许后续父级重试）。
  const queue = Object.keys(pkg.dependencies ?? {}).map((name) => ({ name, fromDir: appRoot }));
  while (queue.length > 0) {
    const { name: dep, fromDir } = queue.shift();
    if (seen.has(dep)) continue;
    const real = resolveSupply(dep, fromDir ? [fromDir] : []);
    if (!real) {
      if (!missingSupply.includes(dep)) missingSupply.push(dep);
      continue;
    }
    seen.add(dep);
    const realCanonical = fssync.realpathSync(real);
    const linkPath = path.join(appNodeModules, dep);
    await fs.mkdir(path.dirname(linkPath), { recursive: true });
    let depPkg = null;
    try {
      depPkg = JSON.parse(await fs.readFile(path.join(real, "package.json"), "utf-8"));
    } catch {
      // 无 package.json 的目录按普通符号链接处理
    }
    const pubExports = depPkg?.publishConfig?.exports;
    if (pubExports && fssync.existsSync(path.join(real, "dist"))) {
      await fs.mkdir(linkPath, { recursive: true });
      const outPkg = { ...depPkg, exports: pubExports };
      delete outPkg.publishConfig;
      await fs.writeFile(
        path.join(linkPath, "package.json"),
        JSON.stringify(outPkg, null, 2)
      );
      await copyDir(path.join(real, "dist"), path.join(linkPath, "dist"));
      // publishConfig exports 引用的非 dist 顶层条目软链（叶子资产；
      // dist 必须真拷贝——软链会被 realpath 穿透回 workspace 源码形态）
      const collectRefs = (v, acc) => {
        if (typeof v === "string") acc.push(v);
        else if (v && typeof v === "object") Object.values(v).forEach((x) => collectRefs(x, acc));
        return acc;
      };
      const topRefs = new Set(
        collectRefs(pubExports, [])
          .filter((r) => r.startsWith("./") && !r.startsWith("./dist") && r !== "./package.json")
          .map((r) => r.slice(2).split("/")[0])
      );
      for (const top of topRefs) {
        const srcEntry = path.join(real, top);
        if (!fssync.existsSync(srcEntry)) continue;
        await fs
          .symlink(srcEntry, path.join(linkPath, top), process.platform === "win32" ? "junction" : "dir")
          .catch(() => {});
      }
    } else {
      await fs
        .symlink(await fs.realpath(real), linkPath, process.platform === "win32" ? "junction" : "dir")
        .catch(() => {});
    }
    for (const next of Object.keys(depPkg?.dependencies ?? {})) {
      if (!seen.has(next)) queue.push({ name: next, fromDir: realCanonical });
    }
  }
  if (missingSupply.length > 0) {
    warn(
      "tarball.closure",
      `依赖闭包供给缺口（verify 环境找不到：${missingSupply.join(", ")}）——宿主安装时由 runtime 闭包供给，本机验证可设 supplyRoots 补齐；装载若因缺失失败会在此后显式报错`
    );
  }

  // T4 真实装载（Node realm import dist/install.js；GINKGO_HOME 隔离）
  const publishExports = pkg.publishConfig?.exports;
  const rootExport =
    publishExports?.["."]?.import ??
    publishExports?.["."]?.default ??
    (typeof publishExports?.["."] === "string" ? publishExports["."] : undefined);
  const installEntry = rootExport ?? "dist/install.js";
  const installFile = path.join(appDir, installEntry.replace(/^\.\//, ""));
  if (!fssync.existsSync(installFile)) {
    error(
      "pkg.exports",
      `安装根出口产物不存在：${installEntry}（tarball 内）——发布出口指向真实构建产物的契约被破坏（pkg:verify 口径）`
    );
    return { issues, artifact };
  }
  const prevHome = process.env.GINKGO_HOME;
  const restoreHome = () => {
    if (prevHome === undefined) delete process.env.GINKGO_HOME;
    else process.env.GINKGO_HOME = prevHome;
  };
  process.env.GINKGO_HOME = home;
  /** @type {any} */
  let mod;
  try {
    mod = await import(pathToFileURL(installFile).href);
  } catch (err) {
    restoreHome();
    error(
      "tarball.load",
      `安装根出口装载失败：${installEntry}\n${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}\n——外置依赖若在上方闭包缺口中，宿主 runtime 环境可供给而本机 verify 不可；否则检查产物自包含面`
    );
    return { issues, artifact };
  }
  const definition = mod?.default ?? mod;
  if (!definition?.manifest || typeof definition !== "object") {
    restoreHome();
    error("tarball.load", `安装根出口默认导出不是 AppPackageDefinition（缺 manifest）：${installEntry}`);
    return { issues, artifact };
  }

  // C5 bundledDeps ↔ 产物一致性扫描（definition 就绪后；appDir = 安装布局）
  await verifyBundledConsistency(appDir, definition.manifest, error);

  // T5 manifest 交叉一致（tarball 内 package.json 是 npm pack 改写后的权威面）
  const tarballPkg = JSON.parse(await fs.readFile(path.join(appDir, "package.json"), "utf-8"));
  if (definition.manifest.package !== tarballPkg.name) {
    error(
      "tarball.manifest",
      `装载后 manifest.package (${definition.manifest.package}) 与 tarball 包名 (${tarballPkg.name}) 不一致——宿主按 package 在 plugins 树定位包，错位即装载失败`
    );
  }
  if (definition.manifest.version !== tarballPkg.version) {
    error(
      "tarball.manifest",
      `装载后 manifest.version (${definition.manifest.version}) 与 tarball 包版本 (${tarballPkg.version}) 不一致——安装/更新握手将拒绝`
    );
  }

  const declaredPerms = new Set(definition.manifest.permissions ?? []);
  const server = definition.server ?? {};

  // T6 actionPolicies + httpHandlers policy 运行时词汇断言
  const policyEntries = [
    ...Object.entries(server.actionPolicies ?? {}).map(([name, p]) => [`actionPolicies.${name}`, p]),
    ...(Array.isArray(server.httpHandlers) ? server.httpHandlers : []).map((h, i) => [
      `httpHandlers[${i}](${h?.method ?? "?"} ${h?.pattern ?? "?"})`,
      h?.policy,
    ]),
  ];
  for (const [where, policy] of policyEntries) {
    issues.push(...evalPolicyObjectRuntime(policy, { where, declaredPerms }));
  }

  // T7 工具面真实装配断言（getTools 与 toolPermissions 成对——gate 语义前置校验）
  if (typeof server.getTools === "function") {
    const warns = [];
    let tools;
    try {
      tools = await server.getTools({
        mode: "build",
        appId: definition.manifest.id,
        sessionId: "ginkgo-app-verify",
        warn: (code, detail) => warns.push({ code, detail }),
        // workspace/storage/mcp 通道不注入（default deny 语义 = 通道缺席；应用自行兜底/降级）
      });
    } catch (err) {
      error(
        "tarball.tools",
        `getTools 真实装配抛错：${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}——装配期即崩 = 安装后工具面不可用`
      );
      tools = undefined;
    }
    if (tools) {
      const toolNames = Object.keys(tools);
      artifact.tools = toolNames;
      const tp = server.toolPermissions;
      if (!tp || typeof tp !== "object") {
        warn(
          "tarball.tools",
          `装配出 ${toolNames.length} 个工具但未声明 toolPermissions——third-party 安装形态下全部工具按 policy-missing 剥离（default deny）；种子豁免通道不受影响。建议补齐映射（指南 §4.9）`
        );
      } else {
        const declaredKeys = Object.keys(tp);
        // C1/A5 口径（DEC 语义对齐）：toolPermissions 是「权限上限声明」——
        // 实际装配随档位（plan readonly 收敛出 request_build_permission）与
        // 配置（web_search 需搜索后端）变化，「声明 ⊇ 装配」的冗余声明合法。
        // 故本方向降级 warn（保留 typo 提示价值，不阻断）；反向（装配了
        // 未声明）仍为 error——那是 default deny 下真被剥离的缺失。
        for (const name of declaredKeys) {
          if (!toolNames.includes(name)) {
            warn(
              "tarball.tools",
              `toolPermissions 声明了工具 "${name}"，但本轮（build 档）未装配——` +
                "可能为条件装配（档位收敛/配置依赖），冗余声明无害；若为拼写错误请修正声明"
            );
          }
        }
        for (const name of toolNames) {
          if (!declaredKeys.includes(name)) {
            error(
              "tarball.tools",
              `getTools 实际装配了工具 "${name}"，但 toolPermissions 未登记——default deny 下宿主装配时被剥离（模型侧不可见）`
            );
          }
        }
        for (const [name, perm] of Object.entries(tp)) {
          if (!APP_PERMISSION_VOCAB.includes(perm)) {
            error("tarball.tools", `toolPermissions.${name} = "${perm}" 非合法权限词汇`);
          } else if (!declaredPerms.has(perm)) {
            error("tarball.tools", `toolPermissions.${name} 所需权限 "${perm}" 未在 manifest.permissions 申请`);
          }
        }
      }
    }
    // warn 通道观测（推广期只提示）：装配期 warn 记录为 informational
    if (warns.length > 0) {
      warn(
        "tarball.warnChannel",
        `getTools 装配期上报 ${warns.length} 条 warn 遥测（${warns.map((w) => w.code).join(", ")}）——最小上下文（无 storage/workspace 注入）下的预期降级；实机可复评`
      );
    }
  }

  // T8 read-only 动作端到端调用冒烟（真实执行；mutating/external 跳过防副作用）。
  // ctx 供给与宿主对齐：workspaceDir 是 AppActionContext 的宿主注入面
  // （needsWorkspace 应用消费），verify 注入隔离 home 下的真实目录（等价供给）。
  const smokeActions = [];
  if (typeof server.dispatchAction === "function") {
    const workspaceDir = path.join(home, "data", "workspaces", String(definition.manifest.id), "verify");
    await fs.mkdir(workspaceDir, { recursive: true });
    for (const [name, policy] of Object.entries(server.actionPolicies ?? {})) {
      if (policy?.sideEffect !== "read-only") continue;
      try {
        const reply = await server.dispatchAction(name, {}, {
          mode: "build",
          appId: definition.manifest.id,
          sessionId: "ginkgo-app-verify",
          workspaceDir,
        });
        if (!reply || typeof reply !== "object") {
          error("tarball.action", `read-only 动作 "${name}" 端到端调用返回非对象（${typeof reply}）——RPC 通道契约破坏`);
        } else {
          smokeActions.push(name);
        }
      } catch (err) {
        error(
          "tarball.action",
          `read-only 动作 "${name}" 端到端调用抛错：${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}——若动作依赖宿主会话上下文请以平台实机复验；否则为应用自身缺陷`
        );
      }
    }
  }
  artifact.smokeActions = smokeActions;

  // T9 clientEntry IIFE（tarball 内产物同模式二求值）
  const clientEntry = definition.manifest.clientEntry;
  if (!clientEntry) {
    error("manifest.clientEntry", "装载后 manifest 缺少 clientEntry——客户端 IIFE 通道缺席（安装形态工作台降级）");
  } else {
    const clientFile = path.join(appDir, clientEntry.replace(/^\.\//, ""));
    if (!fssync.existsSync(clientFile)) {
      error("manifest.clientEntry", `clientEntry 产物不在 tarball 内：${clientEntry}——npm pack files 白名单漏掉 dist 或构建陈旧`);
    } else {
      const code = await fs.readFile(clientFile, "utf-8");
      const leakHits = [...code.matchAll(/\bprocess\.(?:env|platform|version|cwd|exit|argv)\b/g)].map((m) => m[0]);
      if (leakHits.length > 0) {
        error("iife.nodeLeak", `clientEntry 产物含 Node 全局引用（${[...new Set(leakHits)].slice(0, 4).join(", ")}）——浏览器执行将 ReferenceError`);
      }
      const { plugin, errors } = await evaluateClientIife(code, {
        supplyRoots: [appDir, ...supplyRoots],
        filename: clientEntry,
      });
      for (const e of errors) {
        error(e.includes("Node 全局") ? "iife.nodeLeak" : "iife.eval", e);
      }
      if (!plugin || typeof plugin !== "object") {
        if (!errors.some((e) => e.includes("求值抛错"))) {
          error("iife.shape", `IIFE 求值后未得到 __GINKGO_PLUGIN__（产物：${clientEntry}）`);
        }
      } else {
        const topKeys = Object.keys(plugin);
        const slotHits = topKeys.filter((k) => CLIENT_RUNTIME_SLOT_KEYS.includes(k));
        if (slotHits.length === 0) {
          if (topKeys.includes("__GINKGO_PLUGIN__")) {
            error("iife.shape", `双层嵌套导出（顶层键：${topKeys.slice(0, 6).join(", ")}）——宿主平铺读取将静默回落通用视图`);
          } else {
            error("iife.shape", `IIFE 顶层无已知插槽键（顶层键：${topKeys.slice(0, 8).join(", ") || "无"}）`);
          }
        } else {
          artifact.clientSlots = slotHits;
        }
      }
    }
  }

  // env 恢复
  restoreHome();

  return { issues, artifact };
}

// ===== 总编排 =====

export function summarizeIssues(issues) {
  const errors = issues.filter((i) => i.severity === "error");
  const warns = issues.filter((i) => i.severity === "warn");
  return { errors: errors.length, warns: warns.length, passed: errors.length === 0 };
}

/** 人读输出（bin 消费） */
export function formatVerifyReport(appRoot, mode, issues, artifact) {
  const { errors, warns, passed } = summarizeIssues(issues);
  const lines = [];
  const head = passed ? "✓" : "✗";
  lines.push(`${head} ${appRoot} app verify（mode=${mode}）${passed ? "通过" : `发现 ${errors} 个错误`}${warns > 0 ? `，${warns} 条告警` : ""}`);
  const byMode = { source: [], build: [], tarball: [] };
  for (const i of issues) (byMode[i.mode] ?? (byMode[i.mode] = [])).push(i);
  for (const m of ["source", "build", "tarball"]) {
    const list = byMode[m];
    if (!list || list.length === 0) continue;
    lines.push(`  [${m}]`);
    for (const i of list) {
      lines.push(`    ${i.severity === "error" ? "✗" : "⚠"} [${i.check}] ${i.message.split("\n").join("\n      ")}`);
    }
  }
  if (artifact?.clientSlots?.length) {
    lines.push(`  IIFE 插槽键：${artifact.clientSlots.join(", ")}`);
  }
  if (artifact?.tools?.length) {
    lines.push(`  装配工具面：${artifact.tools.join(", ")}`);
  }
  if (artifact?.smokeActions?.length) {
    lines.push(`  端到端动作冒烟：${artifact.smokeActions.join(", ")}`);
  }
  if (artifact?.tarball) {
    lines.push(`  tarball：${path.basename(artifact.tarball)}`);
  }
  return lines.join("\n");
}
