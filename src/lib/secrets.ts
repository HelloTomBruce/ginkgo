import path from "node:path";
import {
  SECRET_DIR_MODE,
  SECRET_FILE_MODE,
  createSecretStore,
  type SecretStore,
} from "@ginkgolab/app-sdk/secrets";
import { getSecretsDir } from "./storagePaths";

/**
 * 平台秘密存储（宿主侧出口）。
 *
 * 为什么单独一层：`config/*.json` 是**可共享、可备份、可排障**的配置，秘密（MCP 令牌、
 * 数据库口令、第三方 key）不该混在里面——配置文件会被贴进 issue、被同步盘备份、
 * 被 `cat` 看，一旦混入就必然泄漏（2026-12 的 seeds 事故就是这么来的）。
 *
 * 布局与磁盘契约见 `@ginkgolab/app-sdk` 的 `createSecretStore`（**唯一实现**，
 * 勿在别处重复 IO）：
 *   `<root>/secrets/`           0700
 *     `<group>/<encodedId>.json`  0600
 *
 * id 是用户数据（如 MCP 服务名"禅道"、含空格的名字）：文件名做可逆百分号编码，
 * `secretRef` 里保存的始终是原始 id。无加密——威胁模型是"同机其他用户 / 误提交 /
 * 误贴"，不是磁盘被物理拷走。
 */

export { SECRET_DIR_MODE, SECRET_FILE_MODE };

function store(): SecretStore {
  // 存储根可能被测试在用例间切换（resetStorageRootCacheForTesting），每次绑定当前根
  return createSecretStore(getSecretsDir());
}

/** 秘密文件绝对路径；`group` 非法直接抛错，`id` 做可逆编码（见 app-sdk secrets） */
export function secretFilePath(group: string, id: string): string {
  return store().filePath(group, id);
}

/** 确保 `<root>/secrets` 与分组目录存在，并尽量收紧权限（0700） */
export function ensureSecretsDir(group?: string): string {
  return store().ensureDir(group);
}

/** 读秘密（不存在返回 null；JSON 损坏抛错——损坏必须暴露，不能静默当空） */
export function readSecretSync<T = Record<string, unknown>>(
  group: string,
  id: string
): T | null {
  return store().readSync<T>(group, id);
}

export async function readSecret<T = Record<string, unknown>>(
  group: string,
  id: string
): Promise<T | null> {
  return store().read<T>(group, id);
}

export function writeSecretSync(group: string, id: string, value: unknown): void {
  store().writeSync(group, id, value);
}

export async function writeSecret(
  group: string,
  id: string,
  value: unknown
): Promise<void> {
  await store().write(group, id, value);
}

/** 删除秘密（不存在不报错） */
export function removeSecretSync(group: string, id: string): void {
  store().removeSync(group, id);
}

/** 删除秘密（异步版；不存在不报错） */
export async function removeSecret(group: string, id: string): Promise<void> {
  await store().remove(group, id);
}

/** 仅供测试/诊断：秘密文件名主干 → 原始 id */
export function decodeSecretFileName(fileName: string): string {
  return createSecretStore(path.sep).decodeFileName(fileName);
}
