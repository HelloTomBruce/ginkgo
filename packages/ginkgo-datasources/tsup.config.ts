import { defineConfig } from "tsup";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 发布构建：external 保留全部依赖（路线 B：依赖链已发布，不再内联），
 * 仅编译本包源码。开发期仍由消费方直接吃 `src`（见 package.json exports）。
 */
const external = [
    "@clickhouse/client",
    "@duckdb/node-api",
    "ai",
    "exceljs",
    "mysql2",
    "pg",
    "@ginkgolab/app-sdk",
    /^@ginkgo\//,
];

/**
 * 发布产物修正：esbuild 不认识较新的内置模块 `node:sqlite`，会把静态
 * `import ... from "node:sqlite"` 改写成裸 `"sqlite"`，消费方运行时报
 * `Cannot find package 'sqlite'`。
 *
 * 为什么必须在这里修而不是改源码：
 *   - `createRequire` / 拼接 specifier 会让 Next 的编译期分析报
 *     `Unsupported external type Url for commonjs reference`（仓库内构建是源码直编）；
 *   - 源码保持标准静态 import，两条构建链各走各的。
 *
 * 多入口版（Phase 3）：splitting 开启后 sqlite 方言可能落进任意共享 chunk
 * （曾因只补 dist/index.js，chunk 里的裸 specifier 漏网、消费方载入即崩——
 * pkg:smoke 拦截），故扫描 dist 全部 ESM 产物逐个替换。
 *
 * 与"静默字符串替换"的区别：一个可替换目标都找不到就**抛错**，不会悄悄
 * 产出坏包（esbuild 行为修正后应删除本函数并重新验证）。
 */
async function fixNodeSqliteSpecifier(): Promise<void> {
  const distDir = path.resolve("dist");
  let patched = 0;
  for (const file of await fs.readdir(distDir)) {
    if (!file.endsWith(".js")) continue;
    const target = path.join(distDir, file);
    const content = await fs.readFile(target, "utf-8");
    if (!content.includes('from "sqlite"')) continue;
    await fs.writeFile(
      target,
      content.replaceAll('from "sqlite"', 'from "node:sqlite"'),
      "utf-8"
    );
    patched++;
  }
  if (patched === 0) {
    throw new Error(
      '[tsup] 未在任何产物中找到 `from "sqlite"`——esbuild 行为可能已修正，' +
        "请删除 fixNodeSqliteSpecifier 并重新验证消费方导入（预期产物含 node:sqlite）"
    );
  }
}

const shared = {
  format: ["esm" as const],
  dts: true,
  // 多入口共享代码分割：避免同一批依赖被内联进每个入口
  splitting: true,
  target: "node22",
  platform: "node" as const,
  external,
  // 只对含 sqlite 方言的入口生效；其它入口无副作用（找不到模式即报错，见函数注释）
  onSuccess: fixNodeSqliteSpecifier,
};

export default defineConfig([
  {
    ...shared,
    entry: {"index": "./src/index.ts", "adapters/ai": "./src/adapters/ai.ts", "schema/card": "./src/schema/card.ts", "schema/store": "./src/schema/store.ts", "sqlGuard": "./src/connectors/db/sqlGuard.ts", "parseToolResult": "./src/parseToolResult.ts", "gateway": "./src/gateway/queryGateway.ts", "gateway/policy": "./src/gateway/policy.ts", "gateway/executor": "./src/gateway/executor.ts", "session/index": "./src/session/index.ts", "certified": "./src/certified/certifiedStore.ts", "crossSource": "./src/crossSource.ts", "queryRows": "./src/queryRows.ts", "distinctValues": "./src/distinctValues.ts", "http/datasourcesHttp": "./src/http/datasourcesHttp.ts"},
  },
]);
