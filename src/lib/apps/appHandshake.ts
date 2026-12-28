import type { AppPermission, AppToolApprovalRule, ApprovalRuleIssue } from "@ginkgolab/app-sdk";
import {
  auditApprovalRules,
  checkAppCompatibility,
  currentHostRuntime,
} from "@ginkgolab/app-sdk";
import type { AppConfigFile } from "./registry";
import { isSeededEntry } from "./registry";

/**
 * 安装握手器（单一事实来源，installPackage 三条通道共用——计划 §3 原则 3：
 * 兼容/种子/全权/交叉校验/权限五段判定收敛一处，消除三份手写拷贝的漂移）。
 *
 * 输入是**纯数据 manifest 形态**（不是已执行的包代码）：
 *   - staged 通道传 dist/manifestMeta.js 的静态解析结果（握手前零代码执行）；
 *   - mock/legacy 通道传已载入定义投影出的同形态纯数据。
 * envCheck 由调用方在握手之外执行（staged 握手前**不**执行包代码，是安全红线；
 * mock/legacy 因为定义已载入，调用方可自行 runEnvironmentCheck 后附带）。
 */

/** 握手输入：manifest 的纯数据投影（与 StagedManifestData 同构） */
export interface HandshakeManifestData {
  id: string;
  name?: string;
  version?: string;
  package?: string;
  permissions?: string[];
  engines?: { platform?: string };
  clientAbi?: number;
  /**
   * 应用审批规则声明（Q6.1 / TASK-119：approval DSL 纯 JSON 收敛）。
   * 供安装期规则校验（无效 pattern / 仅 condition 函数态 → 结构化拒绝，F4.3 不降级）。
   * **接线状态**：staged 通道的静态解析面（StagedManifestData）尚未提取 client 声明，
   * mock/legacy 通道由调用方传入 `client.approvalRules` 即即插即用；缺省（undefined）
   * 时本段校验不触发（零行为变化）。
   */
  approvalRules?: AppToolApprovalRule[];
}

export interface HandshakeOptions {
  acknowledgedPermissions?: readonly string[];
  acknowledgedFullAccess?: boolean;
  /** 期望包名（npm spec 解析结果）；用于交叉校验 manifest.package */
  expectedPackageName?: string;
}

export type HandshakeVerdict =
  | { ok: true; appId: string; name?: string }
  | {
      ok: false;
      appId: string;
      name?: string;
      code:
        | "incompatible_app"
        | "install_failed"
        | "full_access_required"
        | "permissions_required";
      message: string;
      requiredPermissions?: AppPermission[];
      /** 审批规则结构化问题清单（code=install_failed 且 approval 校验拒绝时附带） */
      approvalIssues?: ApprovalRuleIssue[];
    };

/** 兼容性未验证时的弃用告警文案（迁移期关键信号，三通道必须一致发出） */
export const COMPAT_UNVERIFIED_MESSAGE =
  "未声明 engines/clientAbi（兼容性未验证），将安装；0.4 起未声明的包将被拒绝安装。";

/**
 * 版本身份校验（种子预装同款不变量）：manifest 声明的 version 必须与
 * npm 包版本（package.json，即 pack 输出）一致；不一致返回人读原因，一致返回 null。
 *
 * 为什么在握手层硬拒绝：manifestMeta 的 version 是构建期字面量（脚手架模板
 * 硬编码），与 package.json 无同步机制——放行漂移包会让应用中心显示错误
 * 版本（GET /api/apps → manifest.version），且击穿 client-entry 缓存键
 * （appId@manifest.version）的「卸载重装新包即失效」语义。种子链路早已
 * 强断言（seedInstaller「种子版本不符」即抛），动态安装/更新在此补齐同一
 * 口径；存量已装包的展示修正由 appSpec 的 alignManifestVersionWithDisk 兜底。
 */
export function manifestVersionMismatch(
  manifestVersion: string | undefined,
  packedVersion: string
): string | null {
  if (manifestVersion === packedVersion) return null;
  return (
    `应用包版本不一致：manifest 声明 version=${manifestVersion ?? "(缺失)"}，` +
    `npm 包版本（package.json）为 ${packedVersion}` +
    "——请同步 src/manifestMeta.ts 的 version 与 package.json 后重新构建发布"
  );
}

