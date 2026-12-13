import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDatasourceManager,
  isMaskedSecret,
  loadConfigFile,
  migrateInlineSecrets,
  writeConfigFile,
} from "./index";

/**
 * 连接串与配置分离（W4）：配置文件里不得再出现口令；脱敏值不得覆盖真口令。
 *
 * 事故背景见 `src/lib/secrets.ts` 头注释：配置是"可备份、可贴进 issue"的，
 * 秘密混进去就必然泄漏。
 */

let dir: string;
let configPath: string;
let secretsDir: string;

const DSN = "postgresql://analyst:SuperSecret123@localhost:5432/analytics";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-secrets-"));
  configPath = path.join(dir, "config", "datasources.json");
  secretsDir = path.join(dir, "secrets");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const DSN_A = "postgresql://u:aaa@h:5432/a";
const DSN_B = "postgresql://u:bbb@h:5432/b";

function readRawConfig(): {
  sources: Array<Record<string, unknown>>;
} {
  return JSON.parse(fs.readFileSync(configPath, "utf-8"));
}

describe("datasources 秘密分离", () => {
  it("写盘时连接串进 secrets/（0600），配置只留 secretRef", () => {
    writeConfigFile(
      {
        sources: [
          {
            id: "psql",
            name: "psql",
            kind: "db",
            dbType: "postgres",
            connectionString: DSN,
            enabled: true,
          },
        ],
      },
      configPath,
      { secretsDir }
    );

    const raw = readRawConfig();
    expect(raw.sources[0]).not.toHaveProperty("connectionString");
    expect(raw.sources[0].secretRef).toBe("datasources/psql");
    expect(fs.readFileSync(configPath, "utf-8")).not.toContain("SuperSecret123");

    const secretFile = path.join(secretsDir, "datasources", "psql.json");
    expect(JSON.parse(fs.readFileSync(secretFile, "utf-8"))).toEqual({
      connectionString: DSN,
    });
    if (process.platform !== "win32") {
      expect(fs.statSync(secretFile).mode & 0o777).toBe(0o600);
    }
  });

  it("载入时按 secretRef 回填成内存明文（内部代码零改动）", () => {
    writeConfigFile(
      {
        sources: [
          {
            id: "psql",
            name: "psql",
            kind: "db",
            dbType: "postgres",
            connectionString: DSN,
            enabled: true,
          },
        ],
      },
      configPath,
      { secretsDir }
    );

    const loaded = loadConfigFile(configPath, { secretsDir });
    expect(loaded.sources).toHaveLength(1);
    const db = loaded.sources[0];
    expect(db.kind).toBe("db");
    if (db.kind === "db") expect(db.connectionString).toBe(DSN);
  });

  it("秘密文件缺失时该条目被跳过（不抛错、不伪造连接串）", () => {
    writeConfigFile(
      {
        sources: [
          {
            id: "psql",
            name: "psql",
            kind: "db",
            dbType: "postgres",
            connectionString: DSN,
            enabled: true,
          },
        ],
      },
      configPath,
      { secretsDir }
    );
    fs.rmSync(path.join(secretsDir, "datasources", "psql.json"));
    expect(loadConfigFile(configPath, { secretsDir }).sources).toEqual([]);
  });

  it("迁移：内联连接串搬进 secrets/，幂等", () => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sources: [
          {
            id: "psql",
            name: "psql",
            kind: "db",
            dbType: "postgres",
            connectionString: DSN,
            enabled: true,
          },
        ],
      })
    );

    expect(migrateInlineSecrets(configPath, secretsDir)).toBe(1);
    expect(fs.readFileSync(configPath, "utf-8")).not.toContain("SuperSecret123");
    expect(migrateInlineSecrets(configPath, secretsDir)).toBe(0);
    expect(loadConfigFile(configPath, { secretsDir }).sources[0]).toMatchObject({
      connectionString: DSN,
    });
  });

  it("脱敏值更新时沿用原连接串（只改名字不覆盖口令）", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    manager.upsert({
      id: "psql",
      name: "psql",
      kind: "db",
      dbType: "postgres",
      connectionString: DSN,
      enabled: true,
    });

    const masked = "postgresql://analyst:***@localhost:5432/analytics";
    expect(isMaskedSecret(masked)).toBe(true);
    manager.upsert({
      id: "psql",
      name: "改个名字",
      kind: "db",
      dbType: "postgres",
      connectionString: masked,
      enabled: false,
    });

    const loaded = loadConfigFile(configPath, { secretsDir });
    expect(loaded.sources[0]).toMatchObject({ name: "改个名字", enabled: false });
    if (loaded.sources[0].kind === "db") {
      expect(loaded.sources[0].connectionString).toBe(DSN);
    }
  });

  it("脱敏值用于新建时报错（不能把 *** 当口令存下来）", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    expect(() =>
      manager.upsert({
        id: "fresh",
        name: "fresh",
        kind: "db",
        dbType: "postgres",
        connectionString: "postgresql://u:***@h:5432/db",
        enabled: true,
      })
    ).toThrow(/脱敏占位符/);
  });

  it("删除数据源会同时删除秘密文件", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    manager.upsert({
      id: "psql",
      name: "psql",
      kind: "db",
      dbType: "postgres",
      connectionString: DSN,
      enabled: true,
    });
    const secretFile = path.join(secretsDir, "datasources", "psql.json");
    expect(fs.existsSync(secretFile)).toBe(true);

    manager.delete("psql");
    expect(fs.existsSync(secretFile)).toBe(false);
    expect(loadConfigFile(configPath, { secretsDir }).sources).toEqual([]);
  });
});

