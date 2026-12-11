import type { AppToolApprovalRule } from "@ginkgolab/app-sdk";

/**
 * 应用审批规则求值（宿主唯一实现）。
 *
 * 两种条件声明共存是为了跨形态一致（见 app-sdk `AppToolApprovalRule`）：
 * - `condition`：workspace 源码形态的函数谓词（不可序列化，投影/安装形态会丢）；
 * - `argsMatch`：可序列化的正则声明，安装（种子/npm）形态与客户端投影完整存活。
 * 两者并存时 `condition` 优先（更精确的表达能力保留在源码形态）。
 *
 * 降级纪律：条件求值异常一律「不拦截」并留一条告警——审批闸门不能因为
 * 应用声明写错而变成"每次调用都弹窗"或更糟的"整页崩掉"。
 */
export function matchesApprovalRule(
  rule: AppToolApprovalRule,
  toolName: string,
  args: Record<string, unknown> | undefined
): boolean {
  if (rule.toolName !== toolName && rule.toolName !== "*") return false;

  if (rule.condition && args) {
    try {
      return rule.condition(args);
    } catch (err: unknown) {
      warnOnce(rule, "condition", err);
      return false;
    }
  }

  if (rule.argsMatch) {
    const raw = args?.[rule.argsMatch.field];
    // 参数缺省 = 规则不适用（与原 `String(args.command || "")` 的语义一致）
    if (raw === undefined || raw === null) return false;
    // g / y 会带 lastIndex 状态，逐次求值下语义不确定——忽略它们
    const flags = (rule.argsMatch.flags ?? "").replace(/[gy]/g, "");
    try {
      return new RegExp(rule.argsMatch.pattern, flags).test(String(raw));
    } catch (err: unknown) {
      warnOnce(rule, "argsMatch", err);
      return false;
    }
  }

  return true;
}

const warned = new Set<string>();

function warnOnce(
  rule: AppToolApprovalRule,
  kind: "condition" | "argsMatch",
  err: unknown
): void {
  const key = `${kind}:${rule.toolName}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(
    `[approval] 审批规则 [${rule.toolName}] 的 ${kind} 求值失败，按不拦截降级:`,
    err instanceof Error ? err.message : err
  );
}

/** 测试用：清空告警去重表 */
export function resetApprovalRuleWarningsForTesting(): void {
  warned.clear();
}
