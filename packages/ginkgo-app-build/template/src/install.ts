import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { templateManifest } from "./manifestMeta";
import { templateClientData } from "./clientContract";
import { templateServer } from "./server";

/**
 * npm 安装根出口（package.json publishConfig.exports["."] → dist/install.mjs）。
 *
 * 宿主从 plugins 目录 resolve 裸包名加载本定义：
 * - manifest + 纯数据 client 契约 + 全量 server 契约随定义自带；
 * - 带组件引用的客户端插槽由 manifest.clientEntry 的 IIFE 在浏览器合并。
 */
const templateAppPackage: AppPackageDefinition = defineApp({
  manifest: templateManifest,
  client: templateClientData,
  server: templateServer,
});

export default templateAppPackage;
export * from "./manifestMeta";
export * from "./clientContract";
