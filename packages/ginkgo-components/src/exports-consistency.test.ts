/**
 * 发布出口三方一致性守卫（P3）：
 * src/ui 源文件 ↔ package.json exports ↔ publishConfig.exports ↔ tsup entry。
 *
 * 背景：宿主与应用包一律直连本包子路径出口，任一登记缺失 = 消费者 import
 * 不到（源码态能跑、发布态崩，属最难察觉的断供）。本测试把三方人工核对
 * 变成可执行回归：新组件落盘而未登记出口，或登记了出口而未进构建清单，
 * 都会在 CI 直接失败。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import pkg from "../package.json";

// vmThreads 下 import.meta.url 非 file 协议，不能用 URL 定位；兼容
// 「仓库根跑全量」与「包目录内跑 pnpm test」两种 cwd。
const pkgRoot = process.cwd().endsWith("ginkgo-components")
  ? process.cwd()
  : join(process.cwd(), "packages", "ginkgo-components");

const uiSources = readdirSync(join(pkgRoot, "src", "ui"))
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
  .map((f) => f.replace(/\.tsx$/, ""));

// exports 里除包根与样式（CSS 原样发布，不经 tsup）外的子路径出口
const exportSubpaths = (o: Record<string, unknown>) =>
  Object.keys(o).filter((k) => k !== "." && !k.startsWith("./styles/"));

const exportsKeys = exportSubpaths(pkg.exports);
const publishKeys = exportSubpaths(pkg.publishConfig.exports);
// tsup entry 键用静态解析提取——不在测试里 import tsup.config（CI 的 vitest
// 模块互操作会把 tsup 的传递依赖 tinyexec 拖进来报 ESM/CJS 炸，0.2.0 CI 实测）。
// 配置内 entry 键统一呈 `"key": "./src/…"` 形态，正则足以可靠提取。
const configSrc = readFileSync(join(pkgRoot, "tsup.config.ts"), "utf8");
const entryKeys = [...configSrc.matchAll(/"([a-zA-Z0-9/_-]+)":\s*"\.\/src\//g)].map((m) => m[1]);

// "./ui/button" ↔ tsup entry key "ui/button"；包根 "." ↔ "index"
const subpathToEntry = (k: string) => (k === "." ? "index" : k.slice(2));

describe("发布出口三方一致性", () => {
  it("src/ui 每个组件都在 exports 登记", () => {
    for (const name of uiSources) {
      expect(exportsKeys, `./ui/${name} 缺 exports 登记`).toContain(`./ui/${name}`);
    }
  });

  it("exports 每个子路径都有 publishConfig.exports 发布出口", () => {
    for (const key of exportsKeys) {
      expect(publishKeys, `${key} 缺 publishConfig.exports 登记`).toContain(key);
    }
  });

  it("publishConfig.exports 与 tsup entry 一一对应", () => {
    for (const key of publishKeys) {
      expect(entryKeys, `${key} 缺 tsup entry（发布产物构建不出）`).toContain(
        subpathToEntry(key)
      );
    }
    for (const entry of entryKeys) {
      const sub = entry === "index" ? "." : `./${entry}`;
      expect(
        [...publishKeys, "."],
        `tsup entry ${entry} 无对应 publishConfig.exports`
      ).toContain(sub);
    }
  });

  it("tsup external 以 @ginkgolab/* 为前缀保留依赖（路线 B：依赖链已发布，不内联）", () => {
    // 曾因写成 /^@ginkgo\//（少一个 lab）导致 app-sdk 被内联进 dist——钉死该修复：
    // 配置里必须存在 /^@ginkgolab\// 正则（全部工作区依赖经它兜住，源文本字面量
    // 含 ^@ginkgolab\ 段）
    expect(configSrc).toMatch(/\^@ginkgolab\\/);
  });
});
