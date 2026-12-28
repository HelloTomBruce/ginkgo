import { describe, expect, it } from "vitest";
import {
  fromV2,
  probeV2,
  toV2,
  type AppContextFieldMetaTable,
  type AppContextPartitionDrift,
  type AppRuntimeContextV2,
  type ContextFieldConsumer,
  type ContextFieldLifecycle,
  type ContextFieldProducer,
  type ContextFieldTrustLevel,
} from "./context";
import type { AppServerContext } from "./server";
import type {
  AppSessionContextChannel,
  AppWorkspaceContext,
} from "./workspace";
import type { AppStorageChannel } from "./storage";
import type { AppMcpChannel } from "./mcp";
import type {
  DatasourceCapability,
  DatasourceSelection,
  DatasourceToolsComposition,
} from "./datasource";

/**
 * AppRuntimeContextV2 typed sub-context 契约测试（TASK-122，O4）：
 * 归组完整性（平铺字段集 = V2 展开字段集，无丢失无新增）、双向映射幂等、
 * FieldMeta 必填面、装配点探针哨兵、应用侧 V2 消费示例（三态保真）。
 * 红即契约漂移哨兵——禁止为过测试而放宽断言。
 */

/* ---------------- 测试桩（形状满足契约即可，本文件只测映射保形） ---------------- */

const sessions: AppSessionContextChannel = {
  getContext: async () => undefined,
  updateContext: async () => {},
};
const storage = {} as AppStorageChannel;
const mcp = {} as AppMcpChannel;

/** 全量平铺 ctx：AppServerContext 全部 17 个字段各带具体值（无 undefined 键） */
function fullFlatCtx(): AppServerContext {
  return {
    appId: "app-analytics",
    sessionId: "s-001",
    workspace: { sandboxDir: "/.ginkgo-ws/s-001" } as AppWorkspaceContext,
    mode: "plan",
    confirm: true,
    actionPayload: { answer: "ok" },
    schemaDigestText: "digest-v1",
    activeSources: [
      { id: "db-a", name: "Main DB", kind: "mcp", tools: ["query"] },
    ],
    methodologyText: "methodology-v1",
    messages: [{ role: "user", content: "看下销售额" }],
    userQuery: "看下销售额",
    locale: "zh-CN",
    outputLocale: "en-US",
    enabledSources: ["postgres"],
    sessions,
    storage,
    mcp,
  };
}

/** 归组表（TASK-122 盘点结论的可执行形态；与 contracts/context.ts 注释同步维护） */
const GROUPING_TABLE: Record<keyof AppServerContext, string> = {
  // request 组（8）：逐轮请求输入；enabledSources = 用户选择（selection）
  appId: "request",
  mode: "request",
  confirm: "request",
  actionPayload: "request",
  userQuery: "request",
  locale: "request",
  outputLocale: "request",
  enabledSources: "request",
  // conversation 组（3）：会话身份/历史/状态通道
  sessionId: "conversation",
  messages: "conversation",
  sessions: "conversation",
  // workspace 组（1）：沙箱上下文原样承载（组键即字段键）
  workspace: "workspace",
  // capabilities 组（3）：平台权威/服务端验证后
  activeSources: "capabilities",
  storage: "capabilities",
  mcp: "capabilities",
  // legacy 组（2）：争议待裁决（仓内零生产零消费）
  schemaDigestText: "legacy",
  methodologyText: "legacy",
};

describe("AppRuntimeContextV2 归组完整性（无丢失无新增）", () => {
  it("编译期哨兵：分区漂移差集为 never（平铺 ↔ V2 分区零漂移）", () => {
    const driftFree: AppContextPartitionDrift extends never ? true : false =
      true;
    expect(driftFree).toBe(true);
  });

  it("平铺字段集 = V2 展开字段集（17 键严格相等；observability 预留组零字段）", () => {
    const ctx = fullFlatCtx();
    const v2 = toV2(ctx);
    const flatKeys = new Set(Object.keys(ctx));
    const expanded = new Set<string>();
    for (const g of [v2.request, v2.conversation, v2.capabilities, v2.legacy]) {
      for (const k of Object.keys(g)) expanded.add(k);
    }
    if (v2.workspace !== undefined) expanded.add("workspace");
    // observability 预留组：当前零字段（warn 通道契约化归后续 semver 可选字段）
    expect(Object.keys(v2.observability)).toEqual([]);
    expect(expanded).toEqual(flatKeys);
    expect(expanded.size).toBe(17);
  });

  it("逐字段落组与归组表一致（含值引用级无损：back[k] === ctx[k]）", () => {
    const ctx = fullFlatCtx();
    const back = fromV2(toV2(ctx));
    for (const k of Object.keys(GROUPING_TABLE) as (keyof AppServerContext)[]) {
      expect(back[k]).toBe(ctx[k]);
    }
  });

  it("字段只落声明的组（无重复归组；workspace 组键即字段键）", () => {
    const ctx = fullFlatCtx();
    const v2 = toV2(ctx);
    const groups: Array<[string, object]> = [
      ["request", v2.request],
      ["conversation", v2.conversation],
      ["capabilities", v2.capabilities],
      ["legacy", v2.legacy],
    ];
    for (const [k, group] of Object.entries(GROUPING_TABLE) as [
      keyof AppServerContext,
      string,
    ][]) {
      if (group === "workspace") {
        // workspace 组特殊：无包裹层，组值即字段值
        expect(v2.workspace).toBe(ctx.workspace);
        continue;
      }
      for (const [gName, gObj] of groups) {
        const present = k in gObj;
        if (gName === group) {
          expect(present, `${k} 应在 ${group} 组`).toBe(true);
        } else {
          expect(present, `${k} 不应重复出现在 ${gName} 组`).toBe(false);
        }
      }
    }
  });
});

