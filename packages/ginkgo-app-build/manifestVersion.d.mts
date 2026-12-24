/** 从已构建产物 manifestMeta.js 源码静态提取 version 字面量（缺失 → undefined） */
export function parseVersionFromDist(source: string): string | undefined;

/**
 * 构建期版本身份硬闸：manifest.version 与 package.json version 不一致即 throw
 * （tsup onSuccess 里抛错即构建失败）。npm 包版本是唯一事实来源——应用中心
 * 展示、client-entry 缓存键、安装/更新握手都以它为准，漂移包会在平台侧被
 * 拒绝（用户侧死锁）；构建期是发布者能行动的最早闸门。
 */
export function assertManifestVersionConsistency(options?: {
  cwd?: string;
  distDir?: string;
}): Promise<{ manifestVersion: string; pkgVersion: string }>;
