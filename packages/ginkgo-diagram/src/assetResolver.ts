/**
 * @ginkgolab/diagram - 跨环境资产路径定位
 *
 * 包运行时需要读取 `references/`、`assets/`、`scripts/`。三级定位（与实施方案 §6.1 一致）：
 *   1. `createRequire(import.meta.url).resolve("@ginkgolab/diagram/package.json")` ——
 *      npm 安装态与 Next standalone（配合宿主 `serverExternalPackages`）的可靠路径；
 *   2. 从 `import.meta.url` 向上找「同时含 references/ 与 scripts/」的最近目录 ——
 *      源码态（src/）与 tsup dist 态都能命中包根；同时探测
 *      `<ancestor>/packages/ginkgo-diagram` —— Next standalone / CLI runtime
 *      保留 monorepo 目录布局（包源码被 Turbopack 内联进 chunk，
 *      `import.meta.url` 在 `.next/server/chunks/`，只有沿祖先找
 *      `packages/ginkgo-diagram` 才能命中被 tracing 拷入的资产目录）；
 *   3. 环境变量 `GINKGO_DIAGRAM_ASSETS_DIR` —— 单测与特殊部署的显式覆盖。
 *
 * 结果按进程缓存；定位失败抛出带修复建议的明确错误。
 */

import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DiagramAssetRoot {
  /** 包根目录（含 package.json / references / assets / scripts） */
  root: string;
  /** 命中的定位策略（诊断用） */
  strategy: "package-json" | "import-meta-url" | "standalone-monorepo" | "env-override";
}

/** standalone / CLI runtime 保留的 monorepo 布局中本包的固定相对位置 */
const STANDALONE_PACKAGE_SUBPATH = path.join("packages", "ginkgo-diagram");

let cached: DiagramAssetRoot | null = null;

function looksLikePackageRoot(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "references")) &&
    fs.existsSync(path.join(dir, "scripts")) &&
    fs.existsSync(path.join(dir, "assets"))
  );
}

export function resolveDiagramAssetRoot(): DiagramAssetRoot {
  if (cached) return cached;

  const envDir = process.env.GINKGO_DIAGRAM_ASSETS_DIR;
  if (envDir) {
    if (looksLikePackageRoot(envDir)) {
      cached = { root: path.resolve(envDir), strategy: "env-override" };
      return cached;
    }
    throw new Error(
      `GINKGO_DIAGRAM_ASSETS_DIR 指向的目录 ${envDir} 缺少 references/、assets/ 或 scripts/，请检查部署产物`,
    );
  }

  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve("@ginkgolab/diagram/package.json");
    const root = path.dirname(packageJson);
    if (looksLikePackageRoot(root)) {
      cached = { root, strategy: "package-json" };
      return cached;
    }
  } catch {
    // 包未以 node_modules 形态可见（workspace 源码态 / 打包内联态），走下一级
  }

  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (looksLikePackageRoot(dir)) {
      cached = { root: dir, strategy: "import-meta-url" };
      return cached;
    }
    // Next standalone / CLI runtime：资产被 tracing 拷到 <root>/packages/ginkgo-diagram
    const standaloneCandidate = path.join(dir, STANDALONE_PACKAGE_SUBPATH);
    if (looksLikePackageRoot(standaloneCandidate)) {
      cached = { root: standaloneCandidate, strategy: "standalone-monorepo" };
      return cached;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    "无法定位 @ginkgolab/diagram 的资产目录（references/、assets/、scripts/）。" +
      "请确认包已随产物发布（npm files 含这三个目录），" +
      "或在宿主 next.config.ts 将 @ginkgolab/diagram 加入 serverExternalPackages，" +
      "或显式设置 GINKGO_DIAGRAM_ASSETS_DIR",
  );
}

/** references/ 白名单文件名（防止路径穿越与任意读取） */
export function listReferenceFiles(): string[] {
  const { root } = resolveDiagramAssetRoot();
  return fs
    .readdirSync(path.join(root, "references"))
    .filter((name) => /^[a-z0-9][a-z0-9-]*\.md$/.test(name))
    .sort();
}

export function readReferenceFile(fileName: string): string {
  const { root } = resolveDiagramAssetRoot();
  if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(fileName)) {
    throw new Error(`非法的 references 文件名：${fileName}`);
  }
  const fullPath = path.join(root, "references", fileName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`references/${fileName} 不存在；可用文件见 diagram_list_types 返回的 referenceFile 字段`);
  }
  return fs.readFileSync(fullPath, "utf8");
}

export function readTemplateMotion(): string {
  const { root } = resolveDiagramAssetRoot();
  return fs.readFileSync(path.join(root, "assets", "template-motion.html"), "utf8");
}

/** 测试用：清空进程内缓存（切换 env 覆盖后重定位） */
export function resetDiagramAssetRootCache(): void {
  cached = null;
}