describe("toV2 / fromV2 双向映射（deprecated adapter）", () => {
  it("full ctx 严格往返零形变（键值全等）", () => {
    const ctx = fullFlatCtx();
    expect(fromV2(toV2(ctx))).toStrictEqual(ctx);
    const v2 = toV2(ctx);
    expect(toV2(fromV2(v2))).toStrictEqual(v2);
  });

  it("幂等：二次往返与一次往返结果严格相等", () => {
    const ctx = fullFlatCtx();
    const once = fromV2(toV2(ctx));
    const twice = fromV2(toV2(fromV2(toV2(ctx))));
    expect(twice).toStrictEqual(once);
    const v2Once = toV2(ctx);
    const v2Twice = toV2(fromV2(toV2(fromV2(v2Once))));
    expect(v2Twice).toStrictEqual(v2Once);
  });

  it("部分字段 ctx 往返保形（键存在性精确；显式 undefined 键不被吞并）", () => {
    const ctx = { appId: undefined, sessionId: "s-002", mode: "build" } as AppServerContext;
    const back = fromV2(toV2(ctx));
    expect(Object.keys(back).sort()).toEqual(["appId", "mode", "sessionId"]);
    expect(back.appId).toBeUndefined();
    const v2 = toV2(ctx);
    expect(Object.keys(v2.request).sort()).toEqual([
      "appId",
      "mode",
    ]);
    expect(Object.keys(v2.conversation)).toEqual(["sessionId"]);
  });

  it("空 ctx 映射为全空组（workspace 缺席 = 平铺缺席语义）", () => {
    const v2 = toV2({});
    expect(v2.request).toStrictEqual({});
    expect(v2.conversation).toStrictEqual({});
    expect(v2.workspace).toBeUndefined();
    expect(v2.capabilities).toStrictEqual({});
    expect(v2.observability).toStrictEqual({});
    expect(v2.legacy).toStrictEqual({});
    expect(fromV2(v2)).toStrictEqual({});
  });

  it("三态 selection 经 V2 投影保持可区分（undefined / [] / 非空）", () => {
    const cases: Array<[DatasourceSelection, string]> = [
      [undefined, "app-default"],
      [[], "explicit-none"],
      [["postgres"], "filtered"],
    ];
    for (const [selection, mode] of cases) {
      const v2 = toV2({ enabledSources: selection });
      // F1.1：三态语义必须保持可区分——V2 投影不得经 truthy 判定坍缩
      expect(v2.request.enabledSources).toBe(selection);
      const back = fromV2(v2);
      expect("enabledSources" in back).toBe("enabledSources" in { enabledSources: selection });
      expect(back.enabledSources).toEqual(selection);
      expect(mode).toBeDefined(); // 消费示例断言见下方 analytics 用例
    }
  });
});

describe("装配点试点探针 probeV2（TASK-122 试点消费证明）", () => {
  it("真实装配形态上零行为透传：返回原 ctx 引用", () => {
    const ctx = fullFlatCtx();
    expect(probeV2(ctx)).toBe(ctx);
  });

  it("哨兵：未归组的新增平铺字段装配期即抛（静默漂移 → 显式失败）", () => {
    const drifted = { ...fullFlatCtx(), futureField: 1 } as unknown as AppServerContext;
    expect(() => probeV2(drifted)).toThrow(/futureField.*V2 分区/);
  });
});

