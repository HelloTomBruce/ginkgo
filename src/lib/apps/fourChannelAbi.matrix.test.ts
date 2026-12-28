// @vitest-environment node
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 四装载通道 × ABI/包形态 × 执行入口 × Plan/Build 档位 端到端矩阵
 * （TASK-120 · 阶段 3 收口卡 · RFC-2 F4.x/F6.x 逐格执法验证）
 *
 * 契约事实来源（只读消费，本文件不承载任何执法语义）：
 *   - tasks/phase0/T0.3-entry-permission-mode-approval-matrix.md §2 四通道信任梯度表；
 *   - tasks/phase0/T0.5-default-deny-strip-inventory.json 逐通道 expectedUnderEmptyGrants；
 *   - src/lib/apps/executionGate.ts（117/118 单一 evaluator）· permissionGate.ts（116
 *     strict 工具门禁）· appGrants.ts（114 grants 权威）· trustClass.ts（115 通道标注
 *     + G10 种子 id 保护区）· app-sdk contracts/approval.ts evaluator（119）·
 *     appHandshake.ts 校验段（119 安装期拒绝不降级）。
 *
 * 矩阵维度与格子编号（M01–M29，逐格对应 tasks/phase0/T3.8-four-channel-abi-matrix.md）：
 *   通道维  ① seed（种子清单+sha256 → seedInstaller 真实预装）
 *           ② dev workspace（白名单源码 → bootstrap dev 段真实注册）
 *           ③ dev-link（GINKGO_DEV_APPS=1 + GINKGO_DEV_APP_PATHS → devAppLoader 真实装载）
 *           ④ npm/tarball（临时 GINKGO_HOME + npm pack 真实 tarball → installPackage，updateFlow 模式）
 *   ABI 维  新版包（permissions+toolPermissions+actionPolicies+httpHandlers policy 声明齐全，
 *           video 形态）vs 旧版包（无声明，analytics/general 旧形态本地 fixture）。
 *   入口维  模型工具装配（gateAppTools）· action RPC（真实 action 路由）· 应用 HTTP
 *           catch-all（真实 [...path] 路由）· 受保护通道（channelsFor：storage/mcp）。
 *   档位维  Plan / Build。
 *
 * 真实度分级（环境受限项如实标注，不假装已验证）：
 *   - **真实集成**：seed / dev-link / npm 三通道的装载→注册→grants 物化→四入口执法
 *     全链路（临时 GINKGO_HOME，真实盘上状态，路由与门禁零 mock——仅 sessionStore/
 *     workspaceResolver 两处非执法面按既有基线测试模式隔离）；
 *   - **mock+标注**：dev-workspace 通道的 action/HTTP 入口格（M21）——装载白名单被
 *     架构守卫硬编码为 @ginkgo/app-general（宿主装配链唯一静态导入白名单），无法以
 *     fixture 包走真实装载；trust 标注按 bootstrap.ts:145 同款做法注入，入口执法面
 *     （路由/evaluator/grants）仍是真实消费；
 *   - **范围外**：客户端插件 IIFE 求值（jsdom+vm）归 TASK-130——本文件客户端面只测
 *     桥接层（clientRuntimeBridge action 归一 envelope，M29）；真实外仓 analytics/video
 *     包不在本仓，以同形态本地 fixture 构造（形态逐字段对照 T0.5 清单）。
 *
 * 边界纪律：本文件不修改任何执法实现；发现执法面真实 bug → 报告并标注 it.fails。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as actionPOST } from "@/app/api/apps/[appId]/action/route";
import {
  GET as catchAllGET,
  POST as catchAllPOST,
} from "@/app/api/apps/[appId]/[...path]/route";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";
import {
  checkAppCompatibility,
  CLIENT_RUNTIME_ABI_VERSION,
  currentHostRuntime,
  PLATFORM_APP_API_VERSION,
} from "@ginkgolab/app-sdk";
import { PUBLISHED_PACKAGES, PUBLISH_LAYERS, SEED_PACKAGES } from "../../../scripts/published-packages.mjs";
import { AppPackageManager } from "./packageManager";
import { preinstallSeedApps } from "./seedInstaller";
import { bootstrapApps, resetAppsBootstrapForTesting } from "./bootstrap";
import { appRegistry } from "./registry";
import {
  loadAppsConfig,
  saveAppsConfig,
} from "./appConfigServer";
import { GRANTS_FIELD_KEYS, loadAppsState, mutateAppsState, type AppRuntimeStateEntry } from "./appStateStore";
import { readAppGrants, reconcileAppGrants } from "./appGrants";
import { gateAppTools } from "./permissionGate";
import { channelsFor, storageChannelFor } from "./appContextChannels";
import {
  clearTrustAnnotations,
  getTrustClass,
  recordTrustClass,
} from "./trustClass";
import { listDevLinks, resetDevLinksForTesting } from "./devLinks";
import { appPackageDir } from "./pluginTree";
import { createAppApiClient } from "./clientRuntimeBridge";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";

// npm pack / npm install 用例耗时统一放宽（updateFlow.test 同款纪律）
vi.setConfig({ testTimeout: 60_000, hookTimeout: 300_000 });

const hasTool = (cmd: string, args: string[]): boolean => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const canPack = hasTool("npm", ["--version"]) && hasTool("tar", ["--version"]);

// ─── 非执法面隔离（既有基线测试模式）：会话归属 + 工作区解析 ───
const { sessions } = vi.hoisted(() => ({ sessions: new Map<string, string>() }));

vi.mock("@/lib/sessionStore", () => ({
  sessionStore: {
    get: vi.fn(async (id: string) => {
      const appId = sessions.get(id);
      return appId ? { id, appId } : null;
    }),
  },
}));

vi.mock("@/lib/workspaceResolver", () => ({
  resolveWorkspaceForSession: vi.fn(async () => ({
    sandboxDir: "/tmp/ginkgo-matrix-sandbox",
  })),
}));

// ─── fixture 形态常量（逐字段对照 T0.5 清单的 video / analytics / general 形态）───

/** 新包（video 形态）权限：general 四权限（TASK-116 §10.1 最小声明）+ app.storage
 *  （fixture 扩展格：为受保护通道门禁提供可断言的已授权权限，video 真实清单无此项） */
const NEW_PKG_PERMISSIONS = [
  "workspace.read",
  "workspace.write",
  "shell.execute",
  "network.outbound",
  "app.storage",
];

/** 新包工具权限映射（video 形态的紧凑代表集：workspace.write/shell.execute/workspace.read 三档） */
const NEW_PKG_TOOL_PERMISSIONS: Record<string, string> = {
  read_file: "workspace.write",
  run_command: "shell.execute",
  video_check: "workspace.read",
};

const FX = {
  videoId: "vidapp",
  videoPkg: "@matrix/app-video",
  legacyId: "legacyapp",
  legacyPkg: "@matrix/app-legacy",
  seedId: "seedapp",
  seedPkg: "@matrix/app-seed",
  badRulesId: "badrules",
  badRulesPkg: "@matrix/app-badrules",
  mlinkId: "mlinkapp",
  mlinkPkg: "@matrix/app-mlink",
  g10SeedId: "g10seed",
} as const;

// ─── fixture 构造（npm pack 真实 tarball / dev-link 真实 ESM 目录；全模块共享一次）───

interface Fixtures {
  root: string;
  videoTarball: string;
  legacyTarball: string;
  badRulesTarball: string;
  /** seed 通道：目录含 manifest.json + 种子 tarball（直接可作 GINKGO_SEEDS_DIR） */
  seedsDir: string;
  seedTarballPath: string;
  /** G10 保护区用：仅含清单条目（保护区 = 清单 id ∪ config seeded 条目 id） */
  g10SeedsDir: string;
  /** dev-link 通道：video 形态 ESM 目录 fixture（换 id 注册格） */
  mlinkDir: string;
  /** dev-link 通道：同 id 种子保留 id 的目录 fixture（G10 拒绝格） */
  g10Dir: string;
}

