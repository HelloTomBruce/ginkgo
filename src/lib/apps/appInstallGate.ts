import { NextResponse } from "next/server";

/**
 * 应用安装/更新的共享闸门（高危能力的独立门禁，架构守卫强制断言）。
 *
 * 为什么单独一道闸：全局 `GINKGO_API_AUTH_TOKEN` 默认不配置（本地单机形态），
 * 而安装/更新的爆炸半径（主机被接管：取 npm tarball 落地 + 模块求值 =
 * 任意代码执行）远高于其它 `/api` 写入，不能共用同一把默认闸门。
 *
 * 三重闸门（缺一不可）：
 *   1. `GINKGO_ALLOW_APP_INSTALL=1` 显式开启，默认关闭；
 *   2. 配置 `GINKGO_APP_INSTALL_TOKEN` 时必须匹配 `x-ginkgo-install-token`；
 *   3. spec 白名单校验（在 packageManager.validatePackageSpec / updatePackage）。
 */
export const APP_INSTALL_DISABLED_MESSAGE =
  "应用安装/更新功能未开启。这是高危能力（会执行安装包中的代码）：如需启用，请设置环境变量 GINKGO_ALLOW_APP_INSTALL=1，" +
  "并建议同时设置 GINKGO_APP_INSTALL_TOKEN 作为该接口的独立令牌。";

export type AppInstallGateResult =
  | { ok: true; tokenUnset: boolean }
  | { ok: false; response: NextResponse };

export function assertAppInstallGate(req: Request): AppInstallGateResult {
  // 1. 能力开关（默认关闭）
  if (process.env.GINKGO_ALLOW_APP_INSTALL !== "1") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: APP_INSTALL_DISABLED_MESSAGE },
        { status: 403 }
      ),
    };
  }
  // 2. 独立令牌
  const expected = process.env.GINKGO_APP_INSTALL_TOKEN?.trim();
  if (!expected) return { ok: true, tokenUnset: true };
  const provided = req.headers.get("x-ginkgo-install-token");
  if (provided !== expected) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "安装令牌无效（x-ginkgo-install-token 与 GINKGO_APP_INSTALL_TOKEN 不匹配）" },
        { status: 401 }
      ),
    };
  }
  return { ok: true, tokenUnset: false };
}