describe("FieldMeta 必填面（O4 机器可读元数据）", () => {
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

  /** 全字段元数据登记表（17 项；类型缺登记/多登记编译期即错） */
  const TABLE: AppContextFieldMetaTable = {
    appId: { producer: "host-route", consumer: "app-both", lifecycle: "per-turn", trustLevel: "platform-authority" },
    mode: { producer: "host-authority", consumer: "app-both", lifecycle: "per-turn", trustLevel: "platform-authority" },
    confirm: { producer: "host-authority", consumer: "app-both", lifecycle: "per-turn", trustLevel: "platform-authority" },
    actionPayload: { producer: "client-request", consumer: "app-both", lifecycle: "per-turn", trustLevel: "host-normalized" },
    userQuery: { producer: "host-derived", consumer: "app-both", lifecycle: "per-turn", trustLevel: "client-data" },
    locale: { producer: "client-request", consumer: "app-prompt", lifecycle: "per-turn", trustLevel: "client-data" },
    outputLocale: { producer: "client-request", consumer: "app-prompt", lifecycle: "per-turn", trustLevel: "client-data" },
    enabledSources: { producer: "client-request", consumer: "app-tools", lifecycle: "per-turn", trustLevel: "client-data" },
    sessionId: { producer: "client-request", consumer: "app-both", lifecycle: "per-session", trustLevel: "platform-authority" },
    messages: { producer: "client-request", consumer: "app-both", lifecycle: "per-turn", trustLevel: "client-data" },
    sessions: { producer: "host-channel", consumer: "app-both", lifecycle: "per-session", trustLevel: "platform-authority" },
    workspace: { producer: "host-channel", consumer: "app-tools", lifecycle: "per-session", trustLevel: "platform-authority" },
    activeSources: { producer: "host-assembly", consumer: "app-prompt", lifecycle: "per-turn", trustLevel: "platform-authority" },
    storage: { producer: "host-channel", consumer: "app-tools", lifecycle: "per-session", trustLevel: "platform-authority", requiredPermissions: ["app.storage"] },
    mcp: { producer: "host-channel", consumer: "app-tools", lifecycle: "per-session", trustLevel: "platform-authority", requiredPermissions: ["mcp.access"] },
    schemaDigestText: { producer: "none", consumer: "none", lifecycle: "deprecated", trustLevel: "client-data" },
    methodologyText: { producer: "none", consumer: "none", lifecycle: "deprecated", trustLevel: "client-data" },
  };

  it("全字段登记完整（键集 = 平铺字段集）且四必填项词汇合法", () => {
    expect(Object.keys(TABLE).sort()).toEqual(Object.keys(fullFlatCtx()).sort());
    for (const [k, meta] of Object.entries(TABLE)) {
      expect(PRODUCERS, `${k}.producer`).toContain(meta.producer);
      expect(CONSUMERS, `${k}.consumer`).toContain(meta.consumer);
      expect(LIFECYCLES, `${k}.lifecycle`).toContain(meta.lifecycle);
      expect(TRUSTS, `${k}.trustLevel`).toContain(meta.trustLevel);
    }
  });

  it("default-deny 注入通道必填 requiredPermissions；其余字段不声明", () => {
    expect(TABLE.storage.requiredPermissions).toEqual(["app.storage"]);
    expect(TABLE.mcp.requiredPermissions).toEqual(["mcp.access"]);
    for (const [k, meta] of Object.entries(TABLE)) {
      if (k !== "storage" && k !== "mcp") {
        expect(meta.requiredPermissions, k).toBeUndefined();
      }
    }
  });

  it("legacy 死字段已登记零生产零消费（待裁决证据固化）", () => {
    for (const dead of ["schemaDigestText", "methodologyText"] as const) {
      expect(TABLE[dead].producer).toBe("none");
      expect(TABLE[dead].consumer).toBe("none");
      expect(TABLE[dead].lifecycle).toBe("deprecated");
    }
  });

  it("平台权威判别（O4）：selection 与 active 两组信任级分野固化", () => {
    // request.enabledSources = 用户偏好（selection）
    expect(TABLE.enabledSources.trustLevel).toBe("client-data");
    // capabilities.activeSources = 服务端验证后（active）
    expect(TABLE.activeSources.trustLevel).toBe("platform-authority");
    // mode/confirm = 服务端权威归一（请求原文不透传）
    expect(TABLE.mode.trustLevel).toBe("platform-authority");
    expect(TABLE.confirm.trustLevel).toBe("platform-authority");
    // actionPayload = 形状可信内容不可信
    expect(TABLE.actionPayload.trustLevel).toBe("host-normalized");
  });
});