/** 新包（video 形态）install.mjs 源码：permissions + toolPermissions + actionPolicies
 *  + httpHandlers policy/scope 声明齐全；dispatchAction 回显 ctx 供服务端权威 mode/
 *  execution/通道注入断言 */
function videoShapeSource(id: string, pkg: string, version: string, badApprovalRule = false): string {
  const approvalRule = badApprovalRule
    ? `argsMatch: { field: "target", pattern: "([" }` // 非法正则 → 119 安装期拒绝
    : `argsMatch: { field: "target", pattern: "^prod-" }`;
  return [
    "const manifest = {",
    `  id: "${id}",`,
    `  name: "矩阵视频应用",`,
    `  version: "${version}",`,
    `  package: "${pkg}",`,
    `  permissions: [${NEW_PKG_PERMISSIONS.map((p) => `"${p}"`).join(", ")}],`,
    `  engines: { platform: ">=0.3.0 <0.5.0" },`,
    `  clientAbi: 2,`,
    `  bundledDeps: [],`,
    "};",
    "const echo = async (name, payload, ctx) => ({",
    "  app: manifest.id,",
    "  action: name,",
    "  mode: ctx.mode,",
    "  hasExecution: Boolean(ctx.execution),",
    "  storage: Boolean(ctx.storage),",
    "  mcp: Boolean(ctx.mcp),",
    "});",
    "export default {",
    "  manifest,",
    "  client: {",
    '    welcomeMessage: "矩阵",',
    "    presetQueries: [],",
    "    approvalRules: [",
    "      {",
    '        id: "export-confirm",',
    '        toolName: "video_export",',
    '        riskLevel: "danger",',
    '        title: "导出需确认",',
    `        ${approvalRule},`,
    "      },",
    "    ],",
    "  },",
    "  server: {",
    `    toolPermissions: ${JSON.stringify(NEW_PKG_TOOL_PERMISSIONS)},`,
    "    actionPolicies: {",
    '      video_list_projects: { policyVersion: 1, sideEffect: "read-only", modeScopes: ["plan", "build"], requiredPermissions: ["workspace.read"] },',
    '      video_save_variables: { policyVersion: 1, sideEffect: "mutating", modeScopes: ["build"], requiredPermissions: ["workspace.write"] },',
    '      video_render: { policyVersion: 1, sideEffect: "external", modeScopes: ["build"], requiredPermissions: ["shell.execute"] },',
    '      video_export: { policyVersion: 1, sideEffect: "external", modeScopes: ["build"], requiredPermissions: ["workspace.read"], approvalRuleId: "export-confirm" },',
    "    },",
    "    dispatchAction: echo,",
    '    httpHandlers: [',
    '      { method: "GET", pattern: "projects", scope: "plan", handler: async () => Response.json({ route: "projects" }) },',
    '      { method: "POST", pattern: "renders", policy: { policyVersion: 1, sideEffect: "external", modeScopes: ["build"], requiredPermissions: ["shell.execute"] }, handler: async () => Response.json({ route: "renders" }) },',
    '      { method: "GET", pattern: "bare-metrics", handler: async () => Response.json({ route: "bare-metrics" }) },',
    "    ],",
    "  },",
    "};",
  ].join("\n");
}

/** 旧包（analytics/general 旧形态）install.mjs 源码：无 permissions / 无 toolPermissions /
 *  无 actionPolicies / httpHandlers 全部未声明 scope（analytics 15 条路由的现状投影） */
function legacyShapeSource(id: string, pkg: string, version: string): string {
  return [
    "const manifest = {",
    `  id: "${id}",`,
    `  name: "矩阵旧版应用",`,
    `  version: "${version}",`,
    `  package: "${pkg}",`,
    `  engines: { platform: ">=0.3.0 <0.5.0" },`,
    `  clientAbi: 2,`,
    `  bundledDeps: [],`,
    "};",
    "const echo = async (name, payload, ctx) => ({",
    "  app: manifest.id,",
    "  action: name,",
    "  mode: ctx.mode,",
    "  hasExecution: Boolean(ctx.execution),",
    "  storage: Boolean(ctx.storage),",
    "  mcp: Boolean(ctx.mcp),",
    "});",
    "export default {",
    "  manifest,",
    '  client: { welcomeMessage: "旧版", presetQueries: [] },',
    "  server: {",
    "    dispatchAction: echo,",
    "    httpHandlers: [",
    "      { method: \"GET\", pattern: \"dashboards\", handler: async () => Response.json({ route: \"dashboards\" }) },",
    "      { method: \"POST\", pattern: \"dashboards\", handler: async () => Response.json({ route: \"dashboards-write\" }) },",
    "    ],",
    "  },",
    "};",
  ].join("\n");
}

/** seed×旧包（general 形态）：权限按真实 general 四权限 + app.storage（通道声明注入格）；
 *  无 toolPermissions / 无 actionPolicies / HTTP 路由面为 analytics 式裸 handler
 *  （真实 general 无 httpRoutes——添置最小路由面使 HTTP 入口可测，矩阵文档已标注） */
function seedShapeSource(id: string, pkg: string, version: string): string {
  return [
    "const manifest = {",
    `  id: "${id}",`,
    `  name: "矩阵种子应用",`,
    `  version: "${version}",`,
    `  package: "${pkg}",`,
    `  permissions: [${NEW_PKG_PERMISSIONS.map((p) => `"${p}"`).join(", ")}],`,
    `  engines: { platform: ">=0.3.0 <0.4.0" },`,
    `  clientAbi: 2,`,
    `  bundledDeps: [],`,
    `  clientEntry: "dist/client-runtime.global.js",`,
    "};",
    "const echo = async (name, payload, ctx) => ({",
    "  app: manifest.id,",
    "  action: name,",
    "  mode: ctx.mode,",
    "  hasExecution: Boolean(ctx.execution),",
    "  storage: Boolean(ctx.storage),",
    "  mcp: Boolean(ctx.mcp),",
    "});",
    "export default {",
    "  manifest,",
    '  client: { welcomeMessage: "种子", presetQueries: [] },',
    "  server: {",
    "    dispatchAction: echo,",
    "    httpHandlers: [",
    "      { method: \"GET\", pattern: \"dashboards\", handler: async () => Response.json({ route: \"dashboards\" }) },",
    "      { method: \"POST\", pattern: \"dashboards\", handler: async () => Response.json({ route: \"dashboards-write\" }) },",
    "    ],",
    "  },",
    "};",
  ].join("\n");
}

/** 纯数据 manifestMeta（staged 握手输入）：0.4+ 应用包形态必备（缺它 installPackage
 *  会把 fixture 误判为 legacy 旧构建走后置握手回滚路径）——与 install.mjs 的 manifest
 *  逐字一致（版本身份校验读取） */
function manifestMetaSource(opts: {
  id: string;
  pkg: string;
  version: string;
  permissions?: string[];
  platformRange: string;
}): string {
  const perms = opts.permissions
    ? `permissions: [${opts.permissions.map((p) => `"${p}"`).join(", ")}], `
    : "";
  return (
    `exports.appManifest = { id: "${opts.id}", name: "矩阵", version: "${opts.version}", ` +
    `package: "${opts.pkg}", ${perms}engines: { platform: "${opts.platformRange}" }, ` +
    "clientAbi: 2, bundledDeps: [] };"
  );
}

async function writeFixtureDir(
  root: string,
  name: string,
  pkg: string,
  version: string,
  installSource: string,
  extraFiles: Record<string, string> = {}
): Promise<string> {
  const dir = path.join(root, name);
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: pkg,
      version,
      type: "module",
      exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
    })
  );
  await fs.writeFile(path.join(dir, "dist", "install.mjs"), installSource);
  for (const [file, content] of Object.entries(extraFiles)) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), content);
  }
  return dir;
}

async function writeDevLinkDir(
  root: string,
  name: string,
  pkg: string,
  version: string,
  installSource: string
): Promise<string> {
  // dev-link 装载优先 publishConfig.exports["."]（构建产物形态，devAppLoader 契约）
  const dir = path.join(root, name);
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: pkg,
      version,
      type: "module",
      publishConfig: {
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      },
    })
  );
  await fs.writeFile(path.join(dir, "dist", "install.mjs"), installSource);
  return dir;
}

