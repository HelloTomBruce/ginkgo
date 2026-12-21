import type { AppPackageDefinition } from "./types";
import type { AppPermission } from "./contracts/manifest";
import { APP_PERMISSION_LABELS } from "./permissions";
import { KNOWN_APP_CAPABILITIES } from "./capabilities";

/**
 * 应用定义验证器（三档严格度递增超集，docs/architecture-debt-remediation-plan.md §5.3）。
 *
 * 为什么收敛：契约校验此前碎片化在三处（define.ts 只查两个字段、CLI validate 做
 * 构建前源码静态预检、registry 对未知能力仅 inline warn）——dev 通道可以绕过全部。
 * 本验证器把「规则」收敛到一处声明，「严格度」由档位控制：
 *
 *   - `runtime`（defineApp / registry.register）：结构必填 + 未知词汇 warn
 *     （前向兼容第三方——未知能力/权限仅告警不拦截）；
 *   - `install`（packageManager / seedInstaller）：runtime 全量 + 权限/工具权限
 *     词汇必须平台已知（error——安装握手矩阵需要展示名，未知词无法渲染）；
 *   - `static`（工具链/评测面）：install 全量 + 字段语义（argsMatch 正则可编译、
 *     httpHandlers pattern 语法）。
 *
 * 纯函数、零 Node 依赖（client-safe）：clientEntry 文件存在性等需要 fs 的安装期
 * 检查不进本验证器——它们已由宿主装载路径（bootstrap/packageManager 的
 * checkAppCompatibility + 装载探测）承载，不在此重复。
 * CLI `ginkgo app validate` 是**构建前源码静态预检**（validate-app.mjs，正则提取
 * 不执行代码），与本验证器（已载入定义对象）互补，互不替代。
 */

export type ValidationProfile = "runtime" | "install" | "static";

export interface ValidationResult {
  /** errors 非空 = 拒绝（调用方按档位语义处置：throw / 拒装 / 拒注册） */
  errors: string[];
  warnings: string[];
}

const APP_ID_RE = /^[a-z0-9_-]{1,64}$/;
const KNOWN_PERMISSIONS = new Set(Object.keys(APP_PERMISSION_LABELS));

function validateStructure(def: AppPackageDefinition, errors: string[]): void {
  const id = def?.manifest?.id;
  if (!id || typeof id !== "string") {
    errors.push("manifest.id 必填（小写字母数字与 - _）");
  } else if (!APP_ID_RE.test(id)) {
    errors.push(`manifest.id 非法（需匹配 ${APP_ID_RE.source}）: ${id}`);
  }
  const welcome = def?.client?.welcomeMessage;
  if (!welcome || typeof welcome !== "string") {
    errors.push("client.welcomeMessage 必填（新会话默认欢迎语）");
  } else if (!welcome.trim()) {
    errors.push("client.welcomeMessage 不得为空白串（会话首屏文案）");
  }
  if (def?.client?.presetQueries !== undefined && !Array.isArray(def.client.presetQueries)) {
    errors.push("client.presetQueries 必须为数组");
  }
}

