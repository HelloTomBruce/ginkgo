import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SECRET_DIR_MODE,
  SECRET_FILE_MODE,
  createSecretStore,
  decodeSecretId,
  encodeSecretId,
} from "./secrets";

/**
 * 秘密存储内核契约：可逆编码、权限位、原子写、穿越安全。
 *
 * id 是用户数据（MCP 服务名"禅道"、含空格的名字）——文件名做可逆百分号编码，
 * 2026-12 评审前这里直接按白名单校验，非 ASCII id 会让 MCP 保存配置直接抛错。
 */

describe("encodeSecretId / decodeSecretId", () => {
  it("普通 id 原样保留（人可读）", () => {
    expect(encodeSecretId("psql")).toBe("psql");
    expect(encodeSecretId("gitlab")).toBe("gitlab");
    expect(decodeSecretId("psql")).toBe("psql");
  });

  it("空格 / 中文 / 斜杠 / 点号：编码可逆且文件名安全", () => {
    for (const id of ["my server", "禅道", "a/b", "a b c", "项目-生产.库"]) {
      const encoded = encodeSecretId(id);
      expect(encoded, id).not.toMatch(/[\s/\\]/); // 文件名安全
      expect(decodeSecretId(encoded), id).toBe(id); // 可逆
    }
    // 具体形态抽查
    expect(encodeSecretId("my server")).toBe("my%20server");
    expect(decodeSecretId("my%20server")).toBe("my server");
  });

  it("百分号与控制字符同样可逆", () => {
    for (const id of ["a%b", "100%", "tab\tchar", "emoji🎉id"]) {
      expect(decodeSecretId(encodeSecretId(id)), id).toBe(id);
    }
  });

  it("空 id 拒绝；超长 id 拒绝", () => {
    expect(() => encodeSecretId("")).toThrow(/不能为空/);
    expect(() => encodeSecretId("x".repeat(300))).toThrow(/过长/);
  });
});

describe("createSecretStore", () => {
  function sandbox(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "sdk-secrets-"));
  }

  it("写读回环 + 权限位（目录 0700 / 文件 0600）", async () => {
    const store = createSecretStore(sandbox());
    store.writeSync("mcp", "gitlab", { headers: { Authorization: "Bearer x" } });
    await store.write("mcp", "my server", { headers: { "Private-Token": "p" } });

    expect(store.readSync<{ headers?: unknown }>("mcp", "gitlab")).toEqual({
      headers: { Authorization: "Bearer x" },
    });
    await expect(store.read("mcp", "my server")).resolves.toEqual({
      headers: { "Private-Token": "p" },
    });

    if (process.platform !== "win32") {
      const file = store.filePath("mcp", "gitlab");
      expect(fs.statSync(file).mode & 0o777).toBe(SECRET_FILE_MODE);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(SECRET_DIR_MODE);
      expect(fs.statSync(store.root).mode & 0o777).toBe(SECRET_DIR_MODE);
    }
  });

  it("编码后的 id 落在 store 根内（路径穿越安全）", () => {
    const store = createSecretStore(sandbox());
    const file = store.filePath("datasources", "../../etc/passwd");
    // id 被整体编码成文件名（%2F 等），永远不可能越出 root
    expect(file.startsWith(store.root + path.sep)).toBe(true);
    // 分组是代码词表，路径符直接拒绝
    expect(() => store.filePath("../evil", "x")).toThrow(/分组非法/);
    expect(() => store.filePath("a/b", "x")).toThrow(/分组非法/);
  });

  it("覆盖写收紧历史宽权限；删除不存在不报错", async () => {
    const store = createSecretStore(sandbox());
    store.writeSync("g", "id", { a: 1 });
    const file = store.filePath("g", "id");
    if (process.platform !== "win32") {
      fs.chmodSync(file, 0o644);
    }
    await store.write("g", "id", { a: 2 });
    if (process.platform !== "win32") {
      expect(fs.statSync(file).mode & 0o777).toBe(SECRET_FILE_MODE);
    }
    await store.remove("g", "id");
    store.removeSync("g", "id");
    expect(store.readSync("g", "id")).toBeNull();
  });
});
