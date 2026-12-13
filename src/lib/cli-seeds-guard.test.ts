import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * CLI 种子文件守卫：**种子只放模板，禁止携带本机数据与凭据**。
 *
 * 事故背景（2026-12）：assemble-cli 曾把开发机的 `config/*.json` 原样拷进
 * `packages/ginkgo-cli/seeds/`，而该目录入库且随 tarball 分发；`bin/ginkgo.mjs`
 * 首启会把 seeds/*.json 复制进 `$GINKGO_HOME/config/`。结果每个新用户的数据源
 * 设置里都出现了开发机的 4 个本地 Postgres 连同业务库名，MCP 配置里还带着一个
 * 真实 GitLab token（0.1.x ~ 0.2.x 的已发布版本全部受影响）。
 *
 * 守卫口径：
 * 1. 四个"纯本机数据"种子必须是空模板（无数据源 / 无 MCP / 无口径 / 无映射）；
 * 2. 任何种子文件都不得出现凭据或连接串形态的键值；
 * 3. apps.json 只允许种子应用条目（npm 安装的第三方应用是用户运行态）。
 *
 * 失败时的修法：把本机数据留在 `$GINKGO_HOME/config/`（或仓库 `config/`，
 * gitignore），**不要**为了本地调试把它写进 seeds/。
 */

const SEEDS_DIR = path.resolve(__dirname, "../../packages/ginkgo-cli/seeds");

/** 凭据键名（出现即失败，无论值是否为空——空值说明有人正在往里塞真值） */
const CREDENTIAL_KEYS = [
  "connectionstring",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "private-token",
  "authorization",
  "accesskey",
  "access_key",
  "credential",
];

/** 明显是凭据的字面量形态：已知 token 前缀、URL 内嵌口令、整段长随机串 */
const SECRET_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /glpat-[A-Za-z0-9_-]{10,}/, label: "GitLab PAT" },
  { pattern: /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/, label: "URL 内嵌口令" },
  { pattern: /^[A-Za-z0-9_-]{20,}$/, label: "整段长随机串" },
];

async function readSeed(name: string): Promise<unknown> {
  const raw = await fs.readFile(path.join(SEEDS_DIR, name), "utf-8");
  return JSON.parse(raw);
}

/** 递归收集所有 (key, value) 与字符串值，交给断言用 */
function walk(value: unknown, trail: string[] = []): { trail: string[]; value: unknown }[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => walk(item, [...trail, String(index)]));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
      walk(child, [...trail, key])
    );
  }
  return [{ trail, value }];
}

describe("CLI 种子文件：模板化，不含本机数据与凭据", () => {
  it("datasources 种子为空（新用户不继承任何数据源）", async () => {
    const cfg = (await readSeed("datasources.json")) as { sources?: unknown[] };
    expect(cfg.sources, "seeds/datasources.json 必须为空——数据源属本机数据").toEqual([]);
  });

  it("mcp-servers 种子为空（凭据与内网地址都属本机数据）", async () => {
    expect(await readSeed("mcp-servers.json")).toEqual([]);
  });

  it("certified-queries 种子为空（业务口径属本机数据）", async () => {
    expect(await readSeed("certified-queries.json")).toEqual([]);
  });

  it("cross-source-map 种子无映射", async () => {
    const cfg = (await readSeed("cross-source-map.json")) as { mappings?: unknown[] };
    expect(cfg.mappings).toEqual([]);
  });

  it("apps 种子只含 seeded 条目（第三方应用是用户运行态）", async () => {
    const cfg = (await readSeed("apps.json")) as {
      apps?: { seeded?: boolean; builtin?: boolean }[];
    };
    expect(Array.isArray(cfg.apps) && cfg.apps.length > 0).toBe(true);
    const notSeeded = (cfg.apps ?? []).filter((a) => a.seeded !== true && a.builtin !== true);
    expect(notSeeded, "seeds/apps.json 混入了非种子应用").toEqual([]);
  });

  it("任何种子文件都不含凭据键与密钥字面量", async () => {
    const files = (await fs.readdir(SEEDS_DIR)).filter((f) => f.endsWith(".json"));
    expect(files.length, "未扫描到种子文件——守卫路径失配").toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of files) {
      const parsed = await readSeed(file);
      for (const { trail, value } of walk(parsed)) {
        const key = (trail.at(-1) ?? "").toLowerCase();
        if (CREDENTIAL_KEYS.includes(key)) {
          offenders.push(`${file}: 键 ${trail.join(".")} 形似凭据`);
        }
        if (typeof value === "string") {
          for (const { pattern, label } of SECRET_PATTERNS) {
            if (pattern.test(value)) {
              offenders.push(`${file}: ${trail.join(".")} 命中 ${label}`);
            }
          }
        }
      }
    }
    expect(offenders, `种子文件携带了本机数据/凭据：\n${offenders.join("\n")}`).toEqual([]);
  });
});
