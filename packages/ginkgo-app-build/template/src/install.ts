import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { appManifest } from "./manifestMeta";
import { appClientData } from "./clientContract";
import { appServer } from "./server";

/**
 * npm 安装根出口（package.json publishConfig.exports["."] → dist/install.js）。
 *
 * 宿主从 plugins 目录 resolve 裸包名加载本定义：
 * - manifest + 纯数据 client 契约 + 全量 server 契约随定义自带；
 * - 带组件引用的客户端插槽由 manifest.clientEntry 的 IIFE 在浏览器合并。
 */
const appPackage: AppPackageDefinition = defineApp({
  manifest: appManifest,
  client: appClientData,
  server: appServer,
});

export default appPackage;
export * from "./manifestMeta";
export * from "./clientContract";
