import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_CATALOG,
  findCatalogEntry,
  type CapabilityKind,
  type _ClientSlotsCoverContract,
  type _LifecycleCoverContract,
  type _ManifestFieldsCoverContract,
  type _ServerSeamsCoverContract,
} from "./capabilityCatalog";
import type {
  ContextFieldConsumer,
  ContextFieldLifecycle,
  ContextFieldProducer,
  ContextFieldTrustLevel,
  FieldMeta,
} from "./contracts/context";
import type { AppServerContext, AppToolsContext } from "./contracts/server";

/**
 * capability catalog · consumer conformance 守卫（TASK-125，plan §13 T4.4：
 * 「契约字段有机器可读元数据，消费测试缺失即红」）。
 *
 * 四层断言：
 *   1. **键集合双向锁定**（type-level，沿用强化）：catalog keyof 相等性守卫
 *      类型在本文件显式持有（删除守卫 = 本文件编译错）；AppToolsContext 与
 *      AppServerContext 的扩展关系与 warn 签名编译期锁定。
 *   2. **FieldMeta 必填面**：每条目四必填面齐全（缺 producer/consumer/
 *      lifecycle/trustLevel 即红）+ 词汇合法 + provenance 词汇合法。
 *   3. **消费面存在性**：consumer ≠ "none" 的条目必须在仓库中 grep 到至少
 *      一个真实消费点（排除测试文件；测试基建类消费点走豁免清单）。
 *   4. **warn 契约对齐**（DEC-1798185079292④）：L1 声明 / llm 生产点 / 宿主
 *      getTools 注入 / L0 AppToolsContext 收编 / 通道分离 五点链路一致。
 *
 * 词表只读引用 contracts/context.ts（TASK-122 冻结面）——本文件零改动词汇。
 */

/* ------------------------------------------------------------------ *
 * 类型级锁（编译期）
 * ------------------------------------------------------------------ */

type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;
type AssertTrue<T extends true> = T;

// 沿用强化：catalog 四组 keyof 相等性守卫类型在本文件显式持有——
// 有人删除 capabilityCatalog.ts 内的守卫类型时，本行编译错（typecheck 红）。
type _CatalogKeyofGuardsHold = AssertTrue<
  [
    _ClientSlotsCoverContract,
    _ServerSeamsCoverContract,
    _LifecycleCoverContract,
    _ManifestFieldsCoverContract,
  ] extends [true, true, true, true]
    ? true
    : false
>;
const guardsHold: _CatalogKeyofGuardsHold = true;

// warn 契约锁：AppToolsContext 是 AppServerContext 的接缝级扩展（方差兼容），
// warn 为可选回调且签名与 L1 AppResolutionContext.warn 逐字一致。
type _AppToolsContextExtendsServer = AssertTrue<
  AppToolsContext extends AppServerContext ? true : false
>;
type _WarnSignature = AssertTrue<
  IsEqual<
    AppToolsContext["warn"],
    ((code: string, detail: string) => void) | undefined
  >
>;
const warnContractTypes: [_AppToolsContextExtendsServer, _WarnSignature] = [
  true,
  true,
];

/* ------------------------------------------------------------------ *
 * 仓库路径锚点（__dirname 解析，cwd 无关）
 * ------------------------------------------------------------------ */

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const rel = (...p: string[]) => path.join(REPO_ROOT, ...p);

const LLM_CONTRACTS = rel("packages", "ginkgo-llm", "src", "contracts.ts");
const LLM_TURN_ASSEMBLY = rel(
  "packages",
  "ginkgo-llm",
  "src",
  "turnAssembly.ts"
);
const HOST_ANALYZE_RUNTIME = rel("src", "lib", "chat", "analyzeRuntime.ts");
const SDK_SERVER_CONTRACT = rel(
  "packages",
  "ginkgo-app-sdk",
  "src",
  "contracts",
  "server.ts"
);

/* ------------------------------------------------------------------ *
 * FieldMeta 必填面与词汇合法性
 * ------------------------------------------------------------------ */

