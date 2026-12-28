import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * TASK-106 · 依赖环守卫（RFC T0.6 §7 兼容性硬约束 + §2.3 F1.7 归属冻结）。
 *
 * 把契约一的依赖方向约束变成 CI 会跑的测试（参照宿主 src/lib/architecture-guards.test.ts
 * 的目录扫描实现模式——跨文件跨目录约束用一次目录遍历表达，失败信息直接给出文件:行）：
 *
 * 1. `packages/ginkgo-app-kit/src/**` 全部源文件零 `@ginkgolab/datasources` import
 *    （F1.7/D1：app-kit 零 datasources 职责，应用直接 import
 *    `@ginkgolab/datasources/session`，不经 app-kit 聚合）；
 * 2. `packages/ginkgo-datasources/**` 零 `@ginkgolab/app-kit` import（反向同样禁止；
 *    K2 白名单单向：kit → 能力包合法，能力包 → kit 禁止）；
 * 3. datasources 的 session 子出口（契约一 adapter 面）import `@ginkgolab/app-sdk`
 *    仅限 type-only（F1.7 核心面：协议住 app-sdk，运行时零反向依赖）；
 * 4. 本架构优化新增模块（gateway/policy、gateway/executor）零 app-sdk 依赖
 *    （F2.10 归属冻结）。lead 裁决（2026-12-25）：「全包 app-sdk 零运行时
 *    import」不是 F1.7 契约——L2 运行时消费 L0 平台基建（secrets/
 *    package-resolution）符合依赖方向，存量 3 处值导入合法非债务；
 *    详见守卫 4 注释与 TASK-106 结卡记录。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url)); // …/packages/ginkgo-datasources/src/session
const PKG_ROOT = path.resolve(HERE, "../.."); // packages/ginkgo-datasources
const REPO_ROOT = path.resolve(HERE, "../../../.."); // 仓库根

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", ".git", "coverage"]);
const CODE_EXT = new Set([".ts", ".tsx", ".mts"]);

interface Offense {
  file: string;
  line: number;
  text: string;
}

function isTestFile(file: string): boolean {
  return /\.(test|spec)\.(ts|tsx|mts)$/.test(file);
}

async function collectFiles(dir: string, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, out);
    } else if (CODE_EXT.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function format(offenses: Offense[]): string {
  return offenses.map((o) => `  ${o.file}:${o.line}  ${o.text}`).join("\n");
}

/** 行级扫描（宿主守卫同模式）：命中任一 pattern 的行记为 offense；可跳过注释行 */
async function scanLines(
  dir: string,
  patterns: RegExp[],
  options: { skipTests?: boolean } = {}
): Promise<Offense[]> {
  const files = await collectFiles(dir);
  const offenses: Offense[] = [];
  for (const file of files) {
    if (options.skipTests && isTestFile(file)) continue;
    const content = await fs.readFile(file, "utf-8");
    content.split("\n").forEach((rawLine, index) => {
      const line = rawLine.trim();
      // 注释里引用包名是合法文档，不是依赖语义
      if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) return;
      if (patterns.some((re) => re.test(line))) {
        offenses.push({
          file: path.relative(REPO_ROOT, file),
          line: index + 1,
          text: line.slice(0, 120),
        });
      }
    });
  }
  return offenses;
}

/**
 * 剥除块注释与行注释（保留换行以维持行号）。行注释剥除避开 `://`（URL 字面量），
 * 误剥只可能**移除**文本、不会伪造 import 语句形状。
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1: string) => p1 + m.slice(p1.length).replace(/[^\n]/g, " "));
}

/**
 * 语句级扫描：datasources 源码中 `@ginkgolab/app-sdk`（含子路径）的**运行时**
 * import/export。type-only（`import type {…}` / `export type {…}` / 逐绑定
 * `import { type A }`）一律放行；其余形态（值导入、值 re-export、default/
 * namespace、side-effect、动态 import、require、export *）全部记为违规。
 */
const APP_SDK_SPEC = String.raw`@ginkgolab/app-sdk[^"']*`;

const RUNTIME_APP_SDK_PATTERNS: RegExp[] = [
  // 命名 import / export-from（多行块亦可；group 判定在 findRuntimeAppSdkImports 内完成）
  new RegExp(
    String.raw`(?:^|[\n;])((?:import|export)(?:\s+type\b)?)\s*\{([^}]*)\}\s*from\s*["'](${APP_SDK_SPEC})["']`,
    "g"
  ),
  // default / namespace
  new RegExp(String.raw`(?:^|[\n;])import\s+(?!type\b)\*\s+as\s+[A-Za-z_$][\w$]*\s+from\s*["']${APP_SDK_SPEC}["']`, "g"),
  new RegExp(String.raw`(?:^|[\n;])import\s+(?!type\b)[A-Za-z_$][\w$]*\s+from\s*["']${APP_SDK_SPEC}["']`, "g"),
  new RegExp(String.raw`(?:^|[\n;])import\s+(?!type\b)[A-Za-z_$][\w$]*\s*,\s*(?:\{|\*\s+as)`, "g"),
  // side-effect
  new RegExp(String.raw`(?:^|[\n;])import\s*["']${APP_SDK_SPEC}["']`, "g"),
  // export *
  new RegExp(String.raw`(?:^|[\n;])export\s+\*\s+from\s*["']${APP_SDK_SPEC}["']`, "g"),
  // 动态 import / require
  new RegExp(String.raw`import\s*\(\s*["']${APP_SDK_SPEC}`, "g"),
  new RegExp(String.raw`require\s*\(\s*["']${APP_SDK_SPEC}`, "g"),
];

