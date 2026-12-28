import type { AppPackageDefinition, AppPermission } from "@ginkgolab/app-sdk";
import { filterToolsByPermission } from "@ginkgolab/app-sdk";
import { readAppGrants } from "./appGrants";
import { getTrustExemption, type TrustClass } from "./trustClass";

/**
 * 工具权限门禁（宿主装配面，strict default-deny 执法点；TASK-116）。
 *
 * RFC-2 F4.1 优先级阶梯的宿主落位：
 *   - trust 豁免裁决（platform-seed / dev-workspace / dev-link 凭通道身份豁免
 *     剥离，third-party 一律按 grants）在本装配面完成——`getTrustExemption`
 *     只读 trust 标注（F4.5/F6.8：信任来自通道，manifest 自称 trusted 无效）；
 *   - 判定源 = `readAppGrants`（apps-state grantedPermissions 权威的唯一读取源，
 *     F6.1），经 L0 纯函数 `filterToolsByPermission` 执行集合判定；
 *   - 拒绝/剥离带结构化原因（F4.2 七值枚举）+ `[permissions]` 结构化遥测
 *     （appId/toolName/reason/trustClass），不再只落 console 无人知晓。
 */
export interface GateAppToolsResult<T> {
  tools: Record<string, T>;
  stripped: Record<string, { reason: string; detail: string }>;
}

export async function gateAppTools<T>(
  appId: string,
  toolPermissions: Record<string, AppPermission> | undefined,
  tools: Record<string, T>
): Promise<GateAppToolsResult<T>> {
  const { trustClass, exemptFromPolicyStripping } = getTrustExemption(appId);
  // F4.1 阶梯第 5 级：信任通道豁免剥离（种子/dev 源码/dev-link）——全部放行。
  // third-party（含未标注 id 的 fail-closed 缺省）无豁免，一律按 grants 判定。
  if (exemptFromPolicyStripping) {
    return { tools, stripped: {} };
  }

  const grants = await readAppGrants(appId);
  const result = filterToolsByPermission({ appId, grants, toolPermissions, tools });

  // 结构化遥测（F4.2 纪律）：每工具一条 + 汇总一条，appId/toolName/reason/
  // trustClass 全字段结构化（可 grep、可聚合）
  const strippedNames = Object.keys(result.stripped);
  for (const toolName of strippedNames) {
    const record = result.stripped[toolName];
    console.warn(
      `[permissions] 工具剥离 appId=${appId} toolName=${toolName} ` +
        `reason=${record.reason} trustClass=${trustClass} detail=${record.detail}`
    );
  }
  if (strippedNames.length > 0) {
    const grantsSummary = grants.fullAccess
      ? "fullAccess"
      : `[${grants.grantedPermissions.join(",") || "空集"}]`;
    console.warn(
      `[permissions] 装配降级汇总 appId=${appId} trustClass=${trustClass} ` +
        `grants=${grantsSummary} stripped=${strippedNames.length}`
    );
  }

  return result;
}

// ========== 装配降级预览（UI 透出通道；与执法同一判定源） ==========

export interface ToolGateDegradationPreview {
  degraded: boolean;
  /** 判定所依据的 trust class（透出遥测/UI 字段） */
  trustClass: TrustClass;
  /** 缺失授权的权限词汇（去重；升级指引输入） */
  missingPermissions: string[];
  /**
   * 静态可枚举的将剥离工具名（已映射集）——动态装配工具（数据源/MCP 等不在
   * toolPermissions 映射内）无法静态枚举，`message` 注明「以及全部未映射工具」。
   */
  strippedToolNames: string[];
  /** 人读降级原因（应用中心 degraded 徽标与自愈指引面板消费） */
  message?: string;
}

/**
 * 工具装配降级预览（GET /api/apps 健康自检消费 → UI 透出）。
 *
 * 与 `gateAppTools` 同一判定源（trust 标注 + grants 权威），但不装配工具：
 * 只对 `server.toolPermissions` 静态映射面回答「当前 grants 下哪些工具将被剥离」。
 * 信任通道豁免剥离（F6.8）→ 恒不降级。
 */
export async function previewToolGateDegradation(
  app: Pick<AppPackageDefinition, "manifest" | "server">
): Promise<ToolGateDegradationPreview> {
  const appId = app.manifest.id;
  const { trustClass, exemptFromPolicyStripping } = getTrustExemption(appId);
  const base: ToolGateDegradationPreview = {
    degraded: false,
    trustClass,
    missingPermissions: [],
    strippedToolNames: [],
  };
  if (exemptFromPolicyStripping) return base;

  const grants = await readAppGrants(appId);
  if (grants.fullAccess) return base;

  const toolPermissions = app.server?.toolPermissions ?? {};
  const mappedNames = Object.keys(toolPermissions);
  if (mappedNames.length === 0) {
    // 无映射：仅当应用确有工具面（静态证据 = server.getTools 声明）才降级——
    // 无工具应用（纯 action/HTTP 面）不构成装配降级，避免健康检查误报
    if (typeof app.server?.getTools !== "function") return base;
    return {
      ...base,
      degraded: true,
      missingPermissions: [],
      strippedToolNames: [],
      message:
        `应用 [${appId}] 声明了工具面（server.getTools）但未声明 server.toolPermissions ` +
        `映射，且通道无 trust 豁免（third-party）：strict default-deny 下运行时工具面` +
        `将整体剥离。请升级应用补齐工具权限映射后在应用中心重新授权。`,
    };
  }
  const strippedToolNames = mappedNames.filter(
    (name) => !grants.grantedPermissions.includes(toolPermissions[name])
  );
  if (strippedToolNames.length === 0) {
    // 已映射工具全部被 grants 覆盖 → 不降级（未映射工具本就按 policy-missing
    // 剥离，属声明缺陷而非授权缺陷——安装校验已告警）
    return base;
  }
  const missingPermissions = Array.from(
    new Set(strippedToolNames.map((name) => toolPermissions[name]))
  );
  return {
    ...base,
    degraded: true,
    missingPermissions,
    strippedToolNames,
    message:
      `应用 [${appId}] 有 ${strippedToolNames.length} 个工具因权限未授权将在运行时剥离` +
      `（缺授权：${missingPermissions.join("、")}；trustClass=${trustClass}）。` +
      `strict default-deny：未授权权限对应的工具与受保护通道不会装配，` +
      `请更新应用或在授权确认中补齐权限。`,
  };
}