const PRODUCERS: ContextFieldProducer[] = [
  "client-request",
  "host-route",
  "host-authority",
  "host-derived",
  "host-channel",
  "host-assembly",
  "none",
];
const CONSUMERS: ContextFieldConsumer[] = [
  "app-prompt",
  "app-tools",
  "app-both",
  "platform",
  "none",
];
const LIFECYCLES: ContextFieldLifecycle[] = ["per-turn", "per-session", "deprecated"];
const TRUSTS: ContextFieldTrustLevel[] = [
  "platform-authority",
  "host-normalized",
  "client-data",
];

/** 权限词汇（自洽来源：catalog 的 permission 条目 name 集 = AppPermission 词表） */
const PERMISSION_WORDS = CAPABILITY_CATALOG.filter(
  (e) => e.kind === "permission"
).map((e) => e.name);

describe("FieldMeta 必填面（每条目；缺失即红）", () => {
  it("每条目 fieldMeta 齐全且四必填面词汇合法", () => {
    for (const entry of CAPABILITY_CATALOG) {
      const meta: FieldMeta | undefined = entry.fieldMeta;
      expect(meta, `${entry.id}.fieldMeta 缺失`).toBeDefined();
      expect(
        PRODUCERS,
        `${entry.id}.producer 词汇非法`
      ).toContain(meta!.producer);
      expect(
        CONSUMERS,
        `${entry.id}.consumer 词汇非法`
      ).toContain(meta!.consumer);
      expect(
        LIFECYCLES,
        `${entry.id}.lifecycle 词汇非法`
      ).toContain(meta!.lifecycle);
      expect(
        TRUSTS,
        `${entry.id}.trustLevel 词汇非法`
      ).toContain(meta!.trustLevel);
    }
  });

  it("provenance 词汇合法且 audited 为全量缺省（本卡已完成逐条目消费面审计）", () => {
    for (const entry of CAPABILITY_CATALOG) {
      expect(
        ["audited", "unaudited"],
        `${entry.id}.provenance 词汇非法`
      ).toContain(entry.provenance);
      expect(entry.provenance, `${entry.id} 应为 audited`).toBe("audited");
    }
  });

  it("requiredPermissions（如声明）必须是合法权限词汇", () => {
    for (const entry of CAPABILITY_CATALOG) {
      const perms = entry.fieldMeta?.requiredPermissions;
      if (!perms) continue;
      for (const p of perms) {
        expect(
          PERMISSION_WORDS,
          `${entry.id}.requiredPermissions 含非法权限 "${p}"`
        ).toContain(p);
      }
    }
  });

  it("getTools 条目签名已指向 AppToolsContext（warn 接缝级扩展位）", () => {
    const entry = findCatalogEntry("server.getTools");
    expect(entry?.signature).toContain("AppToolsContext");
    expect(entry?.summary).toContain("warn");
  });
});

/* ------------------------------------------------------------------ *
 * 消费面存在性探针（consumer conformance；缺失即红）
 * ------------------------------------------------------------------ */

/** 探针规格：name = 以条目 name 全词匹配；fixed = 显式模式 */
type ProbeSpec =
  | { type: "name"; roots: string[] }
  | { type: "fixed"; pattern: RegExp; roots: string[] };

/**
 * kind 级探针基准（roots 相对仓库根；扫描排除 *.test.* / *.spec.* 与
 * node_modules/dist/.next——只认生产消费点）。
 *
 * 已知局限（接受）：manifest-field 中 id/name/version/icon 等泛词 name 探针
 * 命中面宽——这类字段的强锁在安装器/注册表的结构化解析（appSpec/packageManager），
 * name 探针只兜底「彻底消失」形态。
 */
