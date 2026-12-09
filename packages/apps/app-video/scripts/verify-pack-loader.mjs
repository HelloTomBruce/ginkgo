// verify-pack 的模块重定向 loader：dist/install.js 依赖的 `@ginkgolab/*`
// workspace 包在开发态 main 指向 TS 源码（裸 Node 不能加载），构建产物存在时
// 重定向到各自 dist/index.js。npm 真实安装链路（tarball + registry dist）由
// 仓级 smoke-published 覆盖，本 loader 只服务本地快速校验。
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// app-video/scripts → 仓库根（packages/apps/app-video/scripts 向上 4 级）
const repoRoot = path.resolve(
  fileURLToPath(new URL("../../../../", import.meta.url))
);

const WORKSPACE_DIST = {
  "@ginkgolab/app-sdk": "packages/ginkgo-app-sdk",
  "@ginkgolab/models": "packages/ginkgo-models",
  "@ginkgolab/harness-core": "packages/ginkgo-harness-core",
  "@ginkgolab/sandbox": "packages/ginkgo-sandbox",
};

export async function resolve(specifier, context, nextResolve) {
  const pkgDir = WORKSPACE_DIST[specifier];
  if (pkgDir) {
    const distIndex = path.join(repoRoot, pkgDir, "dist", "index.js");
    if (existsSync(distIndex)) {
      return { url: pathToFileURL(distIndex).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
