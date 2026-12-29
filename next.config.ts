import type { NextConfig } from "next";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  experimental: {
    agentUpgrade: "security",
  },
  cacheComponents: true,
  partialPrefetching: true,
  // /components 组件演示页仅 dev 暴露：只有 dev（next dev）把 dev.tsx 计入
  // pageExtensions，生产构建（含 cli:assemble 组装的 runtime）不生成该路由。
  // 判定即构建通道判定——next build 强制 NODE_ENV=production，next dev 为
  // development。页面侧另有 NODE_ENV → notFound() 守卫作纵深（见该页头注释）。
  pageExtensions:
    process.env.NODE_ENV === "development"
      ? ["tsx", "ts", "jsx", "js", "dev.tsx"]
      : ["tsx", "ts", "jsx", "js"],
  // DuckDB 原生 .node 插件不可打包进 Turbopack chunk，运行时 require
  serverExternalPackages: [
    "@duckdb/node-api",
    "@duckdb/node-bindings",
    "@clickhouse/client",
    "ioredis",
    "@modelcontextprotocol/sdk",
    "@ginkgolab/diagram",
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: [require.resolve("@tailwindcss/turbopack")],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
