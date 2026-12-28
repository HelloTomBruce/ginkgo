import {
  type AppHealthCheckContext,
  type AppHealthCheckResult,
  type AppPackageDefinition,
} from "@ginkgolab/app-sdk";
import { getConfigDir } from "@/lib/storagePaths";
import { resolveRuntimeServer } from "./runtimeServers";
import { getPlatformCapabilityProbes } from "./platformCapabilityProbes";
import { previewToolGateDegradation } from "./permissionGate";

/**
 * 应用能力协商与健康自检调度。
 *
 * **宿主零领域语义**是本模块的设计红线：
 *   - 平台自供能力（`PLATFORM_PROVIDED_CAPABILITIES`）经「能力探测注册表」
 *     （`platformCapabilityProbes.ts`）逐项取证——沙箱族校验存储根可用性，
 *     其余随宿主发布自证；
 *   - 其余能力（外部 CLI/服务，如 diagram 的 python3/sharp、zentao_cli）宿主
 *     **不做任何猜测**——不持有「能力 → 命令」映射表，也不内置修复指引，
 *     一律委托应用声明的 `server.healthCheck`；无 healthCheck 时降级为
 *     `unverified:<cap>` 并提示应用补探测。
 *
 * 历史实现曾在宿主里写死「设计类 / 禅道类 CLI 能力 → 可执行命令」的映射与
 * 中文修复文案，属于把应用领域知识塞进平台层（见实施文档 §1.2 R4）。
 * 本文件与探测注册表保持零外部命令引用——CI 守卫会扫描这两份文件。
 */

/** 健康检查结果缓存时长：避免每次 GET /api/apps 都重新探测外部命令 */
const HEALTH_CACHE_TTL_MS = 30_000;

interface CacheEntry {
  at: number;
  result: AppHealthCheckResult;
}

const cache = new Map<string, CacheEntry>();

/** 测试专用：清空健康检查缓存 */
export function clearHealthCheckCache(): void {
  cache.clear();
}

/**
 * 对单个应用执行健康检查。
 *
 * 证据合并策略（不是二选一的优先级）：
 *   - 平台自供能力**恒**按探测注册表逐项取证——应用声明了 `server.healthCheck`
 *     也不短路这条证据链（否则「声明 healthCheck 的应用」恰好失去存储根探测，
 *     恰恰是平台能力声明最多的那个应用）；
 *   - 应用 `server.healthCheck` 并行运行，负责平台判不了的外部能力（python3/
 *     sharp、外部 CLI 等）：探针全过时应用结果**原样生效**（应用知道自己缺什么）；
 *     探针失败时两路证据合并为 degraded（missingCapabilities 去重并集）；
 *   - 声明了注册表外能力且**无** healthCheck → 降级为 `unverified:<cap>` 并提示
 *     应用补探测（宿主编不出、也不该编安装命令）。
 */
export async function checkAppHealth(
  app: AppPackageDefinition
): Promise<AppHealthCheckResult> {
  const appId = app.manifest.id;

  const cached = cache.get(appId);
  if (cached && Date.now() - cached.at < HEALTH_CACHE_TTL_MS) {
    return cached.result;
  }

  const result = await computeHealth(app);
  // 工具装配降级透出（TASK-116，不只 console）：strict default-deny 下
  // third-party 应用的 grants 未覆盖 toolPermissions 映射 → 运行时装配将剥离。
  // 证据与装配执法同一判定源（trust 标注 + grants 权威），经既有 degraded
  // 展示通道（应用中心徽标 + 自愈指引面板）到达 UI，本文件零判定逻辑。
  const gate = await previewToolGateDegradation(app);
  const merged: AppHealthCheckResult = gate.degraded
    ? {
        healthy: false,
        status: "degraded",
        missingCapabilities: [
          ...new Set([
            ...(gate.missingPermissions.map((p) => `grants:${p}`)),
            ...(result.missingCapabilities ?? []),
          ]),
        ],
        remediationGuide:
          [gate.message, result.remediationGuide].filter(Boolean).join("；") ||
          undefined,
        message: [gate.message, result.message].filter(Boolean).join("；"),
      }
    : result;
  cache.set(appId, { at: Date.now(), result: merged });
  return merged;
}

