import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { CREATE_APP_TOKENS } from "../../packages/ginkgo-cli/lib/create-app.mjs";

/**
 * CLI 应用模板分发守卫（docs/cli-create-app-plan.md §3.2）。
 *
 * `ginkgo create` 的分发母版是 `packages/ginkgo-cli/templates/app/`，
 * 单一事实来源是 `packages/ginkgo-app-build/template/`（与构建契约同包）。
 * 二者由 scripts/assemble-cli.mjs 步骤 13 全量覆盖同步——本守卫拦住
 * 「改了源忘记 assemble / 手改分发副本」的漂移：
 *   1. 两棵树的相对文件集合必须一致；
 *   2. 同名文件内容必须逐字节一致；
 *   3. 分发副本必须保留 token 占位符（create 运行时盖章的输入面）；
 *   4. 模板占位符必须落在 ginkgo create 的已知 token 词汇内
 *      （新增占位符必须先在 CLI create-app.mjs 的 token 表登记）。
 *
 * 失败时的修法：只改 packages/ginkgo-app-build/template，然后
 * `pnpm cli:assemble`（或按 assemble 步骤 13 同款 copy）重新同步。
 */

const TEMPLATE_SRC = path.resolve(
  __dirname,
  "../../packages/ginkgo-app-build/template"
);
const TEMPLATE_DIST = path.resolve(
  __dirname,
  "../../packages/ginkgo-cli/templates/app"
);

/** 非占位符的平台运行时全局（模板合法内容，create 的检出豁免同源） */
const NON_PLACEHOLDER_GLOBALS = ["__GINKGO_PLUGIN__", "__GINKGO_RUNTIME__"];

// token 白名单 = create-app.mjs 的 CREATE_APP_TOKENS（单一来源，直接 import）

async function collectFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) files.push(path.relative(root, abs));
    }
  };
  await walk(root);
  return files.sort();
}

describe("CLI 应用模板分发守卫（templates/app ↔ app-build/template）", () => {
  it("两棵树的相对文件集合一致（含 dotfile）", async () => {
    const [srcFiles, distFiles] = await Promise.all([
      collectFiles(TEMPLATE_SRC),
      collectFiles(TEMPLATE_DIST),
    ]);
    expect(
      distFiles,
      `分发副本文件集合与源不一致——请重新同步（pnpm cli:assemble）。` +
        `源独有: ${srcFiles.filter((f) => !distFiles.includes(f)).join(", ") || "无"}；` +
        `副本独有: ${distFiles.filter((f) => !srcFiles.includes(f)).join(", ") || "无"}`
    ).toEqual(srcFiles);
  });

  it("同名文件内容逐字节一致", async () => {
    const srcFiles = await collectFiles(TEMPLATE_SRC);
    const distFiles = await collectFiles(TEMPLATE_DIST);
    const shared = srcFiles.filter((f) => distFiles.includes(f));
    expect(shared.length).toBeGreaterThan(0);
    for (const rel of shared) {
      const [srcContent, distContent] = await Promise.all([
        fs.readFile(path.join(TEMPLATE_SRC, rel), "utf-8"),
        fs.readFile(path.join(TEMPLATE_DIST, rel), "utf-8"),
      ]);
      expect(
        distContent,
        `${rel} 内容漂移——分发副本禁止手改，请从源重新同步`
      ).toBe(srcContent);
    }
  });

  it("分发副本保留 token 占位符（create 盖章输入面）", async () => {
    const manifest = await fs.readFile(
      path.join(TEMPLATE_DIST, "src", "manifestMeta.ts"),
      "utf-8"
    );
    expect(manifest).toContain('"__APP_ID__"');
    expect(manifest).toContain('"__PLATFORM_RANGE__"');
    expect(manifest).toContain("clientAbi: __CLIENT_ABI__");
    const pkg = await fs.readFile(
      path.join(TEMPLATE_DIST, "package.json"),
      "utf-8"
    );
    expect(pkg).toContain('"__PACKAGE_NAME__"');
    expect(pkg).toContain("^__GINKGO_VERSION__");
  });

  it("模板占位符均在已知 token 词汇内（新增占位符需先登记）", async () => {
    const files = await collectFiles(TEMPLATE_DIST);
    const unknown = new Set<string>();
    for (const rel of files) {
      const content = await fs.readFile(
        path.join(TEMPLATE_DIST, rel),
        "utf-8"
      );
      for (const match of content.match(/__[A-Z][A-Z0-9_]*__/g) ?? []) {
        if (
          !CREATE_APP_TOKENS.includes(match) &&
          !NON_PLACEHOLDER_GLOBALS.includes(match)
        ) {
          unknown.add(match);
        }
      }
    }
    expect(
      [...unknown],
      `模板出现未登记的占位符（${[...unknown].join(", ")}）——` +
        `请先在 packages/ginkgo-cli/lib/create-app.mjs 的 CREATE_APP_TOKENS 登记`
    ).toEqual([]);
  });
});
