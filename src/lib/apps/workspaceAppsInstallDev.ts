import analyticsInstall from "@ginkgolab/app-analytics/install";
import generalInstall from "@ginkgolab/app-general/install";
import designInstall from "@ginkgolab/app-design/install";
import pptInstall from "@ginkgolab/app-ppt/install";
import videoInstall from "@ginkgolab/app-video/install";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/** dev 源码通道是否激活（生产安装态恒为 false；与 client 面同一判定） */
export function isDevWorkspaceSource(): boolean {
  return process.env.NODE_ENV !== "production";
}

/**
 * dev 源码通道的 **server 富化面**（bootstrap 服务端专属）。
 *
 * install 子路径出口（@ginkgolab/app-x/install）携带全量 server 契约
 * （getTools/dispatchAction/healthCheck 随定义自带，Phase 1/2 让五应用齐备），
 * 但其 import 链会拖进 datasources/duckdb 等服务端依赖图——**绝不可进入任何
 * client 可达模块**（曾因 index+install 双导入同文件把 pg/duckdb 拖进浏览器
 * bundle，next build 即失败）。本文件只被 bootstrap.ts（服务端启动引导）
 * import，bootstrap 把 install 的 server 合并进注册表里已注册的 index 定义
 * （client 保留 workspace 完整插槽组件），runtimeServers 因此得以透传。
 */
const WORKSPACE_INSTALL_DEV_APPS: Record<string, AppPackageDefinition> = {
  "@ginkgolab/app-analytics": analyticsInstall,
  "@ginkgolab/app-general": generalInstall,
  "@ginkgolab/app-design": designInstall,
  "@ginkgolab/app-ppt": pptInstall,
  "@ginkgolab/app-video": videoInstall,
};

/**
 * 按 package 名解析 dev install 定义（server 富化来源）。
 * 与 resolveWorkspaceDevApp 同款命中条件与漂移防御。
 */
export function resolveWorkspaceInstallDevApp(entry: {
  package?: string;
  id: string;
}): AppPackageDefinition | undefined {
  if (!isDevWorkspaceSource()) return undefined;
  if (!entry.package?.startsWith("@ginkgolab/")) return undefined;
  const def = WORKSPACE_INSTALL_DEV_APPS[entry.package];
  if (def && def.manifest.id !== entry.id) return undefined;
  return def;
}
