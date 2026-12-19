import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { EXTERNAL_APP_PACKAGES } from "./apps/contractAllowlist";

/**
 * 架构守卫（可执行断言）。
 *
 * 把 AGENTS.md 里的三条底座原则变成 CI 会跑的测试，而不是靠 code review 记得：
 *   1. 宿主零应用领域语义（`src/**` 不得出现具体应用的厂商关键词）；
 *   2. 存储根唯一（`src/**` 不得再自己拼 `cwd + data/config`）；
 *   3. 依赖单向（应用包/能力包不得 import 宿主 `@/`）。
 *
 * 之所以用测试而不是 eslint 规则：这些是**跨文件、跨目录**的约束，
 * 用 AST 规则表达成本高且易误报；一次目录遍历足够，且失败信息能直接给出文件行。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".git",
  "coverage",
  ".dsh-browser",
]);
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

/** 扫描给定目录下命中任一模式的行 */
async function scan(
  dir: string,
  patterns: RegExp[],
  options: {
    skipTests?: boolean;
    skip?: (file: string) => boolean;
    /** 跳过注释行（`//` / `*` 开头）——注释里引用历史路径是合法文档，不是分发路径 */
    ignoreComments?: boolean;
  } = {}
): Promise<Offense[]> {
  const files = await collectFiles(dir);
  const offenses: Offense[] = [];

  for (const file of files) {
    if (options.skipTests && isTestFile(file)) continue;
    if (options.skip?.(file)) continue;

    const content = await fs.readFile(file, "utf-8");
    content.split("\n").forEach((line, index) => {
      if (options.ignoreComments) {
        const text = line.trim();
        if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) return;
      }
      if (patterns.some((re) => re.test(line))) {
        offenses.push({
          file: path.relative(REPO_ROOT, file),
          line: index + 1,
          text: line.trim().slice(0, 120),
        });
      }
    });
  }
  return offenses;
}

function format(offenses: Offense[]): string {
  return offenses
    .map((o) => `  ${o.file}:${o.line}  ${o.text}`)
    .join("\n");
}

