import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SECRET_DIR_MODE,
  SECRET_FILE_MODE,
  readSecret,
  readSecretSync,
  removeSecretSync,
  secretFilePath,
  writeSecret,
  writeSecretSync,
} from "./secrets";
import { getSecretsDir, resetStorageRootCacheForTesting } from "./storagePaths";
const getSecretsDirValue = getSecretsDir;

/**
 * 秘密存储契约：0600 文件 / 0700 目录 / 原子写 / 路径穿越拒绝。
 *
 * 事故背景（2026-12）：seeds 把开发机的 MCP token 与数据源口令带进了 npm 包。
 * 这条链路的修复分两层：种子不再携带本机数据（已验证）；敏感字段与配置分离、
 * 并且**落盘权限**必须收紧——配置目录此前是 0755/0644。
 */

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ginkgo-secrets-"));
  process.env.GINKGO_HOME = home;
  resetStorageRootCacheForTesting();
});

afterEach(() => {
  delete process.env.GINKGO_HOME;
  resetStorageRootCacheForTesting();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("secrets", () => {
  it("写入后可同步/异步读回，文件 0600、目录 0700", async () => {
    writeSecretSync("datasources", "psql", { connectionString: "postgres://u:p@h/db" });
    expect(readSecretSync("datasources", "psql")).toEqual({
      connectionString: "postgres://u:p@h/db",
    });

    await writeSecret("mcp", "gitlab", { headers: { Authorization: "Bearer x" } });
    await expect(readSecret("mcp", "gitlab")).resolves.toEqual({
      headers: { Authorization: "Bearer x" },
    });

    if (process.platform !== "win32") {
      const file = secretFilePath("mcp", "gitlab");
      expect(fs.statSync(file).mode & 0o777).toBe(SECRET_FILE_MODE);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(SECRET_DIR_MODE);
      expect(fs.statSync(path.dirname(path.dirname(file))).mode & 0o777).toBe(
        SECRET_DIR_MODE
      );
    }
  });

  it("覆盖写会把历史宽权限文件收紧回 0600", () => {
    writeSecretSync("datasources", "psql", { connectionString: "a" });
    if (process.platform === "win32") return;
    const file = secretFilePath("datasources", "psql");
    fs.chmodSync(file, 0o644);
    writeSecretSync("datasources", "psql", { connectionString: "b" });
    expect(fs.statSync(file).mode & 0o777).toBe(SECRET_FILE_MODE);
  });

  it("不存在返回 null；删除不报错", () => {
    expect(readSecretSync("datasources", "missing")).toBeNull();
    expect(() => removeSecretSync("datasources", "missing")).not.toThrow();
    writeSecretSync("datasources", "psql", { connectionString: "a" });
    removeSecretSync("datasources", "psql");
    expect(readSecretSync("datasources", "psql")).toBeNull();
  });

  it("路径穿越被编码为安全文件名（id 是用户数据，可逆编码而非拒绝）；分组词表严格校验", () => {
    // 2026-12 评审：id 含空格/中文/斜杠是合法用户数据（MCP 服务名），此前按白名单
    // 拒绝会让这些 MCP 配置保存失败。现在 id 整体编码成文件名，穿越不可能发生。
    const hostile = secretFilePath("datasources", "../../etc/passwd");
    expect(hostile.startsWith(path.join(getSecretsDirValue(), "datasources") + path.sep)).toBe(
      true
    );
    // 分组是代码定义的词表：路径符/点点直接拒绝
    expect(() => secretFilePath("../evil", "x")).toThrow(/分组非法/);
    expect(() => secretFilePath("a/b", "x")).toThrow(/分组非法/);
  });

  it("损坏的 JSON 抛错而不是静默当空（静默会丢凭据）", () => {
    writeSecretSync("datasources", "psql", { connectionString: "a" });
    fs.writeFileSync(secretFilePath("datasources", "psql"), "{not json");
    expect(() => readSecretSync("datasources", "psql")).toThrow(/非法 JSON/);
  });
});
