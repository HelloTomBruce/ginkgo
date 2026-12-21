import { defineConfig } from "tsup";

/**
 * 发布构建：契约/能力依赖 external（app-sdk 单实例约束 + sandbox/web/diagram
 * 随消费方闭包解析），**唯一例外是 @ginkgolab/browser 内联**——browser 当前为
 * 私有包（无发布管线），包装层很轻；其重依赖 dsh-browser-view 保持 external，
 * 由运行时闭包（HEAVY_DEP_ALLOWLIST）供给。browser 转公开发布后，把它移回
 * external + dependencies，删除本文件的 noExternal。
 */
const external = [
  "@ginkgolab/app-sdk",
  "@ginkgolab/sandbox",
  "@ginkgolab/web",
  "@ginkgolab/diagram",
  "ai",
  "zod",
  "dsh-browser-view",
];

const shared = {
  format: ["esm" as const],
  dts: true,
  splitting: true,
  target: "node22",
  platform: "node" as const,
  external,
  noExternal: ["@ginkgolab/browser"],
};

export default defineConfig([
  {
    ...shared,
    entry: { index: "./src/index.ts" },
  },
]);
