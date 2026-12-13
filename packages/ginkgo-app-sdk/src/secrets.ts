import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * 平台秘密存储的**纯 IO 内核**（L0，宿主与能力包共用同一实现）。
 *
 * **子路径出口 `@ginkgolab/app-sdk/secrets`，不在主入口导出**：本模块 import
 * `node:fs`，进主入口会把 Node 内置模块拖进客户端图（主入口被应用契约/客户端件
 * 消费，client-safe 是硬约束）。
 *
 * 为什么住在 app-sdk：秘密的磁盘契约（目录布局、权限位、原子写、id 编码）只有一份
 * 代码时才不会漂移——2026-12 评审发现 L4（`src/lib/secrets.ts`）与 L2
 * （`@ginkgolab/datasources`）各自实现了一份，任何一边改动都会让两边产物不同。
 *
 * 布局：`<root>/<group>/<encodedId>.json`；目录 `0700`、文件 `0600`。
 * id 是用户数据（如 MCP 服务名"禅道"、含空格的名字）：文件名做可逆百分号编码，
 * `secretRef` 里保存的始终是原始 id。无加密——威胁模型是"同机其他用户 / 误提交 /
 * 误贴"，不是磁盘被物理拷走。Windows 无 POSIX 位：chmod 尽力而为，不阻断。
 */

export const SECRET_DIR_MODE = 0o700;
export const SECRET_FILE_MODE = 0o600;

/** group 是代码词表（如 "datasources" / "mcp"）：严格校验，拒绝 "." / ".." / 路径符 */
const GROUP_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_ID_BYTES = 200;

/** 文件名安全字母表；之外的字符逐字节 %XX 编码（UTF-8，可逆） */
const SAFE_FILENAME_CHAR = /^[A-Za-z0-9._-]$/;

/**
 * id → 文件名主干（可逆）。普通 id（`psql`）原样保留以便人读；含空格/中文/斜杠的
 * id 编码为 `%20` / UTF-8 字节序列，避免路径符与文件系统怪癖。
 */
export function encodeSecretId(id: string): string {
  const bytes = new TextEncoder().encode(id);
  if (bytes.length === 0) throw new Error("秘密 id 不能为空");
  if (bytes.length > MAX_ID_BYTES) {
    throw new Error(`秘密 id 过长（>${MAX_ID_BYTES} 字节）`);
  }
  let out = "";
  for (const byte of bytes) {
    const ch = String.fromCharCode(byte);
    out += SAFE_FILENAME_CHAR.test(ch)
      ? ch
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** 文件名主干 → 原始 id（`encodeSecretId` 的逆运算） */
export function decodeSecretId(name: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === "%") {
      const hex = name.slice(i + 1, i + 3);
      const byte = Number.parseInt(hex, 16);
      if (Number.isNaN(byte)) throw new Error(`秘密文件名含非法转义: ${name}`);
      bytes.push(byte);
      i += 2;
    } else {
      bytes.push(name.charCodeAt(i));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export interface SecretStore {
  readonly root: string;
  /** `<root>/<encodedGroup>/<encodedId>.json` 绝对路径 */
  filePath(group: string, id: string): string;
  /** 原始 id（从文件名反解）；给目录巡检/诊断用 */
  decodeFileName(fileName: string): string;
  /** 确保 `<root>` 与 `<root>/<group>` 存在并收紧权限（0700） */
  ensureDir(group?: string): string;
  readSync<T = Record<string, unknown>>(group: string, id: string): T | null;
  read<T = Record<string, unknown>>(group: string, id: string): Promise<T | null>;
  /** 原子写：0600 临时文件 → fsync → rename → 再 chmod（覆盖历史宽权限文件） */
  writeSync(group: string, id: string, value: unknown): void;
  write(group: string, id: string, value: unknown): Promise<void>;
  removeSync(group: string, id: string): void;
  remove(group: string, id: string): Promise<void>;
}

function chmodQuiet(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch {
    // Windows / 无权限环境：不阻断
  }
}

export function createSecretStore(rootDir: string): SecretStore {
  const root = path.resolve(rootDir);

  function assertGroup(group: string): void {
    if (!GROUP_PATTERN.test(group)) {
      throw new Error(`秘密分组非法（需匹配 ${GROUP_PATTERN}）: "${group}"`);
    }
  }

  function filePath(group: string, id: string): string {
    assertGroup(group);
    return path.join(root, group, `${encodeSecretId(id)}.json`);
  }

  function ensureDir(group?: string): string {
    const dir = group ? path.join(root, group) : root;
    fs.mkdirSync(dir, { recursive: true, mode: SECRET_DIR_MODE });
    chmodQuiet(root, SECRET_DIR_MODE);
    if (group) chmodQuiet(dir, SECRET_DIR_MODE);
    return dir;
  }

  function parseFile<T>(file: string, raw: string): T {
    try {
      return JSON.parse(raw) as T;
    } catch {
      // 损坏必须暴露：静默当空会让调用方以为"没有秘密"而覆盖/丢失凭据
      throw new Error(`秘密文件非法 JSON: ${file}`);
    }
  }

  async function write(group: string, id: string, value: unknown): Promise<void> {
    const file = filePath(group, id);
    ensureDir(group);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fsp.open(tmp, "w", SECRET_FILE_MODE);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf-8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    chmodQuiet(tmp, SECRET_FILE_MODE);
    await fsp.rename(tmp, file);
    chmodQuiet(file, SECRET_FILE_MODE);
  }

  function writeSync(group: string, id: string, value: unknown): void {
    const file = filePath(group, id);
    ensureDir(group);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = fs.openSync(tmp, "w", SECRET_FILE_MODE);
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n", "utf-8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    chmodQuiet(tmp, SECRET_FILE_MODE);
    fs.renameSync(tmp, file);
    chmodQuiet(file, SECRET_FILE_MODE);
  }

  async function remove(group: string, id: string): Promise<void> {
    await fsp.rm(filePath(group, id), { force: true }).catch(() => {});
  }

  return {
    root,
    filePath,
    decodeFileName: (fileName) => decodeSecretId(fileName.replace(/\.json$/, "")),
    ensureDir,
    readSync<T>(group: string, id: string): T | null {
      const file = filePath(group, id);
      let raw: string;
      try {
        raw = fs.readFileSync(file, "utf-8");
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
      return parseFile<T>(file, raw);
    },
    async read<T>(group: string, id: string): Promise<T | null> {
      const file = filePath(group, id);
      let raw: string;
      try {
        raw = await fsp.readFile(file, "utf-8");
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
      return parseFile<T>(file, raw);
    },
    writeSync,
    write,
    removeSync(group: string, id: string): void {
      fs.rmSync(filePath(group, id), { force: true });
    },
    remove,
  };
}
