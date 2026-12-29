import type { AppPermission, ExecutionRejectionCode } from "./types";

/**
 * 权限模型 v2（strict default-deny，RFC-2 F4.1/F6.1，TASK-116）。
 *
 * 设计取舍：宿主**不猜**工具属于哪个权限类别。应用在
 * `server.toolPermissions` 里显式声明「工具名 → 所需权限」，宿主只做集合判定。
 * 这样宿主零领域语义，也不存在「工具名启发式归类」这种脆弱实现。
 *
 * strict default-deny 规则（F4.1 阶梯，v1 的「未声明 permissions = 平台内置放行」
 * 分支已移除——判定源不再是 manifest 声明，而是**用户授权**）：
 *   - 判定源 = 调用方传入的 grants 视图（宿主装配面经 `resolveGrantsView` 从
 *     apps-state 权威字段取得，F6.1；本模块是 L0 纯函数，**不读宿主存储**）；
 *   - trust 豁免（platform-seed / dev-workspace / dev-link 凭通道身份豁免剥离，
 *     third-party 一律按 grants）在**宿主装配面**裁决（`getTrustExemption`），
 *     豁免通道由调用方整体跳过过滤——本函数不做通道推断（F4.5：信任来自通道
 *     不来自字段，L0 无从证明通道身份）；
 *   - 未在 toolPermissions 映射的工具 → `policy-missing`（default deny）；
 *   - 已映射但所需权限不在 grants → `permission-not-granted`；
 *   - grants.fullAccess = 全权通配（一切权限要求放行）。
 *
 * 拒绝原因对齐 `ExecutionRejectionCode` 七值枚举（F4.2：禁止自由文本替代）。
 */

/** 权限的中文展示名（安装确认 UI 使用，避免 UI 侧硬编码文案） */
export const APP_PERMISSION_LABELS: Record<AppPermission, string> = {
  "datasources.read": "读取数据源（查询结果进入模型上下文）",
  "workspace.read": "读取会话工作区（只读文件列表/产物查看，无副作用）",
  "workspace.write": "写入会话工作区（创建/修改文件）",
  "shell.execute": "在工作区执行 shell 命令",
  "network.outbound": "发起外部网络请求",
  "mcp.access": "访问已配置的 MCP 服务",
  "mcp.tools": "消费 MCP 工具面（已启用 MCP 工具挂载进轮次）",
  "app.storage": "持久化应用私有数据（平台存储区 data/apps/<appId>/）",
};

/** 权限展示名兜底（第三方声明了平台未知权限时不至于渲染空串） */
export function describeAppPermission(permission: string): string {
  return (
    APP_PERMISSION_LABELS[permission as AppPermission] ?? `未知权限：${permission}`
  );
}

/**
 * 单工具剥离记录（F4.2 结构化原因；reason 是七值枚举的子集词汇——
 * 刻意内联类型不新增契约类型名，词汇同一性由 Extract 自 L0 冻结枚举保证）。
 */
export interface PermissionFilterResult<T> {
  /** 放行的工具 */
  tools: Record<string, T>;
  /** 被剥离的工具名 → 结构化原因（reason ∈ ExecutionRejectionCode 七值枚举） */
  stripped: Record<
    string,
    {
      reason: Extract<
        ExecutionRejectionCode,
        "policy-missing" | "permission-not-granted"
      >;
      /** 人读补充（遥测/审计用；不得替代 reason 枚举，F4.2 纪律） */
      detail: string;
    }
  >;
}

/**
 * 按用户授权（grants）过滤应用工具集（宿主装配面在工具装配处调用）。
 *
 * @param input.appId  应用 id（透传语义；本纯函数不参与判定）
 * @param input.grants  宿主装配面取得的 grants 视图（`resolveGrantsView` 产物；
 *   fullAccess=true = 全权通配；grantedPermissions=[] = 全剥，D1 fail-closed）
 * @param input.toolPermissions  应用声明的「工具名 → 所需权限」映射
 * @param input.tools  应用返回的工具集
 */
export function filterToolsByPermission<T>(input: {
  appId: string;
  grants: { fullAccess: boolean; grantedPermissions: readonly string[] };
  toolPermissions?: Record<string, AppPermission>;
  tools: Record<string, T>;
}): PermissionFilterResult<T> {
  const { appId, grants, toolPermissions, tools } = input;
  const declared = toolPermissions ?? {};
  const granted = grants.fullAccess
    ? null // 通配：一切权限要求放行（无需集合判定）
    : new Set<string>(grants.grantedPermissions);
  const allowed: Record<string, T> = {};
  const stripped: PermissionFilterResult<T>["stripped"] = {};

  for (const [name, tool] of Object.entries(tools)) {
    const required = declared[name];
    if (!required) {
      stripped[name] = {
        reason: "policy-missing",
        detail:
          "未在 server.toolPermissions 中声明所需权限（strict default-deny）",
      };
      continue;
    }
    if (granted !== null && !granted.has(required)) {
      stripped[name] = {
        reason: "permission-not-granted",
        detail: `所需权限 ${required} 不在用户授权集（grants）内`,
      };
      continue;
    }
    allowed[name] = tool;
  }
  void appId; // 仅透传语义；判定不消费（防未来误用，保持 L0 无通道推断）
  return { tools: allowed, stripped };
}

/** 计算「包声明但未被确认」的权限差集（安装握手用） */
export function diffUnacknowledgedPermissions(
  declared: readonly string[] | undefined,
  acknowledged: readonly string[] | undefined
): AppPermission[] {
  if (!declared || declared.length === 0) return [];
  const ack = new Set(acknowledged ?? []);
  return declared.filter((p) => !ack.has(p)) as AppPermission[];
}