describe("应用侧消费示例：模拟 analytics 经 V2 路径消费数据面（自愿迁移形态）", () => {
  /**
   * analytics 类应用 getTools 的 V2 消费形态：
   * 选择面读 `v2.request.enabledSources`（selection=用户偏好），
   * 能力面读 `v2.capabilities.activeSources`（active=服务端验证），
   * 存储通道读 `v2.capabilities.storage`。
   * composeDatasourceTools 形参模拟 L2 @ginkgolab/datasources 的组合器
   * （真实注入归该包领地，本测试只证 V2 读取路径）。
   */
  function analyticsLikeGetToolsViaV2(
    ctxFlat: AppServerContext,
    composeDatasourceTools: (selection: DatasourceSelection) => DatasourceToolsComposition
  ) {
    const ctx = toV2(ctxFlat);
    const selection: DatasourceSelection = ctx.request.enabledSources;
    return {
      selection,
      active: ctx.capabilities.activeSources ?? [],
      storageAvailable: ctx.capabilities.storage !== undefined,
      ...composeDatasourceTools(selection),
    };
  }

  const composeStub = (selection: DatasourceSelection): DatasourceToolsComposition => {
    if (selection === undefined) {
      return { tools: { "db_a_sql": {} }, activeSources: [], diagnostics: [], resolution: "app-default" };
    }
    if (selection.length === 0) {
      return { tools: {}, activeSources: [], diagnostics: [], resolution: "explicit-none" };
    }
    return { tools: { "postgres_sql": {} }, activeSources: [], diagnostics: [], resolution: "filtered" };
  };

  it("三态 selection 在 V2 路径下逐态走对分支（零 truthy 坍缩）", () => {
    expect(
      analyticsLikeGetToolsViaV2({ enabledSources: undefined }, composeStub).resolution
    ).toBe("app-default");
    expect(
      analyticsLikeGetToolsViaV2({ enabledSources: [] }, composeStub).resolution
    ).toBe("explicit-none");
    const filtered = analyticsLikeGetToolsViaV2({ enabledSources: ["postgres"] }, composeStub);
    expect(filtered.resolution).toBe("filtered");
    expect(filtered.selection).toEqual(["postgres"]);
    expect(Object.keys(filtered.tools)).toEqual(["postgres_sql"]);
  });

  it("能力面经 V2 组读取：activeSources 与 storage 通道可达", () => {
    const result = analyticsLikeGetToolsViaV2(fullFlatCtx(), composeStub);
    expect(result.active).toEqual(fullFlatCtx().activeSources);
    expect(result.storageAvailable).toBe(true);
    // 未声明 app.storage 的应用：通道缺席（default deny）→ V2 读取为 undefined
    expect(toV2({}).capabilities.storage).toBeUndefined();
  });

  it("ctx.datasources 注入（F1.5，并行线接线）后的 V2 消费路径类型级模拟", () => {
    // datasources 能力当前尚未进 AppServerContext 平铺字段集（归 datasources 包
    // 并行线领地）；接线后落平铺 → 归组进 capabilities。此处以类型并集模拟未来
    // 形态，演示应用经 V2 组消费 capability 的目标形状。
    const v2 = toV2(fullFlatCtx());
    const capabilities = v2.capabilities as typeof v2.capabilities & {
      datasources?: DatasourceCapability;
    };
    const ds: DatasourceCapability = {
      resolveSessionSources: (selection) => ({
        activeSources:
          selection === undefined || selection.includes("postgres")
            ? [{ id: "postgres", name: "PG", kind: "db", dbType: "postgres" }]
            : [],
        diagnostics: [],
        mode: selection === undefined ? "app-default" : selection.length === 0 ? "explicit-none" : "filtered",
      }),
    };
    capabilities.datasources = ds;
    expect(
      capabilities.datasources?.resolveSessionSources(undefined).mode
    ).toBe("app-default");
    expect(
      capabilities.datasources?.resolveSessionSources([]).mode
    ).toBe("explicit-none");
    expect(
      capabilities.datasources?.resolveSessionSources(["postgres"]).activeSources
    ).toEqual([{ id: "postgres", name: "PG", kind: "db", dbType: "postgres" }]);
  });
});

/** AppRuntimeContextV2 形状导出冒烟（类型面可从 app-sdk 桶导入消费） */
describe("V2 类型公共面", () => {
  it("toV2 产物满足 AppRuntimeContextV2 形状（六组齐全）", () => {
    const v2: AppRuntimeContextV2 = toV2(fullFlatCtx());
    expect(Object.keys(v2).sort()).toEqual(
      ["capabilities", "conversation", "legacy", "observability", "request", "workspace"].sort()
    );
  });
});
