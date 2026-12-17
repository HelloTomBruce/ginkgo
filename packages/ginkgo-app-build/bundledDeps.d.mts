/** 安装形态需扫描的入口产物文件（server 侧） */
export const DEFAULT_SCAN_ENTRIES: string[];

/** `@scope/name/sub` → `@scope/name`；`name/sub` → `name` */
export function packageRootOf(spec: string): string;

/** 从一份已构建产物源码中提取外部裸包说明符（去重） */
export function extractExternalSpecifiers(source: string): string[];

/** 从已构建产物源码中解析 manifest 声明的 bundledDeps（未声明 → undefined） */
export function parseBundledDepsFromDist(source: string): string[] | undefined;

export interface BundledDepsReport {
  /** package.json dependencies 声明的包名 */
  declared: string[];
  /** 产物中仍为外部 import 的已声明包（需运行时供给） */
  external: string[];
  /** 产物已内联（无需安装供给）的包 */
  bundled: string[];
  /** 产物外部 import 但未声明的包（phantom） */
  undeclaredExternals: string[];
  /** manifest 声明的 bundledDeps（未声明 → undefined） */
  manifestBundledDeps: string[] | undefined;
}

export interface BundledDepsOptions {
  /** 应用包目录（默认 process.cwd()） */
  cwd?: string;
  /** 产物目录（默认 dist） */
  distDir?: string;
  /** 扫描的入口产物文件名（默认 DEFAULT_SCAN_ENTRIES） */
  entries?: string[];
}

/** 计算产物实际内联面（不抛错，纯数据） */
export function computeBundledDeps(options?: BundledDepsOptions): Promise<BundledDepsReport>;

/** 断言 manifest.bundledDeps 与产物实际内联面一致；不一致即 throw */
export function assertBundledDeps(options?: BundledDepsOptions): Promise<BundledDepsReport>;