async function packTarball(dir: string, name: string, root: string): Promise<string> {
  // 每 fixture 独立 pack 目的地——共享目录会让「readdir 找 .tgz」拿到上一个
  // fixture 的产物（真实踩坑：seed 拿到 badrules 的 tarball → 包名不符）
  const destDir = path.join(root, "packed", name);
  await fs.mkdir(destDir, { recursive: true });
  execFileSync("npm", ["pack", dir, "--json", "--pack-destination", destDir], {
    encoding: "utf-8",
    env: { ...process.env, npm_config_cache: NPM_CACHE },
  });
  const filename = fssync.readdirSync(destDir).find((f) => f.endsWith(".tgz"));
  if (!filename) throw new Error(`npm pack 未产出 tarball：${dir}`);
  return path.join(destDir, filename);
}

let FIXTURES: Fixtures | null = null;
async function fixtures(): Promise<Fixtures> {
  if (FIXTURES) return FIXTURES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-matrix-fx-"));

  const meta = (id: string, pkg: string, permissions?: string[], platformRange = ">=0.3.0 <0.5.0") =>
    manifestMetaSource({ id, pkg, version: "1.0.0", ...(permissions ? { permissions } : {}), platformRange });

  const videoTarball = await packTarball(
    await writeFixtureDir(root, "video", FX.videoPkg, "1.0.0", videoShapeSource(FX.videoId, FX.videoPkg, "1.0.0"), {
      "dist/manifestMeta.js": meta(FX.videoId, FX.videoPkg, NEW_PKG_PERMISSIONS),
    }),
    "video",
    root
  );
  const badRulesTarball = await packTarball(
    await writeFixtureDir(
      root,
      "badrules",
      FX.badRulesPkg,
      "1.0.0",
      videoShapeSource(FX.badRulesId, FX.badRulesPkg, "1.0.0", true),
      {
        // staged 握手静态面不提取 client 声明 → 握手通过，finalize 审计段拒绝（119 兜底执法面）
        "dist/manifestMeta.js": meta(FX.badRulesId, FX.badRulesPkg, NEW_PKG_PERMISSIONS),
      }
    ),
    "badrules",
    root
  );
  const legacyTarball = await packTarball(
    await writeFixtureDir(root, "legacy", FX.legacyPkg, "1.0.0", legacyShapeSource(FX.legacyId, FX.legacyPkg, "1.0.0"), {
      "dist/manifestMeta.js": meta(FX.legacyId, FX.legacyPkg),
    }),
    "legacy",
    root
  );

  // seed：tarball + sha256 + 清单（seedUpdateFlow 模式——seedInstaller 按 manifest.file
  // 从 seeds 根读取，tarball 落 seeds 根）
  const seedsDir = path.join(root, "seeds");
  await fs.mkdir(seedsDir, { recursive: true });
  const seedTgz = await packTarball(
    await writeFixtureDir(root, "seed", FX.seedPkg, "1.0.0", seedShapeSource(FX.seedId, FX.seedPkg, "1.0.0"), {
      "dist/client-runtime.global.js": "var __GINKGO_PLUGIN__ = {};\n",
      "dist/manifestMeta.js": meta(FX.seedId, FX.seedPkg, NEW_PKG_PERMISSIONS, ">=0.3.0 <0.4.0"),
    }),
    "seed",
    root
  );
  const seedFilename = path.basename(seedTgz);
  const seedTarballPath = path.join(seedsDir, seedFilename);
  await fs.rename(seedTgz, seedTarballPath);
  const { createHash } = await import("node:crypto");
  const sha256 = createHash("sha256").update(await fs.readFile(seedTarballPath)).digest("hex");
  await fs.writeFile(
    path.join(seedsDir, "manifest.json"),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      apps: [
        {
          id: FX.seedId,
          name: "矩阵种子应用",
          package: FX.seedPkg,
          version: "1.0.0",
          file: seedFilename,
          sha256,
          private: true,
        },
      ],
    })
  );

  // G10 保护区事实来源：仅清单条目（保护区 = 清单 id ∪ config seeded 条目 id，
  // trustClass.computeSeedProtectedIds——无需 tarball 在场）
  const g10SeedsDir = path.join(root, "g10-seeds");
  await fs.mkdir(g10SeedsDir, { recursive: true });
  await fs.writeFile(
    path.join(g10SeedsDir, "manifest.json"),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      apps: [{ id: FX.g10SeedId, file: "unused.tgz", sha256: "0".repeat(64) }],
    })
  );

  const mlinkDir = await writeDevLinkDir(
    root,
    "mlink",
    FX.mlinkPkg,
    "1.0.0",
    videoShapeSource(FX.mlinkId, FX.mlinkPkg, "1.0.0")
  );
  const g10Dir = await writeDevLinkDir(
    root,
    "g10-conflict",
    "@matrix/app-g10",
    "1.0.0",
    videoShapeSource(FX.g10SeedId, "@matrix/app-g10", "1.0.0")
  );

  FIXTURES = {
    root,
    videoTarball,
    legacyTarball,
    badRulesTarball,
    seedsDir,
    seedTarballPath,
    g10SeedsDir,
    mlinkDir,
    g10Dir,
  };
  return FIXTURES;
}

// ─── 测试环境装配（临时 GINKGO_HOME；env/单例逐用例隔离，updateFlow 模式）───

const ORIGINAL_ENV = { ...process.env };
const NPM_CACHE = path.join(os.tmpdir(), "ginkgo-matrix-npm-cache");
let tmpHomes: string[] = [];
let warnSpy: ReturnType<typeof vi.spyOn>;

async function useTempHome(): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-matrix-home-"));
  tmpHomes.push(home);
  process.env.GINKGO_HOME = home;
  process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
  process.env.npm_config_cache = NPM_CACHE;
  resetStorageRootCacheForTesting();
  resetAppsBootstrapForTesting();
  return home;
}