export function assertAppHandshake(
  manifest: HandshakeManifestData,
  config: AppConfigFile,
  options: HandshakeOptions = {}
): HandshakeVerdict {
  const appId = manifest.id;

  // 1. 兼容性（含未验证弃用告警——三通道同源，避免漂移）
  const compat = checkAppCompatibility(
    {
      version: manifest.version,
      engines: manifest.engines,
      clientAbi: manifest.clientAbi,
    },
    currentHostRuntime()
  );
  if (!compat.ok) {
    return {
      ok: false,
      appId,
      code: "incompatible_app",
      message: compat.detail,
    };
  }
  if (compat.unverified) {
    console.warn(`[packageManager] 应用 [${appId}] ${COMPAT_UNVERIFIED_MESSAGE}`);
  }

  // 1.5 审批规则校验（Q6.1 / TASK-119：DSL 纯 JSON 收敛；F4.1 阶梯第 3 级 invalid
  // 先于显式声明路径——无效声明安装期拒绝不降级，F4.3）：
  //   - 无效 pattern / 形状残缺 / 重复 id / 仅 condition 函数态 → 结构化拒绝（安装失败，
  //     不降级「不拦截」；拒绝信息必附 argsMatch 升级指引）；
  //   - 词汇外字段 → 放行 + 告警（向前兼容）；
  //   - condition+argsMatch 并存 → 数据面以 argsMatch 为权威（condition 仅 dev 运行兼容）。
  // 输入缺省（staged 静态面未接线）时不触发，零行为变化。
  if (manifest.approvalRules !== undefined) {
    const approvalAudit = auditApprovalRules(manifest.approvalRules);
    for (const issue of approvalAudit.issues) {
      if (issue.severity === "warn") {
        console.warn(`[packageManager] 应用 [${appId}] 审批规则 #${issue.index} ${issue.message}`);
      }
    }
    const rejects = approvalAudit.issues.filter((issue) => issue.severity === "reject");
    if (rejects.length > 0) {
      return {
        ok: false,
        appId,
        name: manifest.name,
        code: "install_failed",
        approvalIssues: rejects,
        message:
          `应用 [${manifest.name ?? appId}] 的审批规则声明无效（${rejects.length} 项），` +
          "安装期拒绝不降级（无效规则既不静默放行也不静默全量拦截）。" +
          rejects.map((issue) => `\n  - #${issue.index} ${issue.message}`).join(""),
      };
    }
  }

  // 2. 种子保护：动态包不得覆盖平台种子应用
  const existingEntry = config.apps.find((item) => item.id === appId);
  if (existingEntry && isSeededEntry(existingEntry)) {
    return {
      ok: false,
      appId,
      code: "install_failed",
      message: `应用 id [${appId}] 属于平台种子应用，不允许被动态包覆盖`,
    };
  }

  // 3. 全权握手（W3-L1）：未声明权限清单 = 本机完整访问权，须显式确认
  if (
    !isSeededEntry(config.apps.find((item) => item.id === appId) ?? { id: appId }) &&
    !(manifest.permissions?.length) &&
    options.acknowledgedFullAccess !== true
  ) {
    return {
      ok: false,
      appId,
      code: "full_access_required",
      message:
        "该应用未声明权限清单：安装即授予本机完整访问权（服务端代码执行与文件/网络访问）。请确认后重试。",
    };
  }

  // 4. 交叉校验：manifest.package 与实际安装包名一致（防冒名）
  if (manifest.package && options.expectedPackageName && manifest.package !== options.expectedPackageName) {
    return {
      ok: false,
      appId,
      code: "install_failed",
      message: `manifest.package (${manifest.package}) 与实际安装包 (${options.expectedPackageName}) 不一致`,
    };
  }

  // 5. 权限差量握手：未经确认的新权限 → 409（成功响应/重试再带 envCheck）
  const unacknowledged = diffUnacknowledgedPermissionsLocal(
    manifest.permissions,
    options.acknowledgedPermissions
  );
  if (unacknowledged.length > 0) {
    return {
      ok: false,
      appId,
      name: manifest.name,
      code: "permissions_required",
      requiredPermissions: unacknowledged,
      message: `应用 [${manifest.name ?? appId}] 申请了 ${unacknowledged.length} 项权限，需确认后才会启用`,
    };
  }

  return { ok: true, appId, name: manifest.name };
}

/**
 * 权限差量：已声明权限中未出现在「已确认集合」里的 = 需要用户确认。
 * （本地收敛实现，避免三通道各自调用 SDK 助手时口径漂移；SDK 侧
 * diffUnacknowledgedPermissions 语义与此一致——保留它供 SDK 自身消费。）
 */
function diffUnacknowledgedPermissionsLocal(
  declared: readonly string[] | undefined,
  acknowledged: readonly string[] | undefined
): AppPermission[] {
  const ack = new Set(acknowledged ?? []);
  return (declared ?? []).filter((p) => !ack.has(p)) as AppPermission[];
}