const KIND_PROBE_DEFAULTS: Record<CapabilityKind, ProbeSpec> = {
  "client-slot": { type: "name", roots: ["src"] },
  "server-seam": { type: "name", roots: ["src"] },
  lifecycle: { type: "name", roots: ["src"] },
  "manifest-field": {
    type: "name",
    roots: ["src", "packages/ginkgo-app-build/src", "packages/ginkgo-cli/lib"],
  },
  permission: {
    // 平台零硬编码权限词（宿主 gate 泛化消费声明映射）；探针锚定门禁基建
    type: "fixed",
    pattern: /permissionGate|gateAppTools|toolPermissions|grants/,
    roots: ["src/lib/apps"],
  },
  "platform-capability": {
    type: "name",
    // 应用声明（packages/apps）+ 能力组合器（app-kit）+ 宿主能力探测装配
    // （src/lib/apps/platformCapabilityProbes）；外仓 analytics 声明不在本仓。
    roots: ["src/lib/apps", "packages/apps", "packages/ginkgo-app-kit"],
  },
  "runtime-injection": { type: "name", roots: ["src"] },
};

/** 外仓消费型能力的仓内消费面探针（词表成员校验链；见 PROBE_OVERRIDES 注释） */
const EXTERNAL_CAPABILITY_PROBE: ProbeSpec = {
  type: "fixed",
  pattern: /KNOWN_APP_CAPABILITIES/,
  // 成员校验唯一声明点：app-sdk validate.ts（D4 收敛；registry 只消费告警）
  roots: ["packages/ginkgo-app-sdk/src"],
};

/** 条目级探针覆写（runtime-injection 各通道形态各异，逐条锚定） */
const PROBE_OVERRIDES: Record<string, ProbeSpec> = {
  "runtime.__GINKGO_RUNTIME__": {
    type: "fixed",
    pattern: /__GINKGO_RUNTIME__/,
    roots: ["packages/ginkgo-cli/templates", "packages/apps"],
  },
  "runtime.AppServerContext": {
    type: "fixed",
    pattern: /AppServerContext/,
    roots: ["src"],
  },
  "runtime.AppInstallContext": {
    type: "fixed",
    pattern: /onInstall|onUninstall|onUpdate/,
    roots: ["src/lib/apps"],
  },
  "runtime.actionGateway": {
    type: "fixed",
    pattern: /dispatchAction/,
    roots: ["src"],
  },
  "runtime.httpMount": {
    type: "fixed",
    pattern: /httpHandlers/,
    roots: ["src/app/api/apps"],
  },
  "runtime.clientEntryRoute": {
    type: "fixed",
    pattern: /clientEntry/,
    roots: ["src"],
  },
  "runtime.AppResolutionContext.warn": {
    type: "fixed",
    // 宿主 getTools 通道注入字面量（warn 链路专测另见下方 describe）
    pattern: /ctx\.warn \? \{ warn: ctx\.warn \} : \{\}/,
    roots: ["src"],
  },
  // 外仓消费型能力（TASK-125 审计）：claude_design / claude_design_system /
  // claude_data / video_render 的应用侧消费方在**外仓应用**的
  // requiredCapabilities 声明面（宿主刻意零硬编码——capabilities.ts 头注释
  // 「宿主不持有能力→外部命令映射」）。仓内唯一消费面 = 组合根对
  // KNOWN_APP_CAPABILITIES 词表的成员校验链；词成员资格另由 catalog 内
  // Record<KnownAppCapability,…> 完整性锁 + KNOWN_APP_CAPABILITIES.map
  // 生成（type-level）保证，探针锚定校验链即可。
  "cap.claude_design": EXTERNAL_CAPABILITY_PROBE,
  "cap.claude_design_system": EXTERNAL_CAPABILITY_PROBE,
  "cap.claude_data": EXTERNAL_CAPABILITY_PROBE,
  "cap.video_render": EXTERNAL_CAPABILITY_PROBE,
};

/**
 * 测试基建豁免清单：消费点仅存在于测试文件、需要显式豁免的条目 id → 理由。
 * TASK-125 审计结论：当前为空——所有 consumer ≠ "none" 条目均有生产消费点。
 * 新增条目若消费点只在测试里，必须在此登记理由（否则探针直接红）。
 */
const TEST_INFRA_EXEMPT: Record<string, string> = {};

