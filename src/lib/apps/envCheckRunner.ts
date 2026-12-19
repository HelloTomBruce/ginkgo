import type { EnvCheckReport } from "@ginkgolab/app-sdk";
import { buildEnvCheckReport } from "@ginkgolab/app-sdk";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * 环境校验执行器（应用侧写探测逻辑、底座执行时机与守卫，**非阻断**）。
 *
 * 一次实现、三处消费：安装（finalize）、更新（appUpdater 步骤 7.5）、种子
 * 预装（seedInstaller）。执行时机由各消费方决定（staged 安装/更新在握手**后**
 * ——握手前不执行包代码是安全红线；mock 通道在握手前——定义已载入无信任
 * 边界）。超时/异常降级为 degraded 单项报告（不因探测自身失败而中断）。
 */

/** 安装期环境校验超时守卫：探测逻辑归应用，执行守卫归底座 */
const ENV_CHECK_TIMEOUT_MS = 30_000;

export async function runEnvironmentCheck(
  pkg: AppPackageDefinition,
  configDir: string,
  timeoutMs: number = ENV_CHECK_TIMEOUT_MS
): Promise<EnvCheckReport | undefined> {
  const probe = pkg.server.checkEnvironment;
  if (typeof probe !== "function") return undefined;
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const report = await Promise.race([
      probe({ configDir }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`环境校验超时（>${timeoutMs}ms，探测未在时限内返回）`)
            ),
          timeoutMs
        );
      }),
    ]);
    return {
      ...report,
      meta: { ...report.meta, durationMs: Date.now() - startedAt },
    };
  } catch (err: unknown) {
    console.warn(
      `[envCheck] 应用 [${pkg.manifest.id}] checkEnvironment 异常（降级为 degraded）:`,
      err instanceof Error ? err.message : String(err)
    );
    return buildEnvCheckReport([
      {
        id: "env-check",
        title: "环境校验执行",
        status: "degraded",
        required: false,
        detail: err instanceof Error ? err.message : String(err),
        remediationGuide: "安装后可经应用健康状态重试探测",
      },
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** required+missing 阻断项的人读摘要（envWarning） */
export function summarizeEnvBlockers(
  report: EnvCheckReport
): string | undefined {
  if (report.status !== "missing_deps") return undefined;
  const blockers = report.items.filter(
    (i) => i.status === "missing" && i.required
  );
  if (blockers.length === 0) return undefined;
  return blockers
    .map((i) => `${i.title}${i.remediationGuide ? `（${i.remediationGuide}）` : ""}`)
    .join("；");
}