describe("架构守卫", () => {
  it("宿主 src/ 不得包含具体应用的厂商关键词（语义声明化）", async () => {
    // 只拦「内嵌进逻辑的厂商 CLI 名」。UI 文案里举例（如 MCP 支持的第三方系统）
    // 属于面向用户的说明，不构成平台对某个应用的耦合，故不纳入本守卫。
    const offenses = await scan(
      path.join(REPO_ROOT, "src"),
      [/claude[_-]design/i, /claude[_-]data/i],
      { skipTests: true }
    );

    expect(offenses, `宿主层出现应用领域语义：\n${format(offenses)}`).toEqual([]);
  });

  it("能力协商与平台探测文件不得执行外部命令（外部依赖由应用自治探测）", async () => {
    // 平台能力的进程内探测实现在 platformCapabilityProbes.ts——按文件名清单扫描，
    // 新增探测实现文件必须加入本清单（防止探测逻辑绕开红线）。
    const neutralityFiles = [
      "src/lib/apps/capabilityNegotiator.ts",
      "src/lib/apps/platformCapabilityProbes.ts",
    ];

    // 曾经的违规形态：宿主里 if (cap === "…cli") { await hasCommand("…") }
    // 现在这里只做「平台能力判定 + 调度应用的 healthCheck + 进程内元数据探测」
    for (const relPath of neutralityFiles) {
      const source = await fs.readFile(path.join(REPO_ROOT, relPath), "utf-8");
      expect(
        source,
        `${relPath} 出现外部命令执行（红线：外部依赖由应用自治探测）`
      ).not.toMatch(/execFile|execSync|spawn\(|["']which["']/);
    }
  });

  it("宿主 src/ 不得自己拼 cwd + data/config（存储根唯一出口）", async () => {
    const offenses = await scan(
      path.join(REPO_ROOT, "src"),
      [/process\.cwd\(\)[^\n]*["'](data|config)["']/],
      {
        skipTests: true,
        // storagePaths 是唯一允许解析根目录的地方（含历史布局兼容）
        skip: (file) => file.endsWith(path.join("src", "lib", "storagePaths.ts")),
      }
    );

    expect(
      offenses,
      `存储路径必须经 src/lib/storagePaths.ts：\n${format(offenses)}`
    ).toEqual([]);
  });

  it("应用/能力包的服务端依赖定位不得直连 createRequire(import.meta.url)（须走 L0 定位器）", async () => {
    // Next/Turbopack 会把应用/能力包源码打进 .next chunk：import.meta.url 不再是包位置，
    // 静态 require.resolve 还可能被改写成内部模块 id。统一走 @ginkgolab/app-sdk/package-resolution。
    const packagesDir = path.join(REPO_ROOT, "packages");
    const targets = [path.join(REPO_ROOT, "packages/apps")];
    for (const entry of await fs.readdir(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith("ginkgo-")) {
        targets.push(path.join(packagesDir, entry.name, "src"));
      }
    }
    const offenses: Offense[] = [];
    for (const target of targets) {
      offenses.push(
        ...(await scan(target, [/createRequire\s*\(\s*import\.meta\.url\s*\)/], {
          skipTests: true,
          skip: (file) => file.endsWith(path.join("ginkgo-app-sdk", "src", "packageResolution.ts")),
          ignoreComments: true,
        }))
      );
    }
    expect(
      offenses,
      `请改用 @ginkgolab/app-sdk/package-resolution 的 resolvePackageRoot：\n${format(offenses)}`
    ).toEqual([]);
  });

  it("应用包与能力包不得 import 宿主 @/（依赖单向）", async () => {
    const targets = [
      "packages/ginkgo-llm/src",
      "packages/ginkgo-harness-core/src",
      "packages/ginkgo-datasources/src",
      "packages/ginkgo-sandbox/src",
      "packages/ginkgo-browser/src",
      "packages/ginkgo-diagram/src",
      "packages/ginkgo-chart-spec/src",
      "packages/ginkgo-components/src",
      "packages/ginkgo-models/src",
      "packages/apps/app-general/src",
    ];

    const all: Offense[] = [];
    for (const target of targets) {
      all.push(
        ...(await scan(path.join(REPO_ROOT, target), [/from ["']@\//], {
          skipTests: true,
        }))
      );
    }

    expect(all, `包内穿透宿主路径：\n${format(all)}`).toEqual([]);
  });

  it("源码不得 import 被 gitignore 的运行期目录（config/ 与 data/）", async () => {
    // config/ 与 data/ 是本机运行期数据目录（含用户密钥、会话），必须 gitignore；
    // 一旦被当作模块 import，全新克隆与 CI 会直接失败（真实踩过：config/apps.json）。
    const targets = ["src", "packages"];
    const all: Offense[] = [];
    for (const target of targets) {
      all.push(
        ...(await scan(
          path.join(REPO_ROOT, target),
          [/from\s+["'][^"']*\/(config|data)\/[^"']*\.(json|ts)["']/],
          { skipTests: true }
        ))
      );
    }

    expect(
      all,
      `运行期目录不得作为模块 import（种子请放进 src/ 下的常量）：\n${format(all)}`
    ).toEqual([]);
  });

  it("runtimeServers 零 appId 字面量（组合根坍缩为注册表透传，Phase 4）", async () => {
    const file = path.join(REPO_ROOT, "src/lib/apps/runtimeServers.ts");
    const content = await fs.readFile(file, "utf-8");
    const APP_ID_LITERALS = /["'](analytics|general|design|ppt|video)["']/;
    const offenses: string[] = [];
    content.split("\n").forEach((line, index) => {
      const text = line.trim();
      // 跳过纯注释行（注释里讨论历史分支不算代码语义）
      if (text.startsWith("//") || text.startsWith("*")) return;
      if (APP_ID_LITERALS.test(line)) {
        offenses.push(`  src/lib/apps/runtimeServers.ts:${index + 1}  ${text.slice(0, 120)}`);
      }
    });
    expect(
      offenses,
      `runtimeServers.ts 出现 appId 字面量（组合根必须零 appId 分支）：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("宿主装配链不得静态 import 应用包（唯一白名单：dev 源码通道两文件）", async () => {
    // 单一应用模型 Phase 4：registry/runtimeServers/bootstrap/packageManager
    // 不携带任何具体应用的静态导入——应用代码进宿主 bundle 的合法位置仅
    // workspaceAppsDev.ts（client 安全面，index 定义）与
    // workspaceAppsInstallDev.ts（server 富化面，bootstrap 服务端专属）。
    const ALLOWED = new Set([
      path.join(REPO_ROOT, "src/lib/apps/workspaceAppsClientDev.ts"),
      path.join(REPO_ROOT, "src/lib/apps/workspaceAppsInstallDev.ts"),
    ]);
    const targets = [
      "src/lib/apps/registry.ts",
      "src/lib/apps/runtimeServers.ts",
      "src/lib/apps/bootstrap.ts",
      "src/lib/apps/packageManager.ts",
      "src/lib/apps/seedInstaller.ts",
      "src/lib/apps/appConfigServer.ts",
      // 应用安装/更新装配链新增成员（同一「不得静态 import 应用包」白名单约束）
      "src/lib/apps/pluginTree.ts",
      "src/lib/apps/appUpdater.ts",
      "src/lib/apps/appHandshake.ts",
      "src/lib/apps/appTreeLocks.ts",
      "src/lib/apps/envCheckRunner.ts",
      "src/lib/apps/appInstallGate.ts",
      "src/lib/apps/updateCheck.ts",
    ];
    const offenses: string[] = [];
    for (const rel of targets) {
      if (ALLOWED.has(path.join(REPO_ROOT, rel))) continue;
      const content = await fs.readFile(path.join(REPO_ROOT, rel), "utf-8");
      content.split("\n").forEach((line, index) => {
      // @ginkgolab/app-sdk 是 L0 协议包（允许全层引用），只拦具体应用包
      if (/from\s+["']@ginkgolab\/app-(?!sdk)/.test(line)) {
          offenses.push(`  ${rel}:${index + 1}  ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(
      offenses,
      `装配链出现静态应用包导入：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("client 安全面不得拖 server 依赖图（workspaceAppsDev 禁止 install 导入）", async () => {
    // registry.ts 会被客户端组件链 import（ChatDashboard 首屏目录）——
    // workspaceAppsDev 一旦引入 install 定义（server 依赖图），pg/duckdb
    // 会被拖进浏览器 bundle（next build 即失败，Phase 4 实测）。
    // install 导入只允许出现在 workspaceAppsInstallDev.ts（bootstrap 专属）。
    const clientSafeFile = path.join(REPO_ROOT, "src/lib/apps/workspaceAppsClientDev.ts");
    const content = await fs.readFile(clientSafeFile, "utf-8");
    const offenses: string[] = [];
    content.split("\n").forEach((line, index) => {
      if (/@ginkgolab\/app-[^"']*\/install/.test(line)) {
        offenses.push(
          `  src/lib/apps/workspaceAppsClientDev.ts:${index + 1}  ${line.trim().slice(0, 120)}`
        );
      }
    });
    expect(
      offenses,
      `client 安全面出现 install 导入（会拖 server 依赖图进浏览器 bundle）：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("analytics 领域 REST 旧路由已删除（Phase 5 接缝化收编）", async () => {
    // Phase 5：dashboards/methodology 面迁入 @ginkgolab/app-analytics 的
    // httpHandlers 接缝（宿主 catch-all /api/apps/analytics/[...path] 分发）。
    // 旧宿主路由文件必须删除（每残留一个就是一条绕过接缝的旁路）。
    // /api/usage 保留：用量台账是宿主编排状态（harness costLedger），
    // 非 analytics 领域逻辑——见 Phase 5 报告的实现差异说明。
    const gone = [
      "src/app/api/dashboards",
      "src/app/api/methodology",
    ];
    const leftovers = [];
    for (const dir of gone) {
      try {
        await fs.access(path.join(REPO_ROOT, dir));
        leftovers.push(dir);
      } catch {
        // 已删除（期望态）
      }
    }
    expect(leftovers, `analytics 领域旧路由残留: ${leftovers.join(", ")}`).toEqual([]);

    // 源码（含客户端钩子/组件）不得直连旧命名空间——统一走
    // /api/apps/<hostAppId>/[...path]（catch-all 分发）。
    // **扫描范围含 packages/**：Phase 5 的 SpecChart 硬编码默认端点正是
    // 漏在 packages/ 里（宿主 src 扫不到），导致筛选联动向已删除路由 POST。
    const offenses = await scan(
      path.join(REPO_ROOT, "src"),
      [/["'`]\/api\/dashboards/, /["'`]\/api\/methodology/],
      { ignoreComments: true }
    );
    offenses.push(
      ...(await scan(
        path.join(REPO_ROOT, "packages"),
        [/["'`]\/api\/dashboards/, /["'`]\/api\/methodology/],
        {
          ignoreComments: true,
          skip: (file) => file.includes(`${path.sep}dist${path.sep}`),
        }
      ))
    );
    expect(
      offenses,
      `源码直连 analytics 旧 REST 命名空间：\n${format(offenses)}`
    ).toEqual([]);
  });

  it("运行时 shim 只允许一份（@ginkgolab/app-build），应用内不得再存副本", async () => {
    // shim 的符号面必须与宿主 clientRuntimeBridge 严格同源：复制一份就必然漂移
    // （历史：ppt/video/analytics 三份 reactLang 已不同步）。唯一实现已收敛到
    // @ginkgolab/app-build（随包分发，官方应用与外仓应用共用）。
    const shared = path.join(REPO_ROOT, "packages/ginkgo-app-build/shims");
    for (const file of ["react.ts", "jsxRuntime.ts", "reactLang.ts"]) {
      await expect(
        fs.access(path.join(shared, file)).then(() => true)
      ).resolves.toBe(true);
    }
    const offenders: string[] = [];
    for (const app of await fs.readdir(path.join(REPO_ROOT, "packages/apps"))) {
      const dup = path.join(REPO_ROOT, "packages/apps", app, "src/shims");
      try {
        await fs.access(dup);
        offenders.push(`packages/apps/${app}/src/shims`);
      } catch {
        // 期望态：不存在
      }
    }
    expect(
      offenders,
      `运行时 shim 出现副本（应改用 @ginkgolab/app-build/shims）：\n${offenders.join("\n")}`
    ).toEqual([]);
  });

  it("dev 通道双面映射必须同键集（静态映射取代 Next alias 的守卫）", async () => {
    // Phase 5 实施差异：dev 源码通道用两份显式静态映射（client 面 index 定义 /
    // server 面 install 定义）替代计划里的 Next alias——新增应用若只改一侧，
    // 会得到"服务端有工具、客户端没插槽"或反之的半瘫应用，且只有点到才发现。
    const extractKeys = async (rel: string): Promise<string[]> => {
      const content = await fs.readFile(path.join(REPO_ROOT, rel), "utf-8");
      const keys = [...content.matchAll(/"(@ginkgolab\/app-[a-z0-9-]+)":/g)].map(
        (m) => m[1]
      );
      return [...new Set(keys)].sort();
    };
    const clientKeys = await extractKeys("src/lib/apps/workspaceAppsClientDev.ts");
    const serverKeys = await extractKeys("src/lib/apps/workspaceAppsInstallDev.ts");
    expect(clientKeys.length, "client 面映射为空（正则漂移？）").toBeGreaterThan(0);
    expect(
      serverKeys,
      `dev 通道两侧映射键集不一致：\n  client = ${clientKeys.join(", ")}\n  server = ${serverKeys.join(", ")}`
    ).toEqual(clientKeys);
  });

  it("宿主数据源路由面不得 import 应用包（§4.1 反向污染防倒退）", async () => {
    // Phase 3 坍缩后 /api/datasources/** 与 /api/cross-source 只挂载 L2
    // 工厂（@ginkgolab/datasources/http）——原「路由反向 import analytics
    // 领域逻辑」（resolveCrossSourcePairs / getDistinctValues / 跨源厚路由）
    // 已随下沉消除。本守卫防止同形态污染回潮。
    const offenses = await scan(path.join(REPO_ROOT, "src/app/api/datasources"), [
      /@ginkgolab\/app-/,
    ]);
    offenses.push(
      ...(await scan(path.join(REPO_ROOT, "src/app/api/cross-source"), [
        /@ginkgolab\/app-/,
      ]))
    );
    // 薄壳自身的挂载模块（src/lib/datasourcesHttp）同样不得引应用包
    offenses.push(
      ...(await scan(path.join(REPO_ROOT, "src/lib"), [/@ginkgolab\/app-/], {
        skip: (file) => !file.startsWith(path.join(REPO_ROOT, "src/lib/datasourcesHttp")),
      }))
    );

    expect(
      offenses,
      `宿主数据源路由面出现应用包引用：\n${format(offenses)}`
    ).toEqual([]);
  });

  it("宿主数据源表单必须覆盖能力包声明的全部 dbType（防止双处维护漂移）", async () => {
    const dsSource = await fs.readFile(
      path.join(REPO_ROOT, "packages/ginkgo-datasources/src/index.ts"),
      "utf-8"
    );
    const uiSource = await fs.readFile(
      path.join(REPO_ROOT, "src/components/chat/datasources/DatasourceSettings.tsx"),
      "utf-8"
    );

    const declared = new Set(
      [...dsSource.matchAll(/SUPPORTED_DB_TYPES = \[([\s\S]*?)\] as const/g)].flatMap((m) =>
        [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1])
      )
    );
    expect(declared.size).toBeGreaterThan(0);

    // UI 的 DB_TYPE_LABEL_KEYS 是 Record<SupportedDbType, MessageKey>：提取其键与词条键
    // （界面文案已迁入词条表，label 本身不再写在组件里——守卫改为「键覆盖 + 词条存在」双查）
    const labelEntries = [
      ...uiSource.matchAll(/DB_TYPE_LABEL_KEYS[^{]*\{([\s\S]*?)\};/g),
    ].flatMap((m) => [...m[1].matchAll(/^ {2}([a-z]+):\s*"([^"]+)"/gm)].map((x) => [x[1], x[2]] as const));
    const labelled = new Set(labelEntries.map(([dbType]) => dbType));

    const missing = [...declared].filter((v) => !labelled.has(v));
    expect(
      missing,
      `能力包新增了 dbType 但宿主表单缺 label：${missing.join(", ")}——请在 DB_TYPE_LABEL_KEYS 补充`
    ).toEqual([]);

    // 第二层：每个 dbType 指向的词条键必须真的存在于中文词条表（否则界面会退化成键名）
    const zhSource = await fs.readFile(path.join(REPO_ROOT, "src/i18n/zh-CN.ts"), "utf-8");
    const missingMessages = labelEntries
      .filter(([, key]) => !zhSource.includes(`"${key}":`))
      .map(([dbType, key]) => `${dbType}→${key}`);
    expect(
      missingMessages,
      `DB_TYPE_LABEL_KEYS 指向的词条缺失：${missingMessages.join(", ")}——请在 src/i18n/zh-CN.ts 补充`
    ).toEqual([]);
  });

  it("安装/更新接口的门禁开关必须存在（防止有人把高危能力改成默认开启）", async () => {
    // 安装与更新共用 appInstallGate 闸门——两路由都必须经它走三重门禁，
    // 闸门模块持有开关/令牌/默认关闭的全部安全决策（改动必须在 review 中显式讨论）
    const gatePath = path.join(REPO_ROOT, "src/lib/apps/appInstallGate.ts");
    const gateSource = await fs.readFile(gatePath, "utf-8");
    expect(gateSource).toContain("GINKGO_ALLOW_APP_INSTALL");
    expect(gateSource).toContain("GINKGO_APP_INSTALL_TOKEN");
    expect(gateSource).toContain("x-ginkgo-install-token");
    expect(gateSource).toMatch(/!==\s*["']1["']/);

    for (const rel of [
      "src/app/api/apps/install/route.ts",
      "src/app/api/apps/[appId]/update/route.ts",
    ]) {
      const source = await fs.readFile(path.join(REPO_ROOT, rel), "utf-8");
      expect(
        source,
        `${rel} 必须经 assertAppInstallGate 走共享闸门（不得绕过或内联旁路）`
      ).toContain("assertAppInstallGate");
    }
  });

  it("宿主 src/lib 不得出现 appId 字面量（组合根唯一；白名单：registry / defaultAppsConfig）", async () => {
    // 为什么单独一条：`workspaceStore` 曾把默认工作区硬编码成 appId "general"，
    // 用户卸掉 general 后默认工作区悬空。装配链守卫只覆盖 registry/runtimeServers/
    // bootstrap/packageManager/seedInstaller，`src/lib` 其余共享模块此前无约束。
    const ALLOWED = new Set([
      path.join(REPO_ROOT, "src/lib/apps/registry.ts"),
      path.join(REPO_ROOT, "src/lib/apps/defaultAppsConfig.ts"),
    ]);
    // 应用 id 从 packages/apps 目录名反推（新增应用自动纳入，无需改守卫）
    const appIds = (await fs.readdir(path.join(REPO_ROOT, "packages/apps")))
      .filter((name) => name.startsWith("app-"))
      .map((name) => name.slice("app-".length));
    expect(appIds.length, "未发现任何应用包——守卫路径失配").toBeGreaterThan(0);

    const files = await collectFiles(path.join(REPO_ROOT, "src/lib"));
    const offenders: string[] = [];
    for (const file of files) {
      if (isTestFile(file) || ALLOWED.has(file)) continue;
      const lines = (await fs.readFile(file, "utf-8")).split("\n");
      lines.forEach((line, index) => {
        const trimmed = line.trim();
        // 跳过注释（含块注释起始行与续行）；注释里出现应用名不算耦合
        if (
          trimmed.startsWith("//") ||
          trimmed.startsWith("*") ||
          trimmed.startsWith("/*")
        ) {
          return;
        }
        // 只认"整段字符串就是一个应用 id"，避免误报注释文本与变量名
        for (const id of appIds) {
          if (new RegExp(`["'\`]${id}["'\`]`).test(line)) {
            offenders.push(
              `${path.relative(REPO_ROOT, file)}:${index + 1}  ${trimmed.slice(0, 100)}`
            );
          }
        }
      });
    }
    expect(
      offenders,
      [
        "宿主 src/lib 出现了 appId 字面量——应用身份必须来自注册表（DEFAULT_APP_ID / getOrDefault / manifest）。",
        ...offenders,
      ].join("\n")
    ).toEqual([]);
  });

  it("根文档与脚本不得引用已迁出 workspace 的 @ginkgolab 包（外仓迁移残留守卫）", async () => {
    // 背景：app-analytics / ppt / video / design 已迁出至外仓 ginkgo-apps 单仓。
    // 架构守卫防的是代码回潮，防不了文档/脚本回潮——而 README / AGENTS / 根
    // package.json 恰是新人与 agent 建立包边界心智的第一入口，过期引用会让
    // 「两份事实来源」从文档面复发（eval:tier-b 指向不存在的 filter 即前车之鉴）。
    // 规则：扫描三个入口文件的 @ginkgolab/* 引用；不在 workspace 实际包集合内、
    // 且不在外仓白名单内的引用 → 失败。外仓白名单仅限 npm 安装/种子说明场景。
    const workspacePkgs = new Set<string>();
    for (const dir of ["packages", "packages/apps"]) {
      const entries = await fs.readdir(path.join(REPO_ROOT, dir), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const pkg = JSON.parse(
            await fs.readFile(
              path.join(REPO_ROOT, dir, entry.name, "package.json"),
              "utf-8"
            )
          );
          if (typeof pkg.name === "string") workspacePkgs.add(pkg.name);
        } catch {
          // 无 package.json 的目录（如 seeds 组装产物）跳过
        }
      }
    }
    // 外仓已发布包：单一事实来源在 contractAllowlist.EXTERNAL_APP_PACKAGES
    // （新增外仓迁出包只需在那里登记，此处与文档守卫自动同步）
    const EXTERNAL_ALLOWED = EXTERNAL_APP_PACKAGES;
    const targets = ["package.json", "README.md", "AGENTS.md"].map((f) =>
      path.join(REPO_ROOT, f)
    );
    const offenders: string[] = [];
    for (const file of targets) {
      const lines = (await fs.readFile(file, "utf-8")).split("\n");
      lines.forEach((line, index) => {
        for (const m of line.matchAll(/@ginkgolab\/[a-z0-9-]+/g)) {
          const name = m[0];
          // 通配写法（如 @ginkgolab/app-*@0.4.5）不是具体包引用，跳过
          if (name.endsWith("-")) continue;
          if (workspacePkgs.has(name) || EXTERNAL_ALLOWED.has(name)) continue;
          offenders.push(
            `${path.relative(REPO_ROOT, file)}:${index + 1}  ${name}  ${line.trim().slice(0, 90)}`
          );
        }
      });
    }
    expect(
      offenders,
      [
        "根文档/脚本出现了已迁出 workspace 的包引用——外仓包只能以 npm 安装形态描述，",
        "不得出现仓内路径（packages/apps/<name>）或本地脚本入口；",
        "若为新增外仓包，请在 src/lib/apps/contractAllowlist.ts 登记 EXTERNAL_APP_PACKAGES 白名单。",
        ...offenders,
      ].join("\n")
    ).toEqual([]);
  });
});
