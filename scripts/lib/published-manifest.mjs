/**
 * 发布期 manifest 守卫（verify-pack 与单测共用）。
 *
 * 独立版本把它从“版本一致”变成“协议与范围合法”：
 *   1. 打包后的 dependencies/optionalDependencies/peerDependencies 不得残留
 *      `workspace:` 协议（pnpm 会自动改写；残留说明 pack 链路异常）；
 *   2. `@ginkgolab/*` 依赖必须是合法 semver 范围，且能满足工作区当前版本
 *      （避免发布了内部依赖 pin 死旧版本或写成非法范围）。
 */
import semver from "semver";

const DEP_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];

/** 打包后仍带 workspace: 协议的依赖（field + name + range） */
export function findWorkspaceProtocolDependencies(manifest) {
  const leaks = [];
  for (const field of DEP_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range === "string" && range.startsWith("workspace:")) {
        leaks.push({ field, name, range });
      }
    }
  }
  return leaks;
}

/**
 * 内部依赖范围是否合法且满足工作区当前版本。
 * localVersions: name → 当前工作区版本（Map 或普通对象）
 */
export function findUnsatisfiedInternalDependencies(manifest, localVersions) {
  const get = (name) =>
    localVersions instanceof Map ? localVersions.get(name) : localVersions[name];
  const problems = [];
  for (const field of DEP_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (!name.startsWith("@ginkgolab/")) continue;
      const localVersion = get(name);
      if (!localVersion) continue; // 外仓应用包等，不在此仓库的版本图内
      if (typeof range !== "string" || range.startsWith("workspace:")) {
        problems.push(`${field}.${name}=${range}（旧协议未改写）`);
        continue;
      }
      if (!semver.validRange(range)) {
        problems.push(`${field}.${name}=${range}（非法 semver 范围）`);
        continue;
      }
      if (!semver.satisfies(localVersion, range, { includePrerelease: true })) {
        problems.push(
          `${field}.${name}=${range} 不满足工作区版本 ${localVersion}`
        );
      }
    }
  }
  return problems;
}