describe("评审修复回归（2026-12）", () => {
  it("混态迁移：已迁移(secretRef)条目 + 内联条目 → 两条都保留（Critical：此前会丢 ref 条目）", () => {
    // 先造一条已迁移的
    writeConfigFile(
      {
        sources: [
          { id: "a", name: "A", kind: "db", dbType: "postgres", connectionString: DSN_A, enabled: true },
        ],
      },
      configPath,
      { secretsDir }
    );
    // 手工塞一条内联的（模拟用户手改 / 旧版本写入）
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as { sources: unknown[] };
    raw.sources.push({
      id: "b",
      name: "B",
      kind: "db",
      dbType: "postgres",
      connectionString: DSN_B,
      enabled: true,
    });
    fs.writeFileSync(configPath, JSON.stringify(raw, null, 2));

    expect(migrateInlineSecrets(configPath, secretsDir)).toBe(1);

    // ref 条目原样保留；内联条目被拆分；两条都在
    const rawAfter = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
      sources: Array<{ id: string; secretRef?: string }>;
    };
    expect(rawAfter.sources.map((s) => s.id)).toEqual(["a", "b"]);
    expect(rawAfter.sources[0].secretRef).toBe("datasources/a");
    expect(rawAfter.sources[1].secretRef).toBe("datasources/b");
    // 两条秘密都在，且载入回填成功
    expect(loadConfigFile(configPath, { secretsDir }).sources).toHaveLength(2);
    expect(fs.readFileSync(path.join(secretsDir, "datasources", "a.json"), "utf-8")).toContain("aaa");
  });

  it("换主机保留口令：口令位是 *** 时仅回填口令，其余成员以提交为准（Required：此前子串判定会吞修改）", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    manager.upsert({
      id: "a",
      name: "A",
      kind: "db",
      dbType: "postgres",
      connectionString: DSN_A, // postgresql://u:aaa@h:5432/a
      enabled: true,
    });
    // UI 场景：表单预填脱敏值，用户把主机 h 改成 h2
    manager.upsert({
      id: "a",
      name: "A",
      kind: "db",
      dbType: "postgres",
      connectionString: "postgresql://u:***@h2:5432/a",
      enabled: true,
    });
    const db = loadConfigFile(configPath, { secretsDir }).sources[0];
    expect(db.kind === "db" ? db.connectionString : "").toBe(
      "postgresql://u:aaa@h2:5432/a"
    );
  });

  it("口令恰好含 *** 的合法 DSN：只要占位不在口令/敏感参数位就不算脱敏值", () => {
    // a***a 在库路径里（非口令位）→ 是真实 DSN，按字面保存
    const manager = createDatasourceManager({ configPath, secretsDir });
    manager.upsert({
      id: "a",
      name: "A",
      kind: "db",
      dbType: "postgres",
      connectionString: "postgresql://u:pw@h:5432/a***b",
      enabled: true,
    });
    const db = loadConfigFile(configPath, { secretsDir }).sources[0];
    expect(db.kind === "db" ? db.connectionString : "").toBe(
      "postgresql://u:pw@h:5432/a***b"
    );
  });

  it("sqlite 路径含 *** 按字面保存（不是 URL，无脱敏语义）", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    manager.upsert({
      id: "lite",
      name: "lite",
      kind: "db",
      dbType: "sqlite",
      connectionString: "/tmp/we***rd.db",
      enabled: true,
    });
    const db = loadConfigFile(configPath, { secretsDir }).sources[0];
    expect(db.kind === "db" ? db.connectionString : "").toBe("/tmp/we***rd.db");
  });

  it("单条秘密文件损坏 → 跳过该条并保住其余（Required：此前整个配置 500）", () => {
    writeConfigFile(
      {
        sources: [
          { id: "a", name: "A", kind: "db", dbType: "postgres", connectionString: DSN_A, enabled: true },
          { id: "b", name: "B", kind: "db", dbType: "postgres", connectionString: DSN_B, enabled: true },
        ],
      },
      configPath,
      { secretsDir }
    );
    fs.writeFileSync(path.join(secretsDir, "datasources", "a.json"), "{broken");

    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
    try {
      const loaded = loadConfigFile(configPath, { secretsDir });
      expect(loaded.sources.map((s) => s.id)).toEqual(["b"]);
    } finally {
      console.warn = warn;
    }
    expect(warnings.some((w) => w.includes('"a"') && w.includes("损坏"))).toBe(true);
  });

  it("迁移是原始 JSON 变换：秘密损坏的 ref 条目不会被迁移丢弃", () => {
    writeConfigFile(
      {
        sources: [
          { id: "a", name: "A", kind: "db", dbType: "postgres", connectionString: DSN_A, enabled: true },
        ],
      },
      configPath,
      { secretsDir }
    );
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as { sources: unknown[] };
    raw.sources.push({
      id: "b",
      name: "B",
      kind: "db",
      dbType: "postgres",
      connectionString: DSN_B,
      enabled: true,
    });
    fs.writeFileSync(configPath, JSON.stringify(raw, null, 2));
    // 弄坏 a 的秘密文件
    fs.writeFileSync(path.join(secretsDir, "datasources", "a.json"), "{broken");

    expect(migrateInlineSecrets(configPath, secretsDir)).toBe(1);
    // a 的配置条目原样保留（迁移不懂的字段不动），b 完成拆分
    const rawAfter = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
      sources: Array<{ id: string }>;
    };
    expect(rawAfter.sources.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("非 ASCII / 含空格 / 含斜杠的 id：秘密文件可逆编码存取（Required：此前直接抛错）", () => {
    const manager = createDatasourceManager({ configPath, secretsDir });
    const exotic = [
      { id: "my server", name: "my server", kind: "db" as const, dbType: "postgres" as const, connectionString: DSN_A, enabled: true },
      { id: "禅道", name: "禅道", kind: "db" as const, dbType: "postgres" as const, connectionString: DSN_B, enabled: true },
      { id: "a/b", name: "a/b", kind: "db" as const, dbType: "postgres" as const, connectionString: DSN_A, enabled: true },
    ];
    for (const source of exotic) manager.upsert(source);

    // 文件名被编码（不含 / 空格），目录内可枚举
    const files = fs.readdirSync(path.join(secretsDir, "datasources"));
    expect(files.some((f) => f.includes("%"))).toBe(true);
    expect(files.every((f) => !/[/ ]/.test(f))).toBe(true);
    // 秘密文件 0600
    if (process.platform !== "win32") {
      for (const f of files) {
        expect(fs.statSync(path.join(secretsDir, "datasources", f)).mode & 0o777).toBe(0o600);
      }
    }
    // 载入回填：三条都在且连接串正确
    const loaded = loadConfigFile(configPath, { secretsDir });
    expect(loaded.sources.map((s) => s.id)).toEqual(["my server", "禅道", "a/b"]);
    // 删除含特殊字符的 id 也把秘密清掉
    manager.delete("禅道");
    expect(loadConfigFile(configPath, { secretsDir }).sources.map((s) => s.id)).toEqual([
      "my server",
      "a/b",
    ]);
  });
});