/** TASK-125 审计固化的零消费条目（真实漂移，待裁决；见各条目 fieldMeta 注释） */
const KNOWN_ZERO_CONSUMER_ENTRIES = [
  "server.listArtifacts",
  "server.refreshArtifact",
  "runtime.artifactPanel",
  "manifest.author",
  "manifest.tags",
] as const;

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".git",
  "build",
  "coverage",
]);

async function collectFiles(root: string): Promise<string[]> {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const entries = await fsp.readdir(root, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      out.push(...(await collectFiles(p)));
    } else if (/\.(ts|tsx|mjs)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

describe("消费面存在性（consumer conformance；消费点缺失即红）", () => {
  it("零消费条目漂移清单固化（新增零消费必须显式登记 KNOWN_ZERO_CONSUMER_ENTRIES）", () => {
    const zero = CAPABILITY_CATALOG.filter(
      (e) => e.fieldMeta?.consumer === "none"
    )
      .map((e) => e.id)
      .sort();
    expect(zero).toEqual([...KNOWN_ZERO_CONSUMER_ENTRIES].sort());
  });

  it("每条 consumer ≠ none 的条目在仓库中 grep 到至少一个真实消费点", async () => {
    // 扫描面缓存（探针并集一次收集）
    const roots = new Set<string>();
    for (const entry of CAPABILITY_CATALOG) {
      if (entry.fieldMeta?.consumer === "none") continue;
      const spec =
        PROBE_OVERRIDES[entry.id] ?? KIND_PROBE_DEFAULTS[entry.kind];
      for (const r of spec.roots) roots.add(rel(r));
    }
    const files: string[] = [];
    for (const root of roots) files.push(...(await collectFiles(root)));
    expect(files.length, "扫描面为空——仓库根解析失效").toBeGreaterThan(200);
    const contents = await Promise.all(files.map((f) => fsp.readFile(f, "utf-8")));
    const corpus: Array<{ file: string; text: string }> = files.map((f, i) => ({
      file: f,
      text: contents[i],
    }));

    const failures: string[] = [];
    for (const entry of CAPABILITY_CATALOG) {
      if (entry.fieldMeta?.consumer === "none") continue; // 零消费条目免除（漂移清单固化）
      const spec = PROBE_OVERRIDES[entry.id] ?? KIND_PROBE_DEFAULTS[entry.kind];
      const pattern =
        spec.type === "fixed"
          ? spec.pattern
          : new RegExp(`\\b${entry.name}\\b`);
      const hit = corpus.find((c) => pattern.test(c.text));
      if (!hit) {
        if (entry.id in TEST_INFRA_EXEMPT) continue; // 测试基建豁免（已登记理由）
        failures.push(
          `${entry.id}（consumer=${entry.fieldMeta?.consumer}）：模式 ${pattern} 在 ` +
            `${spec.roots.join(", ")} 零命中——声明了消费面却无真实消费点。` +
            `修法：落消费点、或如实改 consumer:"none" 并登记漂移清单`
        );
      }
    }
    expect(failures, `\n${failures.join("\n")}`).toEqual([]);
  });

  it("测试基建豁免清单条目必须真实存在且理由非空", () => {
    for (const [id, reason] of Object.entries(TEST_INFRA_EXEMPT)) {
      expect(findCatalogEntry(id), `豁免清单含未知条目 ${id}`).toBeDefined();
      expect(reason.trim().length, `${id} 豁免理由为空`).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------------ *
 * warn 契约对齐（DEC-1798185079292④ 五点链路）
 * ------------------------------------------------------------------ */

const WARN_SIGNATURE = /warn\?\s*:\s*\(code:\s*string,\s*detail:\s*string\)\s*=>\s*void/;
const HOST_INJECT = "ctx.warn ? { warn: ctx.warn } : {}";

describe("warn 契约补齐对齐（宿主注入点 ↔ L0/L1 契约）", () => {
  it("类型级锁成立（AppToolsContext 扩展 + warn 签名）", () => {
    // 编译期已断言（_AppToolsContextExtendsServer / _WarnSignature），此处固化运行面
    expect(warnContractTypes).toEqual([true, true]);
    expect(guardsHold).toBe(true);
  });

  it("L1 @ginkgolab/llm AppResolutionContext 声明可选 warn 且签名一致", async () => {
    const text = await fsp.readFile(LLM_CONTRACTS, "utf-8");
    expect(
      WARN_SIGNATURE.test(text),
      "llm contracts.ts 缺少 warn?: (code, detail) => void 声明——L1 侧契约面漂移"
    ).toBe(true);
  });

  it("llm 装配点创建 warn 回调（生产点存在）", async () => {
    const text = await fsp.readFile(LLM_TURN_ASSEMBLY, "utf-8");
    expect(
      /warn:\s*\(code,\s*detail\)\s*=>/.test(text),
      "turnAssembly.ts 缺少 warn 工厂——遥测出口生产点漂移"
    ).toBe(true);
  });

  it("宿主 getTools 通道注入 warn；resolveAppPrompt 通道不注入（通道分离）", async () => {
    const text = await fsp.readFile(HOST_ANALYZE_RUNTIME, "utf-8");
    const injectCount = text.split(HOST_INJECT).length - 1;
    expect(
      injectCount,
      "analyzeRuntime warn 注入点应恰好 1 处（resolveAppTools 字面量）"
    ).toBe(1);
    // 通道分离：resolveAppPrompt 段（resolveAppTools 之前）不得出现 warn 注入
    const promptSection = text.slice(0, text.indexOf("resolveAppTools"));
    expect(
      /ctx\.warn|warn: ctx\.warn/.test(promptSection),
      "resolveAppPrompt 通道出现 warn 注入——通道分离被破坏（契约只声明 getTools 通道）"
    ).toBe(false);
  });

  it("L0 contracts/server.ts：getTools 收参 AppToolsContext 且 AppToolsContext 声明 warn", async () => {
    const text = await fsp.readFile(SDK_SERVER_CONTRACT, "utf-8");
    expect(
      /getTools\?\s*:\s*\(ctx:\s*AppToolsContext\)/.test(text),
      "AppServerContract.getTools 未收参 AppToolsContext——接缝级扩展位漂移"
    ).toBe(true);
    const toolsBlock = text.slice(text.indexOf("export interface AppToolsContext"));
    expect(
      WARN_SIGNATURE.test(toolsBlock),
      "AppToolsContext 缺少 warn 声明——L0 warn 契约面漂移"
    ).toBe(true);
  });

  it("设计钉：AppServerContext 平铺不声明 warn（warn 住接缝扩展位，不触发 122 V2 分区哨兵）", async () => {
    const text = await fsp.readFile(SDK_SERVER_CONTRACT, "utf-8");
    const serverBlock = text.slice(
      text.indexOf("export interface AppServerContext"),
      text.indexOf("export interface AppToolsContext")
    );
    expect(
      serverBlock,
      "server.ts 结构异常：AppServerContext 块解析失败"
    ).toBeTruthy();
    expect(
      /warn\?/.test(serverBlock),
      "AppServerContext 平铺出现 warn——平铺新增字段会打穿 contracts/context.ts " +
        "V2 分区哨兵（AppContextPartitionDrift/probeV2/FieldMeta 登记表）。" +
        "若确要迁平铺（observability 组），须与 TASK-122 冻结面协同改组，" +
        "并同步更新本测试与 AppToolsContext 的关系注释"
    ).toBe(false);
  });

  it("catalog 登记 warn 条目且 FieldMeta/签名与契约一致", () => {
    const entry = findCatalogEntry("runtime.AppResolutionContext.warn");
    expect(entry, "缺 runtime.AppResolutionContext.warn 条目").toBeDefined();
    expect(entry?.kind).toBe("runtime-injection");
    expect(entry?.signature?.trim()).toBe("(code: string, detail: string) => void");
    expect(entry?.fieldMeta).toEqual({
      producer: "host-channel",
      consumer: "app-tools",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    });
  });
});
