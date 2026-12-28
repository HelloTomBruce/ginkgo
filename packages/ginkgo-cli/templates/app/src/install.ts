import { defineApp, type AppPackageDefinition } from "@ginkgolab/app-sdk";
import { appManifest } from "./manifestMeta";
import { appClientData } from "./clientContract";
import { appServer } from "./server";

/**
 * npm 安装根出口（package.json publishConfig.exports["."] → dist/install.js）。
 *
 * 宿主从 plugins 目录 resolve 裸包名加载本定义：
 * - manifest（含 permissions 声明）+ 纯数据 client 契约 + 全量 server 契约
 *   （工具/动作策略/HTTP 路由随定义自带）随定义装配；
 * - 带组件引用的客户端插槽由 manifest.clientEntry 的 IIFE 在浏览器合并。
 *
 * defineApp 在装载期做 runtime 档校验（结构必填 + 未知词汇告警）——本模板
 * 已按「双面最小 conformance」声明齐全，改造时保持四声明成对纪律即可
 * （permissions / toolPermissions / actionPolicies / httpHandlers.policy）。
 */
const appPackage: AppPackageDefinition = defineApp({
  manifest: appManifest,
  client: appClientData,
  server: appServer,
});

export default appPackage;
export * from "./manifestMeta";
export * from "./clientContract";
