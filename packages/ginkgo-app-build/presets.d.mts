/** 服务端面防御性 external（react 系） */
export const DEFAULT_EXTERNAL: string[];

/** 内联 CJS 传递链的 require 解锁 banner（与 noExternal 成对使用） */
export const REQUIRE_BANNER: string;

/** 安装形态默认服务端出口集 */
export const DEFAULT_SERVER_ENTRIES: Record<string, string>;

/** 安装形态默认客户端出口 */
export const DEFAULT_CLIENT_ENTRY: Record<string, string>;

export interface ServerInstallBuildOptions {
  /** 出口映射（默认官方五应用同款） */
  entry?: Record<string, string>;
  /** 是否产出类型声明（默认 true） */
  dts?: boolean;
  /** 内联清单（默认 /^@ginkgolab\// + zod） */
  noExternal?: (string | RegExp)[];
  /** 外置清单（默认 react 系） */
  external?: string[];
  /** 其余 tsup 配置覆盖 */
  tsup?: Record<string, unknown>;
}

/** 服务端安装入口（tsup 配置对象） */
export function serverInstallBuild(options?: ServerInstallBuildOptions): Record<string, unknown>;

export interface ClientRuntimeBuildOptions {
  /** 出口映射（默认 src/clientRuntime.ts） */
  entry?: Record<string, string>;
  /** 默认 true */
  minify?: boolean;
  /** 其余 tsup 配置覆盖 */
  tsup?: Record<string, unknown>;
}

/** 客户端 IIFE 入口（tsup 配置对象，自动注入 runtime shim 插件） */
export function clientRuntimeBuild(options?: ClientRuntimeBuildOptions): Record<string, unknown>;