async function computeHealth(
  app: AppPackageDefinition
): Promise<AppHealthCheckResult> {
  const appId = app.manifest.id;
  const required = app.server.requiredCapabilities ?? [];
  const probes = getPlatformCapabilityProbes();

  const probed = required.filter((cap) => cap in probes);
  // 注册表外 = 平台不提供且无法进程内验证（外部 CLI/服务类）
  const unverifiable = required.filter((cap) => !(cap in probes));

  const healthCheck =
    resolveRuntimeServer(appId)?.healthCheck ?? app.server.healthCheck;

  // 1. 无应用探测且存在无法进程内验证的能力 → 引导应用补 healthCheck
  if (typeof healthCheck !== "function" && unverifiable.length > 0) {
    return {
      healthy: false,
      status: "degraded",
      missingCapabilities: unverifiable.map((cap) => `unverified:${cap}`),
      remediationGuide:
        "该应用声明了平台未内置提供的能力，但未实现 server.healthCheck —— " +
        "请在应用的服务端入口实现健康检查，返回缺失项与修复指引",
      message: `应用 [${appId}] 的外部依赖无法由平台判定（${unverifiable.join(
        ", "
      )}）`,
    };
  }

  // 2. 平台自供能力恒逐项取证（探测器自身异常按不就绪计，不抛给列表接口）
  const probeVerdictsPromise = Promise.all(
    probed.map(async (cap) => {
      try {
        return { cap, ...(await probes[cap]()) };
      } catch (err: unknown) {
        return {
          cap,
          ok: false,
          detail: `探测执行异常: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    })
  );

  // 3. 应用自治探测（若有）：异常收敛为 degraded，不把异常抛给列表接口
  const appHealthPromise: Promise<AppHealthCheckResult | null> = (async () => {
    if (typeof healthCheck !== "function") return null;
    const ctx: AppHealthCheckContext = {
      configDir: getConfigDir(),
      env: process.env,
    };
    try {
      return await healthCheck(ctx);
    } catch (err: unknown) {
      return {
        healthy: false,
        status: "degraded",
        message: `健康检查执行异常: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  })();

  const [verdicts, appHealth] = await Promise.all([
    probeVerdictsPromise,
    appHealthPromise,
  ]);

  const failed = verdicts.filter((v) => !v.ok);

  // 4. 无应用探测：平台证据链单独裁决
  if (appHealth === null) {
    if (failed.length > 0) {
      return {
        healthy: false,
        status: "degraded",
        missingCapabilities: failed.map((v) => v.cap),
        remediationGuide: failed
          .map((v) => `${v.cap}: ${v.detail ?? "不可用"}`)
          .join("；"),
        message: `应用 [${appId}] 的平台能力探测未通过（${failed
          .map((v) => v.cap)
          .join(", ")}）`,
      };
    }
    return {
      healthy: true,
      status: "ready",
      message: "平台能力已就绪",
    };
  }

  // 5. 有应用探测：探针失败时两路证据合并（平台证据在前，应用结果原样并入）；
  //    探针全过 → 应用结果原样生效（保持「应用知道自己缺什么」的既有契约）
  if (failed.length > 0) {
    const missing = [
      ...new Set([
        ...failed.map((v) => v.cap),
        ...(appHealth.missingCapabilities ?? []),
      ]),
    ];
    const guideParts = [
      ...failed.map((v) => `${v.cap}: ${v.detail ?? "不可用"}`),
      ...(appHealth.remediationGuide ? [appHealth.remediationGuide] : []),
    ];
    return {
      healthy: false,
      status: "degraded",
      missingCapabilities: missing,
      remediationGuide:
        guideParts.length > 0 ? guideParts.join("；") : undefined,
      message: [
        `应用 [${appId}] 的平台能力探测未通过（${failed
          .map((v) => v.cap)
          .join(", ")}）`,
        ...(appHealth.message ? [appHealth.message] : []),
      ].join("；"),
    };
  }

  return appHealth;
}
