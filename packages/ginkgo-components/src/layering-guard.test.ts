import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 出口分层守卫（docs/package-structure-remediation-plan.md P3-④ 第一步）。
 *
 * @ginkgolab/components 两条出口纪律：
 *   1. `./server`（src/server.ts）是 isomorphic 纯 zod/lang-core 面（无 "use client"，
 *      RSC 安全）——本文件自身不得引入 "use client" 指令；
 *   2. 带 `"use client"` 指令的模块不得 import `./server` 出口内的任何标识——
 *      反向依赖会把 isomorphic 面拖进客户端 bundle（RSC 上下文还会报错）。
 */
const SRC = path.resolve(__dirname);

/** src/server.ts 出口内的全部标识（从 export 语句提取，新增导出自动纳入） */
async function collectServerExports(): Promise<Set<string>> {
  const source = await fs.readFile(path.join(SRC, "server.ts"), "utf-8");
  const names = new Set<string>();
  for (const m of source.matchAll(/export\s+\{([\s\S]*?)\}/g)) {
    for (const piece of m[1].split(",")) {
      const name = piece.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  return names;
}

async function collectTsFiles(dir: string, out: string[] = []): Promise<string[]> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectTsFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 判定文件是否带有效的 "use client" 指令：指令必须是**首个非注释语句**。
 * 与长度无关——带超长 license 头的文件不会漏检，指令出现在代码之后也不会误判
 * （后者只是普通字符串/文档引用，不是指令）。
 */
function hasUseClientDirective(source: string): boolean {
  for (const line of source.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) continue;
    return /^["']use client["'];?$/.test(t);
  }
  return false;
}

describe("components 出口分层守卫", () => {
  it("src/server.ts（isomorphic 出口）不得引入 use client 指令", async () => {
    const source = await fs.readFile(path.join(SRC, "server.ts"), "utf-8");
    expect(
      hasUseClientDirective(source),
      "server.ts 出现了 use client 指令（应保持 isomorphic）"
    ).toBe(false);
  });

  it("use client 模块不得 import ./server 出口内的任何标识", async () => {
    const serverExports = await collectServerExports();
    const files = await collectTsFiles(SRC);
    const offenders: string[] = [];

    for (const file of files) {
      if (path.resolve(file) === path.join(SRC, "server.ts")) continue;
      const source = await fs.readFile(file, "utf-8");
      if (!hasUseClientDirective(source)) continue;

      for (const m of source.matchAll(
        /import\s+(?:type\s+)?(?:\{([^}]*)\}|\*\s+as\s+\w+|(\w+))(?:\s*,\s*\{([^}]*)\})?\s+from\s+["'](?:\.{1,2}\/)?server["']/g
      )) {
        const names = [m[1], m[3]]
          .filter(Boolean)
          .flatMap((s) => s!.split(","))
          .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
          .filter(Boolean);
        const bad = names.filter((n) => serverExports.has(n));
        if (m[2] && serverExports.has(m[2])) bad.push(m[2]);
        if (bad.length) {
          offenders.push(
            `${path.relative(SRC, file)}: ${bad.join(", ")}（"use client" 模块 import server 出口标识）`
          );
        }
      }
    }

    expect(
      offenders,
      [
        "发现 use client 模块 import 了 ./server 出口标识——serverLibrary 等 isomorphic",
        "面会被拖进客户端 bundle（RSC 上下文直接报错）。服务端取数请移出客户端组件，",
        "或在 server 侧文件中消费。",
        ...offenders,
      ].join("\n")
    ).toEqual([]);
  });
});