/** 已注册/标注过的内存态 id（afterEach 统一注销，防跨用例泄漏） */
const MEMORY_APP_IDS = [
  FX.videoId,
  FX.legacyId,
  FX.seedId,
  FX.mlinkId,
  FX.g10SeedId,
  FX.badRulesId,
  "dwsprobe",
  "general",
];

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  sessions.clear();
  resetStorageRootCacheForTesting();
  resetAppsBootstrapForTesting();
  resetDevLinksForTesting();
  clearTrustAnnotations();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  warnSpy.mockRestore();
  process.env = { ...ORIGINAL_ENV };
  resetStorageRootCacheForTesting();
  resetAppsBootstrapForTesting();
  resetDevLinksForTesting();
  clearTrustAnnotations();
  for (const id of MEMORY_APP_IDS) {
    if (appRegistry.has(id)) appRegistry.unregister(id);
  }
  const homes = tmpHomes;
  tmpHomes = [];
  for (const home of homes) {
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

afterAll(async () => {
  // 共享 fixture 根（tarball + dev-link 目录）随进程收尾清理（NPM_CACHE 为缓存，保留复用）
  if (FIXTURES) {
    await fs.rm(FIXTURES.root, { recursive: true, force: true }).catch(() => {});
    FIXTURES = null;
  }
});

// ─── 路由调用与断言助手 ───

function callAction(appId: string, body: Record<string, unknown>): Promise<Response> {
  sessions.set(`sess-${appId}`, appId);
  return actionPOST(
    new Request(`http://localhost:3006/api/apps/${appId}/action`, {
      method: "POST",
      body: JSON.stringify({ sessionId: `sess-${appId}`, ...body }),
    }),
    { params: Promise.resolve({ appId }) }
  );
}

function callHttp(
  method: "GET" | "POST",
  appId: string,
  segments: string[],
  query = ""
): Promise<Response> {
  const handler = method === "GET" ? catchAllGET : catchAllPOST;
  return handler(
    new Request(`http://localhost:3006/api/apps/${appId}/${segments.join("/")}${query}`, { method }),
    { params: Promise.resolve({ appId, path: segments }) }
  );
}

interface RejectionBody {
  error: string;
  rejection: { reason: string; detail?: string; mode: string };
  grants: string[];
  trustClass: string;
}

function planDenyEvents(): Array<Record<string, unknown>> {
  return (warnSpy.mock.calls as unknown[][])
    .map((args) => String(args[0]))
    .filter((line: string) => line.startsWith("[plan-deny]"))
    .map((line: string) => JSON.parse(line.replace("[plan-deny] ", "")) as Record<string, unknown>);
}

async function expectPlanDenied(
  res: Response,
  expected: { reason: string; trustClass?: string; mode?: string }
): Promise<RejectionBody> {
  expect(res.status).toBe(403);
  const body = (await res.json()) as RejectionBody;
  expect(body.rejection.reason).toBe(expected.reason);
  if (expected.trustClass) expect(body.trustClass).toBe(expected.trustClass);
  if (expected.mode) expect(body.rejection.mode).toBe(expected.mode);
  expect(body.error).toContain("Build"); // 七值枚举 reason + Build 引导（F4.2/F6.4）
  return body;
}

/** npm 通道：真实 tarball 安装（每个用例独立临时 GINKGO_HOME） */
async function installTarball(
  tarball: string,
  options?: Parameters<typeof AppPackageManager.installPackage>[1]
): Promise<void> {
  const result = await AppPackageManager.installPackage(`file:${tarball}`, options);
  if (!result.success) {
    throw new Error(`矩阵 fixture 安装失败: ${result.message}`);
  }
}

/** seed 通道：真实预装 + bootstrap（清单+sha256 证明 → platform-seed 标注） */
async function installSeedApp(): Promise<void> {
  const fx = await fixtures();
  process.env.GINKGO_SEEDS_DIR = fx.seedsDir;
  const report = await preinstallSeedApps();
  expect(report?.failures ?? []).toEqual([]);
  const boot = await bootstrapApps();
  expect(boot.registeredAppIds).toContain(FX.seedId);
  expect(getTrustClass(FX.seedId)).toBe("platform-seed");
}

/** dev-link 通道：真实目录装载 + bootstrap（GINKGO_DEV_APPS=1 门禁） */
async function bootstrapWithDevLinks(dirs: string[], seedsDir?: string): Promise<void> {
  process.env.GINKGO_DEV_APPS = "1";
  process.env.GINKGO_DEV_APP_PATHS = JSON.stringify(dirs);
  if (seedsDir) process.env.GINKGO_SEEDS_DIR = seedsDir;
  await bootstrapApps();
}

/** dev-workspace 通道 probe（环境受限 mock+标注：装载白名单被架构守卫硬编码为
 *  @ginkgo/app-general，见矩阵文档 §真实度分级；标注做法 = bootstrap.ts:145 同款） */
function legacyProbeDef(id: string): AppPackageDefinition {
  return {
    manifest: {
      id,
      name: "矩阵探针",
      description: "dev-workspace 入口矩阵探针（旧形态：无任何执行策略声明）",
      icon: "Box",
      version: "1.0.0",
      engines: { platform: ">=0.3.0 <0.5.0" },
      clientAbi: 2,
    },
    client: { welcomeMessage: "探针", presetQueries: [] },
    server: {
      dispatchAction: async (name: string) => ({ probe: id, action: name }),
      httpHandlers: [
        {
          method: "GET",
          pattern: "dashboards",
          handler: async () => Response.json({ probe: id, route: "dashboards" }),
        },
      ],
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Suite 1 · 通道溯源：四通道 trust 标注与 grants 物化（真实装载链，cell 基座）
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·通道溯源（真实装载链）", () => {
  it(
    "M01 seed 通道：种子清单 + sha256 来源证明 → platform-seed 标注；grants 经启动期复核物化（无握手 ack → 空集照实记录，豁免由 trust 接管，F6.8）",
    async () => {
      await useTempHome();
      // 预装后：config 声明面 seeded = 平台写入的持久化来源证明；state 只写 seedVersion
      // 游标（种子通道无交互握手，grants 尚未物化）
      process.env.GINKGO_SEEDS_DIR = (await fixtures()).seedsDir;
      const report = await preinstallSeedApps();
      expect(report?.failures ?? []).toEqual([]);
      expect(report?.installed.map((i) => i.id)).toContain(FX.seedId);
      const config = await loadAppsConfig();
      expect(config.apps.find((a) => a.id === FX.seedId)?.seeded).toBe(true);
      expect((await loadAppsState()).apps[FX.seedId]?.seedVersion).toBe("1.0.0");
      // bootstrap：注册 + trust 标注（清单命中 + sha256 逐字再校验 → platform-seed）
      // + grants 启动期复核（情形 4 引导推导：audit 缺席 → 空集 fail-closed，
      //   sourceChannel=platform-seed 照实记录——manifest 声明不构成授权，F6.1）
      const boot = await bootstrapApps();
      expect(boot.registeredAppIds).toContain(FX.seedId);
      expect(getTrustClass(FX.seedId)).toBe("platform-seed");
      const entry = (await loadAppsState()).apps[FX.seedId];
      expect(entry?.grantsSource).toBe("bootstrap-derive");
      expect(entry?.grantedPermissions).toEqual([]);
      expect(entry?.grantsVersion).toBe("1.0.0");
      expect(entry?.sourceChannel).toBe("platform-seed");
    },
    60_000
  );

  it(
    "M02 seed 通道：tarball 被篡改 → 来源证明失效 → 降级 third-party，豁免失效（fail-closed，F4.4）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installSeedApp();
      // 基线：豁免通道无映射工具集全保留
      const exempt = await gateAppTools(FX.seedId, {}, { tool_a: { name: "a" }, tool_b: { name: "b" } });
      expect(Object.keys(exempt.tools).sort()).toEqual(["tool_a", "tool_b"]);
      expect(exempt.stripped).toEqual({});
      // 篡改 seeds 目录里的 tarball → 下次引导 sha256 逐字再校验失败
      // （tarball 是全文件共享 fixture——断言后恢复原字节，防污染后续用例）
      const originalTarball = await fs.readFile(fx.seedTarballPath);
      try {
        await fs.writeFile(fx.seedTarballPath, Buffer.from("tampered-by-matrix"));
        resetAppsBootstrapForTesting(); // 模拟重启（bootstrap 单飞重置）
        await bootstrapApps();
        expect(getTrustClass(FX.seedId)).toBe("third-party");
        // 豁免失效：同一无映射工具集全剥（policy-missing，strict default-deny）
        const downgraded = await gateAppTools(FX.seedId, {}, { tool_a: { name: "a" }, tool_b: { name: "b" } });
        expect(Object.keys(downgraded.tools)).toEqual([]);
        expect(Object.values(downgraded.stripped).map((s) => s.reason)).toEqual([
          "policy-missing",
          "policy-missing",
        ]);
      } finally {
        await fs.writeFile(fx.seedTarballPath, originalTarball);
      }
    },
    60_000
  );

  it("M03 dev-workspace 通道：白名单源码即信任 → dev-workspace 标注 + 豁免（真实 bootstrap dev 段 + 真实 app-general）", async () => {
    await useTempHome();
    await saveAppsConfig({
      apps: [{ id: "general", package: "@ginkgolab/app-general", enabled: true }],
    } as never);
    const boot = await bootstrapApps();
    expect(boot.registeredAppIds).toContain("general");
    expect(getTrustClass("general")).toBe("dev-workspace");
    // 豁免：无映射工具集全保留（工具集由装配方注入——gateAppTools 契约参数）
    const result = await gateAppTools("general", {}, { probe_tool: { name: "probe" } });
    expect(Object.keys(result.tools)).toEqual(["probe_tool"]);
    expect(result.stripped).toEqual({});
  });

  it("M04 dev-link 通道 G10：同 id 命中种子保留 id → 拒绝注册 + 留痕引导（DEC-1798179612172）", async () => {
    const fx = await fixtures();
    await useTempHome();
    await bootstrapWithDevLinks([fx.g10Dir], fx.g10SeedsDir);
    const boot = await bootstrapApps();
    expect(boot.devLinks?.ready).toBe(0);
    expect(boot.devLinks?.failed).toBe(1);
    const record = listDevLinks().find((r) => r.status === "error");
    expect(record?.error).toContain("种子目录保留 id");
    expect(record?.error).toContain("dev-link 不得覆盖");
    expect(appRegistry.has(FX.g10SeedId)).toBe(false);
  });

  it("M05 dev-link 通道：换 id → 注册为 dev-link 类（独立信任通道身份，不继承种子豁免）", async () => {
    const fx = await fixtures();
    await useTempHome();
    await bootstrapWithDevLinks([fx.mlinkDir]);
    const boot = await bootstrapApps();
    expect(boot.devLinks?.ready).toBe(1);
    expect(appRegistry.has(FX.mlinkId)).toBe(true);
    expect(getTrustClass(FX.mlinkId)).toBe("dev-link");
    const record = listDevLinks().find((r) => r.appId === FX.mlinkId);
    expect(record?.status).toBe("ready");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 2 · npm × 新包（video 形态，真实 tarball 安装全链路）
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·npm×新包（video 形态）", () => {
  it(
    "M06 安装握手：声明权限包无确认 → 409 permissions_required（delta 列表）+ 盘上零变化；确认后 → 安装即注册 + grants=声明∪ack 物化",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      const denied = await AppPackageManager.installPackage(`file:${fx.videoTarball}`);
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("permissions_required");
      expect(denied.requiredPermissions).toEqual(NEW_PKG_PERMISSIONS);
      // staged 握手前置：409 时包未落地、配置零变化（盘上零变化不变量）
      expect(fssync.existsSync(appPackageDir(pluginsDir, FX.videoPkg))).toBe(false);
      expect((await loadAppsConfig()).apps.some((a) => a.id === FX.videoId)).toBe(false);
      // 确认后：安装即注册即启用
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      expect(appRegistry.has(FX.videoId)).toBe(true);
      expect(appRegistry.isAppEnabled(FX.videoId)).toBe(true);
      const state = await loadAppsState();
      const entry = state.apps[FX.videoId];
      expect(entry?.grantedPermissions).toEqual(NEW_PKG_PERMISSIONS);
      expect(entry?.grantsVersion).toBe("1.0.0");
      expect(entry?.sourceChannel).toBe("third-party");
      // 动态安装通道恒 third-party（无标注缺省 = fail-closed 无豁免）
      expect(getTrustClass(FX.videoId)).toBe("third-party");
    },
    60_000
  );

  it(
    "M07 工具面 grants=声明：映射工具全放行；未映射工具 policy-missing 剥离（strict default-deny，TASK-116）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      const { tools, stripped } = await gateAppTools(
        FX.videoId,
        NEW_PKG_TOOL_PERMISSIONS as Record<string, never>,
        { read_file: { n: 1 }, run_command: { n: 2 }, video_check: { n: 3 }, rogue_tool: { n: 4 } }
      );
      expect(Object.keys(tools).sort()).toEqual(["read_file", "run_command", "video_check"]);
      expect(stripped["rogue_tool"]).toMatchObject({ reason: "policy-missing" });
    },
    60_000
  );

  it(
    "M08 受保护通道（grants 门）：grants 含 app.storage → ctx.storage 注入；mcp.access 未授权 → 通道缺席",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      const channels = await channelsFor(FX.videoId);
      expect(channels.storage).toBeDefined(); // grants 含 app.storage（third-party 判定源 = 用户授权）
      expect(channels.mcp).toBeUndefined(); // mcp.access 不在 grants → 缺省拒绝
    },
    60_000
  );

  it(
    "M09 action×Plan/Build：plan-safe 放行；mutating/external 拒（mode-not-allowed）；未声明拒（第三方 policy-missing）+ [plan-deny] 审计结构",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      // ── Plan 档 ──
      const planRead = await callAction(FX.videoId, { action: "video_list_projects", mode: "plan" });
      expect(planRead.status).toBe(200);
      expect(await planRead.json()).toMatchObject({
        app: FX.videoId,
        action: "video_list_projects",
        mode: "plan",
        hasExecution: true,
      });
      await expectPlanDenied(await callAction(FX.videoId, { action: "video_save_variables", mode: "plan" }), {
        reason: "mode-not-allowed",
        trustClass: "third-party",
        mode: "plan",
      });
      await expectPlanDenied(await callAction(FX.videoId, { action: "video_render", mode: "plan" }), {
        reason: "mode-not-allowed",
      });
      await expectPlanDenied(await callAction(FX.videoId, { action: "undeclared_action", mode: "plan" }), {
        reason: "policy-missing", // 第三方未声明 = policy-missing（豁免通道才是 mode-not-allowed）
      });
      // Gate 3：每次拒绝一条结构化审计（face/target/mode/reason/trustClass/ts 单行 JSON）
      const events = planDenyEvents();
      expect(events.find((e) => e.face === "action" && e.target === "video_save_variables")).toMatchObject({
        appId: FX.videoId,
        mode: "plan",
        reason: "mode-not-allowed",
        trustClass: "third-party",
      });
      expect(events.find((e) => e.target === "undeclared_action")).toMatchObject({ reason: "policy-missing" });
      expect(events.every((e) => typeof e.ts === "string" && e.appId === FX.videoId)).toBe(true);
      // ── Build 档（缺省）──
      const buildSave = await callAction(FX.videoId, { action: "video_save_variables" });
      expect(buildSave.status).toBe(200);
      const buildRender = await callAction(FX.videoId, { action: "video_render" });
      expect(buildRender.status).toBe(200);
      // 未声明条目 Build 档现状放行（DEC-1798182432844①；strict 未声明剥离翻转归 116 统一切换）
      const buildUndeclared = await callAction(FX.videoId, { action: "undeclared_action" });
      expect(buildUndeclared.status).toBe(200);
      expect((await buildUndeclared.json()).mode).toBe("build");
    },
    60_000
  );

  it(
    "M10 ctx 服务端权威 mode：请求 mode=direct（旧词汇）→ ctx.mode=build，原文不透传（F6.7/F4.6）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      const res = await callAction(FX.videoId, { action: "video_list_projects", mode: "direct" });
      expect(res.status).toBe(200);
      const echo = (await res.json()) as { mode: string };
      expect(echo.mode).toBe("build");
    },
    60_000
  );

  it(
    "M11 HTTP catch-all×Plan/Build：scope:plan 糖映射 / 显式 external policy / 未声明 bare——第三方未声明 Plan 档 policy-missing（F4.8）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      // scope:"plan"（糖映射 {modeScopes:["plan"], sideEffect:"read-only"}）
      expect((await callHttp("GET", FX.videoId, ["projects"], "?mode=plan")).status).toBe(200);
      await expectPlanDenied(await callHttp("GET", FX.videoId, ["projects"]), {
        reason: "mode-not-allowed", // Build 请求打 plan 专属路由
        mode: "build",
      });
      // 显式 policy（external + build 档 + requiredPermissions）
      await expectPlanDenied(await callHttp("POST", FX.videoId, ["renders"], "?mode=plan"), {
        reason: "mode-not-allowed",
      });
      expect((await callHttp("POST", FX.videoId, ["renders"])).status).toBe(200);
      // 未声明 bare handler：Plan 档第三方 = policy-missing；Build 档现状放行
      await expectPlanDenied(await callHttp("GET", FX.videoId, ["bare-metrics"], "?mode=plan"), {
        reason: "policy-missing",
        trustClass: "third-party",
      });
      expect((await callHttp("GET", FX.videoId, ["bare-metrics"])).status).toBe(200);
      // face=http 审计定位符 = METHOD /pattern
      const events = planDenyEvents();
      expect(events.find((e) => e.face === "http" && e.target === "GET /bare-metrics")).toMatchObject({
        appId: FX.videoId,
        mode: "plan",
        reason: "policy-missing",
        trustClass: "third-party",
      });
    },
    60_000
  );

  it(
    "M12 审批闸（Q6.1/TASK-119 服务端口径）：argsMatch 命中 → 403 approval-required；未命中 → 放行",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      // Build 档 + policy 显式声明 + approvalRuleId 引用命中 argsMatch ^prod-
      const hit = await callAction(FX.videoId, { action: "video_export", payload: { target: "prod-reel" } });
      expect(hit.status).toBe(403);
      expect(((await hit.json()) as RejectionBody).rejection.reason).toBe("approval-required");
      const miss = await callAction(FX.videoId, { action: "video_export", payload: { target: "dev-reel" } });
      expect(miss.status).toBe(200);
    },
    60_000
  );

  it(
    "M13 grants 权威收缩（F6.1）：撤销 workspace.write → 映射工具 permission-not-granted + requiredPermissions 条目拒",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.videoTarball, { acknowledgedPermissions: NEW_PKG_PERMISSIONS });
      // 授权收缩（更新通道 revoke 的等价态：grants 权威字段直接收敛）
      await mutateAppsState((state) => {
        const entry = state.apps[FX.videoId];
        if (entry?.grantedPermissions) {
          entry.grantedPermissions = entry.grantedPermissions.filter((p) => p !== "workspace.write");
        }
      });
      const { tools, stripped } = await gateAppTools(
        FX.videoId,
        NEW_PKG_TOOL_PERMISSIONS as Record<string, never>,
        { read_file: { n: 1 }, run_command: { n: 2 }, video_check: { n: 3 } }
      );
      expect(Object.keys(tools).sort()).toEqual(["run_command", "video_check"]);
      expect(stripped["read_file"]).toMatchObject({ reason: "permission-not-granted" });
      const res = await callAction(FX.videoId, { action: "video_save_variables" });
      await expectPlanDenied(res, { reason: "permission-not-granted" });
    },
    60_000
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 3 · npm × 旧包（analytics 旧形态，真实 tarball 安装全链路）
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·npm×旧包（analytics 旧形态）", () => {
  it(
    "M14 安装握手：未声明权限包 → 409 full_access_required + 盘上零变化（W3-L1 全权确认分支，F6.2 对照）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      const denied = await AppPackageManager.installPackage(`file:${fx.legacyTarball}`);
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("full_access_required");
      expect(denied.message).toContain("本机完整访问权");
      expect(fssync.existsSync(appPackageDir(pluginsDir, FX.legacyPkg))).toBe(false);
      expect((await loadAppsConfig()).apps.some((a) => a.id === FX.legacyId)).toBe(false);
    },
    60_000
  );

  it(
    "M15 npm×旧包 Build 面：全权确认后 grants=fullAccess 通配，但 toolPermissions 缺失 → 工具面仍全剥（映射缺失 deny 胜过通配）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.legacyTarball, { acknowledgedFullAccess: true });
      const state = await loadAppsState();
      expect(state.apps[FX.legacyId]?.fullAccess).toBe(true);
      expect(state.apps[FX.legacyId]?.grantedPermissions).toBeUndefined(); // 通配落痕（W3-L1c）
      const { tools, stripped } = await gateAppTools(FX.legacyId, undefined, {
        tool_a: { name: "a" },
        tool_b: { name: "b" },
      });
      expect(Object.keys(tools)).toEqual([]); // 无映射 = 全剥，通配不放行映射缺失
      for (const record of Object.values(stripped)) expect(record.reason).toBe("policy-missing");
      // 受保护通道：fullAccess 通配含通道授权（channelAllowed third-party 分支 = grants 权威；
      // storage 与 mcp 同一判定分支，此处只探 storage 避免拉起真实 MCP 管理器）
      expect(await storageChannelFor(FX.legacyId)).toBeDefined();
    },
    60_000
  );

  it(
    "M16 npm×旧包 action/HTTP×Plan/Build：Plan 档 403 policy-missing；Build 档现状放行（DEC-1798182432844①）+ [plan-deny] 审计",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.legacyTarball, { acknowledgedFullAccess: true });
      // action：未声明 policy
      await expectPlanDenied(await callAction(FX.legacyId, { action: "preview_query", mode: "plan" }), {
        reason: "policy-missing",
        trustClass: "third-party",
        mode: "plan",
      });
      const buildAction = await callAction(FX.legacyId, { action: "preview_query" });
      expect(buildAction.status).toBe(200);
      // HTTP：analytics 式裸 handler（GET 只读族 + POST 写族均未声明 scope）
      await expectPlanDenied(await callHttp("GET", FX.legacyId, ["dashboards"], "?mode=plan"), {
        reason: "policy-missing",
      });
      await expectPlanDenied(await callHttp("POST", FX.legacyId, ["dashboards"], "?mode=plan"), {
        reason: "policy-missing",
      });
      expect((await callHttp("GET", FX.legacyId, ["dashboards"])).status).toBe(200);
      expect((await callHttp("POST", FX.legacyId, ["dashboards"])).status).toBe(200);
      const events = planDenyEvents();
      expect(events.find((e) => e.face === "http" && e.target === "POST /dashboards")).toMatchObject({
        appId: FX.legacyId,
        reason: "policy-missing",
        trustClass: "third-party",
        mode: "plan",
      });
    },
    60_000
  );

  it(
    "M17 旧已安装包 grants 迁移窗（情形 4）：grants 字段缺席 → bootstrap-derive 空集（D1 fail-closed）→ 工具全剥 + 受保护通道全拒（T0.5 expectedUnderEmptyGrants）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await installTarball(fx.legacyTarball, { acknowledgedFullAccess: true });
      // 模拟旧版宿主安装态：state 条目无任何 grants 字段（registerInstalledApps 启动期
      // 逐应用调用 reconcileAppGrants——此处直接消费同一执法读源）
      await mutateAppsState((state) => {
        const entry = (state.apps[FX.legacyId] ?? {}) as Record<string, unknown>;
        for (const key of GRANTS_FIELD_KEYS) delete entry[key];
        state.apps[FX.legacyId] = entry as AppRuntimeStateEntry;
      });
      const reconcile = await reconcileAppGrants({
        appId: FX.legacyId,
        diskVersion: "1.0.0",
        sourceChannel: "third-party",
      });
      expect(reconcile.written).toBe(true);
      expect(reconcile.reason).toBe("grants-absent");
      const view = await readAppGrants(FX.legacyId);
      expect(view.fullAccess).toBe(false);
      expect(view.grantedPermissions).toEqual([]); // 空 集 fail-closed，绝不回落 manifest（F6.1）
      // T0.5 npm×旧包 expectedUnderEmptyGrants：toolsMounted=[] + channelsInjected=false
      const { tools } = await gateAppTools(FX.legacyId, undefined, { tool_a: { name: "a" } });
      expect(Object.keys(tools)).toEqual([]);
      const channels = await channelsFor(FX.legacyId);
      expect(channels.storage).toBeUndefined();
      expect(channels.mcp).toBeUndefined();
      // Build 档未声明条目仍现状放行（DEC-1798182432844①：build 不看 grants）
      expect((await callAction(FX.legacyId, { action: "preview_query" })).status).toBe(200);
      expect((await callHttp("GET", FX.legacyId, ["dashboards"])).status).toBe(200);
    },
    60_000
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 4 · seed × 旧包（general 形态）：豁免全保留 × 豁免≠Plan 门槛（F6.8）
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·seed×旧包（general 形态）", () => {
  it(
    "M18 工具面豁免全保留：grants=[]（假设态）也不剥——豁免依据是通道身份而非 grants（F6.8 两轨分工）",
    async () => {
      await useTempHome();
      await installSeedApp();
      // 种子 grants 实为声明集（M01）；此处验证豁免不依赖 grants 内容：
      // 即便无 toolPermissions 映射（strict 下 third-party 全剥的形态），豁免通道全保留
      const { tools, stripped } = await gateAppTools(FX.seedId, {}, { tool_a: { name: "a" }, tool_b: { name: "b" } });
      expect(Object.keys(tools).sort()).toEqual(["tool_a", "tool_b"]);
      expect(stripped).toEqual({});
    },
    60_000
  );

  it(
    "M19 seed 受保护通道：凭显式声明注入（manifest 声明 app.storage → storage 在场；mcp.access 未声明 → 缺席）",
    async () => {
      await useTempHome();
      await installSeedApp();
      const channels = await channelsFor(FX.seedId);
      expect(channels.storage).toBeDefined(); // 信任通道声明即注入（不读 grants）
      expect(channels.mcp).toBeUndefined(); // 未声明 mcp.access → 仍然拒绝（声明词汇沿用现状）
    },
    60_000
  );

  it(
    "M20 seed×旧包 action/HTTP×Plan/Build：Plan 档未声明 → 403 mode-not-allowed（豁免≠Plan 门槛，理由码梯度 vs 第三方 policy-missing）；Build 档现状放行",
    async () => {
      await useTempHome();
      await installSeedApp();
      // action：未声明 policy（general 形态无 actionPolicies）
      await expectPlanDenied(await callAction(FX.seedId, { action: "browser_status", mode: "plan" }), {
        reason: "mode-not-allowed", // 豁免通道 P1 失败 = mode-not-allowed（非 policy-missing）
        trustClass: "platform-seed",
        mode: "plan",
      });
      const buildAction = await callAction(FX.seedId, { action: "browser_status" });
      expect(buildAction.status).toBe(200);
      expect((await buildAction.json()).mode).toBe("build");
      // HTTP：analytics 式裸 handler
      await expectPlanDenied(await callHttp("GET", FX.seedId, ["dashboards"], "?mode=plan"), {
        reason: "mode-not-allowed",
        trustClass: "platform-seed",
      });
      expect((await callHttp("GET", FX.seedId, ["dashboards"])).status).toBe(200);
      expect((await callHttp("POST", FX.seedId, ["dashboards"])).status).toBe(200);
      // 审计：trustClass=platform-seed 也在 [plan-deny] 里如实标注
      const events = planDenyEvents();
      expect(events.find((e) => e.face === "action" && e.target === "browser_status")).toMatchObject({
        appId: FX.seedId,
        reason: "mode-not-allowed",
        trustClass: "platform-seed",
      });
    },
    60_000
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 5 · dev-workspace × 旧包：豁免同 seed 语义
// ═══════════════════════════════════════════════════════════════════════════

describe("M·dev-workspace×旧包", () => {
  it(
    "M21 dev-workspace×旧包：豁免同 seed 语义——工具全保留；action/HTTP Plan 档 mode-not-allowed / Build 现状放行【probe+标注：装载白名单被架构守卫硬编码，trust 标注按 bootstrap 同款注入，路由/evaluator/grants 均真实消费】",
    async () => {
      await useTempHome();
      appRegistry.register(legacyProbeDef("dwsprobe"), { enabled: true });
      recordTrustClass("dwsprobe", "dev-workspace"); // bootstrap.ts:145 同款标注做法
      // 工具面：豁免全保留（无映射也不剥）
      const { tools, stripped } = await gateAppTools("dwsprobe", {}, { tool_a: { name: "a" } });
      expect(Object.keys(tools)).toEqual(["tool_a"]);
      expect(stripped).toEqual({});
      // action：Plan 档未声明 → mode-not-allowed（豁免通道理由码）；Build 档现状放行
      await expectPlanDenied(await callAction("dwsprobe", { action: "preview_query", mode: "plan" }), {
        reason: "mode-not-allowed",
        trustClass: "dev-workspace",
      });
      const buildAction = await callAction("dwsprobe", { action: "preview_query" });
      expect(buildAction.status).toBe(200);
      expect(await buildAction.json()).toMatchObject({ probe: "dwsprobe", action: "preview_query" });
      // HTTP：裸 handler 同梯度
      await expectPlanDenied(await callHttp("GET", "dwsprobe", ["dashboards"], "?mode=plan"), {
        reason: "mode-not-allowed",
        trustClass: "dev-workspace",
      });
      expect((await callHttp("GET", "dwsprobe", ["dashboards"])).status).toBe(200);
      const events = planDenyEvents();
      expect(events.find((e) => e.face === "http")).toMatchObject({ trustClass: "dev-workspace" });
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 6 · dev-link × 新包（真实 ESM 目录装载）+ G10 两情形入口面
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·dev-link×新包", () => {
  it(
    "M22 dev-link×新包四入口：豁免工具全保留（grants=[] 不剥）；Plan 档未声明 → mode-not-allowed（对照第三方 policy-missing）；Build 未声明现状放行",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await bootstrapWithDevLinks([fx.mlinkDir]);
      // 工具面：豁免全保留（dev-link 无握手 → grants=[]；豁免凭通道身份）
      const { tools, stripped } = await gateAppTools(FX.mlinkId, {}, { tool_a: { name: "a" } });
      expect(Object.keys(tools)).toEqual(["tool_a"]);
      expect(stripped).toEqual({});
      // action：未声明 policy
      await expectPlanDenied(await callAction(FX.mlinkId, { action: "undeclared_action", mode: "plan" }), {
        reason: "mode-not-allowed",
        trustClass: "dev-link",
      });
      const buildUndeclared = await callAction(FX.mlinkId, { action: "undeclared_action" });
      expect(buildUndeclared.status).toBe(200);
      // HTTP：scope:plan 糖映射（无 requiredPermissions）Plan 档放行
      expect((await callHttp("GET", FX.mlinkId, ["projects"], "?mode=plan")).status).toBe(200);
      // 未声明 bare：dev-link 理由码 = mode-not-allowed（第三方同格为 policy-missing——梯度对照）
      await expectPlanDenied(await callHttp("GET", FX.mlinkId, ["bare-metrics"], "?mode=plan"), {
        reason: "mode-not-allowed",
        trustClass: "dev-link",
      });
      expect((await callHttp("GET", FX.mlinkId, ["bare-metrics"])).status).toBe(200);
    },
    60_000
  );

  it(
    "M23 dev-link 受保护通道：凭声明注入（app.storage 声明在场 → storage 注入，无握手 grants=[] 仍注入——F6.8 两轨分工的实证）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await bootstrapWithDevLinks([fx.mlinkDir]);
      const channels = await channelsFor(FX.mlinkId);
      expect(channels.storage).toBeDefined();
      expect(channels.mcp).toBeUndefined();
    },
    60_000
  );

  it(
    "M24 [已裁决：方案 A，DEC-1798438925421] 豁免通道显式 requiredPermissions × grants 恒空 → Build 档放行（第 4 级对豁免通道不生效，F4.5 通道信任）；Plan 档仍 P4 mode-not-allowed（F6.8 不豁免 plan 门槛）",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      await bootstrapWithDevLinks([fx.mlinkDir]);
      // Build 档：dev-link 通道跳过第 4 级 grants 判定（apps-state 无条目 → 读视图
      // 空集不再误伤豁免通道的合法声明）——video_save_variables 合法放行（echo 回显）
      const res = await callAction(FX.mlinkId, { action: "video_save_variables" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.action).toBe("video_save_variables");
      expect(body.mode).toBe("build");
      // Plan 档：P4 词汇层验证照旧拒绝（写能力词汇混入 → mode-not-allowed）
      await expectPlanDenied(
        await callAction(FX.mlinkId, { action: "video_save_variables", mode: "plan" }),
        { reason: "mode-not-allowed" }
      );
    },
    60_000
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 7 · 安装握手审批规则校验（TASK-119 F4.3 安装期拒绝不降级）
// ═══════════════════════════════════════════════════════════════════════════

describe.skipIf(!canPack)("M·安装握手审批规则校验", () => {
  it(
    "M25 无效审批规则包 → 安装期结构化拒绝不降级（install_failed + argsMatch 升级指引）+ 落地树清理无孤儿",
    async () => {
      const fx = await fixtures();
      await useTempHome();
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      const result = await AppPackageManager.installPackage(`file:${fx.badRulesTarball}`, {
        acknowledgedPermissions: NEW_PKG_PERMISSIONS,
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("install_failed");
      expect(result.message).toContain("审批规则");
      expect(result.message).toContain("argsMatch");
      // 拒装后落地树移除（无「已安装但未注册」孤儿）
      expect(fssync.existsSync(appPackageDir(pluginsDir, FX.badRulesPkg))).toBe(false);
    },
    60_000
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 8 · 发布顺序断言（静态：SDK → app-build/CLI → 应用包 → 宿主；cell 8）
// ═══════════════════════════════════════════════════════════════════════════

describe("M·发布顺序（静态断言）", () => {
  it(
    "M26 版本矩阵一致（pkg:bump 语义）：全部发布包 + 种子应用单一版本；种子清单条目版本与包版本代际配对",
    async () => {
      const versions = new Map<string, string>();
      for (const dir of [...PUBLISHED_PACKAGES, ...SEED_PACKAGES]) {
        const pkg = JSON.parse(
          await fs.readFile(path.join(dir, "package.json"), "utf-8")
        ) as { name: string; version: string };
        versions.set(pkg.name, pkg.version);
      }
      const unique = new Set(versions.values());
      expect([...unique]).toHaveLength(1); // bump-version.mjs currentVersion 同款不变量
      // 种子清单代际配对：manifest 条目 version ≡ app-general package.json version
      // 与 packaging-guards「私有种子 private 标记」同款容忍：seeds/apps/
      // 是 gitignore 的 assemble 产物，CI 干净 checkout 未 assemble 时缺席——
      // 此断言在 assemble 后（发布链路）才有意义
      const generalVersion = versions.get("@ginkgolab/app-general");
      let seedsManifest: { apps: Array<{ id: string; version: string }> } | null = null;
      try {
        seedsManifest = JSON.parse(
          await fs.readFile("packages/ginkgo-cli/seeds/apps/manifest.json", "utf-8")
        ) as { apps: Array<{ id: string; version: string }> };
      } catch {
        return; // CI 干净 checkout 未 assemble：跳过代际配对（静态单版本断言已在上方执行）
      }
      const seedEntry = seedsManifest.apps.find((a) => a.id === "general");
      expect(seedEntry?.version).toBe(generalVersion);
    }
  );

  it(
    "M27 发布分层 DAG 向下单向：app-sdk 零平台内依赖（L0 契约唯一事实来源）；每层只依赖下层（SDK→app-build/CLI→应用→宿主发布顺序的仓库内投影）",
    async () => {
      const layerOf = new Map<string, number>();
      PUBLISH_LAYERS.forEach((layer, index) => {
        for (const dir of layer) layerOf.set(dir, index);
      });
      const readDeps = async (dir: string): Promise<string[]> => {
        const pkg = JSON.parse(
          await fs.readFile(path.join(dir, "package.json"), "utf-8")
        ) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          peerDependencies?: Record<string, string>;
        };
        const names = [
          ...Object.keys(pkg.dependencies ?? {}),
          ...Object.keys(pkg.devDependencies ?? {}),
          ...Object.keys(pkg.peerDependencies ?? {}),
        ];
        return names.filter((name) =>
          [...PUBLISHED_PACKAGES].some((published) => {
            const declared = JSON.parse(
              fssync.readFileSync(path.join(published, "package.json"), "utf-8")
            ) as { name: string };
            return declared.name === name;
          })
        );
      };
      for (const [dir, layer] of layerOf) {
        const deps = await readDeps(dir);
        for (const dep of deps) {
          const depDir = [...PUBLISHED_PACKAGES].find((published) => {
            const declared = JSON.parse(
              fssync.readFileSync(path.join(published, "package.json"), "utf-8")
            ) as { name: string };
            return declared.name === dep;
          });
          const depLayer = depDir ? layerOf.get(depDir) : undefined;
          expect(
            depLayer !== undefined && depLayer <= layer,
            `分层单向违例：${dir}（L${layer}）依赖了上层包 ${dep}（L${depLayer}）——发布顺序要求只能依赖同层/下层`
          ).toBe(true);
        }
      }
      // L0 契约层零平台内依赖（含种子/组件/应用——SDK 是唯一事实来源）
      const sdkDeps = await readDeps("packages/ginkgo-app-sdk");
      expect(sdkDeps).toEqual([]);
    }
  );

  it(
    "M28 engines.platform 范围覆盖宿主当前平台版本：矩阵 fixture 与真实 app-general 声明均须 checkAppCompatibility ok 且已验证（未声明 = 0.4 起拒绝）",
    async () => {
      const host = currentHostRuntime();
      expect(host.platformVersion).toBe(PLATFORM_APP_API_VERSION);
      expect(host.clientAbi).toBe(CLIENT_RUNTIME_ABI_VERSION);
      // 矩阵 fixture（video/legacy/seed 形态的 manifest 兼容面）
      for (const range of [">=0.3.0 <0.5.0", ">=0.3.0 <0.4.0"]) {
        const compat = checkAppCompatibility(
          { version: "1.0.0", engines: { platform: range }, clientAbi: 2 },
          host
        );
        expect(compat.ok).toBe(true);
        if (compat.ok) expect(compat.unverified).toBe(false);
      }
      // 真实 app-general（种子形态）：engines 覆盖当前平台版本 + clientAbi 已声明
      const generalManifest = (await import("@ginkgolab/app-general/install")).default as AppPackageDefinition;
      const generalCompat = checkAppCompatibility(
        {
          version: generalManifest.manifest.version,
          engines: generalManifest.manifest.engines as { platform?: string },
          clientAbi: generalManifest.manifest.clientAbi,
        },
        host
      );
      expect(generalCompat.ok).toBe(true);
      if (generalCompat.ok) expect(generalCompat.unverified).toBe(false);
      // 兼容面负样本：范围不含当前平台版本 → 拒绝（发布顺序倒挂的形态）
      const outdated = checkAppCompatibility(
        { version: "1.0.0", engines: { platform: ">=0.1.0 <0.2.0" }, clientAbi: 2 },
        host
      );
      expect(outdated.ok).toBe(false);
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// Suite 9 · 客户端桥接层（clientRuntimeBridge action 归一 envelope）
// —— 范围注记：插件 IIFE 求值（jsdom+vm）归 TASK-130，本卡客户端面只测桥接层
// ═══════════════════════════════════════════════════════════════════════════

describe("M·客户端桥接层（归一 envelope）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    "M29 Plan 403 服务端决策透传为归一 envelope（客户端零独立判定）：{ok:false,code:'http',status:403} + 服务端 Build 引导原文；成功/网络异常各自归一",
    async () => {
      const client = createAppApiClient(FX.videoId, "sess-bridge");
      // Plan 档拒绝：网关 403 体（rejection.reason + Build 引导）经 envelope 透传，
      // 桥接层不做任何策略判定/降级/重试决策
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              error: "当前会话处于 Plan 模式，该请求被执行策略拒绝（mode-not-allowed）。切换到 Build 模式后重试",
              rejection: { reason: "mode-not-allowed", mode: "plan" },
            }),
            { status: 403 }
          )
        )
      );
      const denied = await client.action("video_save_variables", {}, { mode: "plan" });
      expect(denied).toMatchObject({ ok: false, code: "http", status: 403 });
      if (!denied.ok) expect(denied.message).toContain("Build");
      // mode/confirm 作为归一点输入原样进请求体（原文不采信是服务端职责）
      expect(fetch).toHaveBeenCalledWith(
        `/api/apps/${FX.videoId}/action`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            action: "video_save_variables",
            payload: {},
            mode: "plan",
            sessionId: "sess-bridge",
          }),
        })
      );
      // 成功 envelope
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ done: true }), { status: 200 }))
      );
      const ok = await client.action("video_list_projects");
      expect(ok).toEqual({ ok: true, data: { done: true } });
      // 网络异常归一（不抛异常）
      vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connection refused"); }));
      const network = await client.action("video_list_projects");
      expect(network).toMatchObject({ ok: false, code: "network" });
    }
  );
});