function validateVocabulary(
  def: AppPackageDefinition,
  profile: ValidationProfile,
  errors: string[],
  warnings: string[]
): void {
  const id = def?.manifest?.id ?? "(unknown)";
  // requiredCapabilities：未知词汇仅告警（前向兼容第三方，防拼写漂移——runtime 档语义）
  for (const cap of def?.server?.requiredCapabilities ?? []) {
    if (!(KNOWN_APP_CAPABILITIES as readonly string[]).includes(cap)) {
      warnings.push(
        `[${id}] 声明了平台未知的底层能力 "${cap}"——请检查拼写或在 KNOWN_APP_CAPABILITIES 扩充词汇表`
      );
    }
  }
  // manifest.permissions：runtime 档 warn（前向兼容）；install 及以上 error（握手矩阵需要展示名）
  for (const permission of def?.manifest?.permissions ?? []) {
    if (!KNOWN_PERMISSIONS.has(permission)) {
      const message = `[${id}] 声明了平台未知权限 "${permission}"——安装确认 UI 无法渲染其说明`;
      if (profile === "runtime") warnings.push(message);
      else errors.push(message);
    }
  }
  // server.toolPermissions 值域：必须映射到已知权限（default-deny 门禁消费）
  for (const [tool, permission] of Object.entries(def?.server?.toolPermissions ?? {})) {
    if (!KNOWN_PERMISSIONS.has(permission)) {
      const message = `[${id}] toolPermissions["${tool}"] 映射到平台未知权限 "${permission}"——该工具将在 default-deny 门禁下被剥离`;
      if (profile === "runtime") warnings.push(message);
      else errors.push(message);
    }
  }
}

function validateFieldSemantics(def: AppPackageDefinition, errors: string[]): void {
  const id = def?.manifest?.id ?? "(unknown)";
  // approvalRules.argsMatch：契约约定无状态简单正则（g/y 旗标被忽略以免状态泄漏）；
  // 非法正则运行时按「不拦截」降级——static 档把它前移为可执行错误
  for (const rule of def?.client?.approvalRules ?? []) {
    if (!rule.argsMatch) continue;
    const flags = (rule.argsMatch.flags ?? "").replace(/[gy]/g, "");
    try {
      void new RegExp(rule.argsMatch.pattern, flags);
    } catch (err) {
      errors.push(
        `[${id}] approvalRules["${rule.toolName}"].argsMatch.pattern 无法编译: ${
          err instanceof Error ? err.message : String(err)
        }（运行时将按「不拦截」降级——静默失去审批保护）`
      );
    }
  }
  // httpHandlers pattern 语法：相对路径、无 query/hash、:param 段合法
  for (const handler of def?.server?.httpHandlers ?? []) {
    const pattern = handler.pattern;
    const bad = (reason: string) =>
      errors.push(`[${id}] httpHandlers["${handler.method} ${pattern}"] ${reason}`);
    if (typeof pattern !== "string" || pattern.length === 0) {
      bad("pattern 缺失");
      continue;
    }
    if (pattern.startsWith("/")) bad("pattern 必须为相对路径（不以 / 开头）");
    if (/[?#]/.test(pattern)) bad("pattern 不得包含 query/hash（? 或 #）");
    // :param 段整段校验（前缀匹配会漏掉 ":bad-name" 形态）
    for (const segment of pattern.split("/")) {
      if (segment.startsWith(":") && !/^:[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) {
        bad("存在非法 :param 段（须匹配 :[A-Za-z_][A-Za-z0-9_]*）");
        break;
      }
    }
    if (typeof handler.handler !== "function") {
      bad("handler 必须为函数");
    }
  }
}

/** 按档位验证应用定义（纯函数；errors 非空 = 拒绝） */
export function validateAppDefinition(
  def: AppPackageDefinition,
  profile: ValidationProfile
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  validateStructure(def, errors);
  validateVocabulary(def, profile, errors, warnings);
  if (profile === "static") {
    validateFieldSemantics(def, errors);
  }
  return { errors, warnings };
}

/** 便捷断言：errors 非空时抛出（defineApp 运行时校验消费） */
export function assertValidAppDefinition(
  def: AppPackageDefinition,
  profile: ValidationProfile
): ValidationResult {
  const result = validateAppDefinition(def, profile);
  if (result.errors.length > 0) {
    throw new Error(
      `[app-sdk] 应用定义校验失败（${profile} 档）:\n  - ${result.errors.join("\n  - ")}`
    );
  }
  return result;
}

/** 权限词汇是否平台已知（宿主/CLI 判定用） */
export function isKnownAppPermission(permission: string): permission is AppPermission {
  return KNOWN_PERMISSIONS.has(permission);
}
