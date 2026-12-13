import fs from "node:fs/promises";
import { getGinkgoHomeDir } from "@/lib/storagePaths";

/**
 * 平台能力探测注册表（宿主内聚，零领域语义）。
 *
 * 「requiredCapabilities 声明无闭环」旧债的证据来源（roadmap §0 能力协商闭环）：
 * 平台自供能力（PLATFORM_PROVIDED_CAPABILITIES）逐项登记探测器，健康协商时
 * 按应用声明逐项取证；探测失败 → degraded + missingCapabilities 带证据下发。
 *
 * **红线（与 capabilityNegotiator 一致，架构守卫覆盖本文件）**：
 *   - 探测器只做进程内 / fs 元数据检查，**禁止执行外部命令、禁止 spawn**；
 *   - 需要外部运行时的能力（diagram 的 python3/sharp、zentao_cli 等）**不进本表**，
 *     由消费应用在自己的 `server.healthCheck` 里探测（见 ginkgo-diagram/src/health.ts
 *     的设计注释）——宿主编不出、也不该编安装命令。
 *
 * 探测分两档：
 *   - **真实探测**：沙箱族校验存储根可访问性（env 变量配错时这是真实证据）；
 *   - **自证档**：能力实现随宿主进程发布（L2 包是 workspace 依赖，解析失败宿主
 *     本身无法构建），探测器恒真并保留占位——为未来「可缺省安装的能力包」预留
 *     证据位，新增真实探测器时直接替换。
 */

export interface CapabilityProbeResult {
  ok: boolean;
  /** 探测细节（诊断用）：就绪方式说明或不就绪时的修复建议 */
  detail?: string;
  /**
   * 是否为**真实探测**。
   * - `true`：真的取证过（可读性/存在性等）；
   * - `false`/缺省：自证档（能力随宿主发布，进程内恒真）——UI 应显示"未验证"而不是"就绪"，
   *   避免把"名字存在"当成"能力可用"。
   */
  verified?: boolean;
}

export type CapabilityProbe =
  | (() => CapabilityProbeResult)
  | (() => Promise<CapabilityProbeResult>);

/** 自证档：能力随宿主进程发布，进程内恒真——**但不是探测证据**（verified: false） */
function alwaysAvailable(capabilityId: string): CapabilityProbe {
  return () => ({
    ok: true,
    verified: false,
    detail: `随宿主发布（${capabilityId}），未做真实探测`,
  });
}

/**
 * 真实探测：存储根可访问性（沙箱族 workspace_sandbox/filesystem/bash 的地基）。
 * 不存在 ≠ 失败（首次运行按需创建）；存在但不可读才是真问题。
 */
const probeStorageRoot: CapabilityProbe = async () => {
  const root = getGinkgoHomeDir();
  try {
    await fs.access(root, fs.constants.R_OK);
    return { ok: true, verified: true, detail: `存储根可访问：${root}` };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, verified: true, detail: "存储根尚未创建（首次运行时按需创建）" };
    }
    return {
      ok: false,
      verified: true,
      detail: `存储根不可访问（${root}）：${err instanceof Error ? err.message : String(err)}`,
    };
  }
};

/**
 * 平台能力 → 探测器映射。
 * 键集合必须与 app-sdk 的 PLATFORM_PROVIDED_CAPABILITIES 完全一致
 * （capabilityNegotiator.test.ts 有防漂移断言）。
 */
export const PLATFORM_CAPABILITY_PROBES: Record<string, CapabilityProbe> = {
  workspace_sandbox: probeStorageRoot,
  filesystem: probeStorageRoot,
  bash: probeStorageRoot,
  browser: alwaysAvailable("browser"),
  sql_query: alwaysAvailable("sql_query"),
  duckdb: alwaysAvailable("duckdb"),
  chart_spec: alwaysAvailable("chart_spec"),
  methodology: alwaysAvailable("methodology"),
};

/** 测试专用：注入/重置探测器（模拟探测失败等场景） */
let probesOverrideForTesting: Record<string, CapabilityProbe> | null = null;

export function setPlatformCapabilityProbesForTesting(
  probes: Record<string, CapabilityProbe> | null
): void {
  probesOverrideForTesting = probes;
}

/** 健康协商取表入口（测试注入优先） */
export function getPlatformCapabilityProbes(): Record<string, CapabilityProbe> {
  return probesOverrideForTesting ?? PLATFORM_CAPABILITY_PROBES;
}