/** 命名绑定块中是否存在非 type 前缀绑定（`import { type A, B }` → B 为值绑定） */
function hasValueBinding(bindingBlock: string): boolean {
  return bindingBlock
    .split(",")
    .map((b) => b.trim())
    .filter((b) => b.length > 0)
    .some((b) => !/^type\s/.test(b));
}

async function findRuntimeAppSdkImports(dir: string): Promise<Offense[]> {
  const files = await collectFiles(dir);
  const offenses: Offense[] = [];
  for (const file of files) {
    // 守卫执法面 = 发行源码（非测试）：测试属 dev-only 面，不进包产物
    if (isTestFile(file)) continue;
    const stripped = stripComments(await fs.readFile(file, "utf-8"));
    for (const re of RUNTIME_APP_SDK_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(stripped)) !== null) {
        // 命名 import/export：有 type 子句（import type {…}）→ 放行；
        // 无 type 子句时逐绑定判定（全部 type 前缀 → 放行）
        if (m[1] !== undefined) {
          if (/\btype\b/.test(m[1])) continue;
          if (!hasValueBinding(m[2] ?? "")) continue;
        }
        // 语句级 pattern 以分隔符开头（^/[\n;]）：m.index 可能落在换行/分号上，
        // 定位行号与摘录文本需跳过该前导分隔符
        const startsWithSep = m[0].startsWith("\n") || m[0].startsWith(";");
        const stmtIndex = m.index + (startsWithSep ? 1 : 0);
        const line = stripped.slice(0, stmtIndex).split("\n").length;
        const text = stripped
          .slice(stmtIndex, stmtIndex + 120)
          .split("\n")[0]
          .trim();
        offenses.push({
          file: path.relative(REPO_ROOT, file),
          line,
          text,
        });
      }
    }
  }
  return offenses;
}

/** 包名封禁的四类 import 形态（static / side-effect / dynamic / require） */
function ringPatterns(pkgName: string): RegExp[] {
  return [
    new RegExp(String.raw`from\s+["']${pkgName}["']`),
    new RegExp(String.raw`^import\s+["']${pkgName}["']`),
    new RegExp(String.raw`\bimport\s*\(\s*["']${pkgName}`),
    new RegExp(String.raw`\brequire\s*\(\s*["']${pkgName}`),
  ];
}

describe("依赖环守卫（RFC T0.6 §7 / F1.7 归属冻结）", () => {
  it("app-kit src/** 全部源文件零 @ginkgolab/datasources import（F1.7/D1：app-kit 零 datasources 职责）", async () => {
    const offenses = await scanLines(
      path.join(REPO_ROOT, "packages/ginkgo-app-kit/src"),
      ringPatterns("@ginkgolab/datasources")
    );
    expect(
      offenses,
      [
        "app-kit 出现 @ginkgolab/datasources import（违反 F1.7/D1：应用消费数据源",
        "唯一出口是 @ginkgolab/datasources/session 直连，app-kit 不聚合 datasources）：",
        format(offenses),
      ].join("\n")
    ).toEqual([]);
  });

  it("datasources 包零 @ginkgolab/app-kit import（F1.7/K2：能力包 → app-kit 反向禁止）", async () => {
    const offenses = await scanLines(PKG_ROOT, ringPatterns("@ginkgolab/app-kit"));
    expect(
      offenses,
      [
        "datasources 出现 @ginkgolab/app-kit import（能力包反向依赖聚合位，",
        "破坏 K2 白名单单向）：",
        format(offenses),
      ].join("\n")
    ).toEqual([]);
  });

  it("session 子出口（契约一 adapter 面）app-sdk 仅限 type-only（F1.7 核心面）", async () => {
    const offenses = await findRuntimeAppSdkImports(path.join(PKG_ROOT, "src/session"));
    expect(
      offenses,
      [
        "session 子出口出现 @ginkgolab/app-sdk 运行时 import（协议住 app-sdk、",
        "adapter 住 datasources 的 F1.7 核心面要求仅 type-only 引用）：",
        format(offenses),
      ].join("\n")
    ).toEqual([]);
  });

  // lead 裁决（2026-12-25）：「datasources 全包 app-sdk 零运行时 import」
  // **不是** F1.7 契约——五原则依赖方向为 壳→应用→能力(L2)→协议(L0)，
  // L2 运行时消费 L0 平台基建（secrets/package-resolution）本就合法；
  // F1.7 真实契约 = app-kit↔datasources 零依赖环（守卫 1/2）+
  // session adapter 面 type-only（守卫 3）+ 本守卫：本架构优化**新增模块**
  // （gateway/policy、gateway/executor）保持零 app-sdk 依赖（RFC F2.10 归属）。
  // 存量 3 处值导入（config.ts secrets / duckdbLoader package-resolution /
  // queryRows deprecated re-export）为合法 L0 消费，非债务；queryRows
  // deprecated re-export 可在下次 major 顺手清理（可选项，非义务）。
  it("本架构优化新增模块（gateway/policy + gateway/executor）零 app-sdk 依赖（F2.10 归属冻结）", async () => {
    const targets = [
      path.join(PKG_ROOT, "src", "gateway", "policy.ts"),
      path.join(PKG_ROOT, "src", "gateway", "executor.ts"),
    ];
    const offenses: Offense[] = [];
    for (const file of targets) {
      offenses.push(
        ...(await findRuntimeAppSdkImports(path.dirname(file))).filter(
          (o) => o.file === file
        )
      );
    }
    expect(
      offenses,
      [
        "新增执行器模块出现 @ginkgolab/app-sdk 运行时 import（F2.10：policy/executor 全部住 datasources L2、零 app-sdk 依赖）：",
        format(offenses),
      ].join("\n")
    ).toEqual([]);
  });
});
