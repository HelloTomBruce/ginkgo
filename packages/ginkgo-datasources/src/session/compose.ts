/**
 * composeDatasourceTools —— 数据源组合面窄接口（RFC T0.6 §2 契约一 · F1.3/F1.7）。
 *
 * 职责（TASK-104）：
 * - 内部先调 resolveSessionSources（TASK-103 产物）得到 resolution +
 *   activeSources + diagnostics——F1.3「activeSources 与 enabledSources 同源」
 *   由同一 resolver 产物直接透出保证，本文件不做第二份三态筛选；
 * - 逐 active source 经 manager 窄接口取工具绑定：**复用 `manager.tools(conf)`
 *   既有产物**（`${sourceId}_${name}` 命名 + 共享守卫管线 call），不重复合成
 *   SQL 通道（Phase 2 迁移线的 executor 收口不受本文件影响）；
 * - 每个工具附 RFC §4.2 descriptor 词汇元数据：sourceId / permissions 建议 /
 *   mutating / timeoutClass / hasOwnTimeout（结构化元数据，写入方无需 import
 *   harness-core——RFC F3.3 归属裁决）；
 * - 有成功源时部分源失败 fail-soft 进 diagnostics（不抛错，对齐 F1.3 纪律；
 *   全部源失败同样不抛错——tools 为空 + 逐源诊断，F1.2「诊断不抛错」纪律延伸）。
 *
 * 归属与纪律：
 * - adapter 住 datasources L2 子出口 `./session`（F1.7：app-sdk 协议 /
 *   datasources 适配 / app-kit 零 datasources 职责，D1）；
 * - 输入为窄接口（Q1.2：不假设宿主 manager 单例；真实 `DatasourceManager`
 *   结构兼容本接口）——「不泄露 raw manager」规则同时约束输入形状与输出面；
 * - queryPolicy 仅透传登记、**不消费实现**（不调 resolveQueryPolicy/executor）：
 *   消费归 Phase 2 manager binding 迁移完成后的绑定层（本卡边界）；
 * - manager.ts / gateway 既有路径只读 import，零修改（并行迁移线隔离）。
 */
import type {
  DatasourceSelection,
  DatasourceSelectionDiagnostic,
  DatasourceToolsComposition,
} from "@ginkgolab/app-sdk";
import type { QueryPolicy } from "../gateway/policy";
import type { DynamicSourceConfig } from "../config";
import type { DatasourceToolBinding } from "../manager";
import {
  resolveSessionSources,
  type SessionSourcesManager,
} from "./resolveSessionSources";

/**
 * 组合器所需的窄 manager 面（`DatasourceManager` 的结构子集）：
 * resolver 面（resolveActive/list，承自 SessionSourcesManager）+
 * 绑定面（get/tools）。不引入任何写面（writeConfig/upsert/delete/connect/
 * health…）——F1.3 窄接口纪律对输入同样成立。
 */
export interface ComposeDatasourcesManager extends SessionSourcesManager {
  /** 按 id 取源配置（`tools(conf)` 的 conf 事实来源） */
  get(id: string): DynamicSourceConfig | undefined;
  /** 既有工具绑定产物（命名/守卫管线均由 manager 侧完成）——复用，不重复合成 */
  tools(s: DynamicSourceConfig): Promise<DatasourceToolBinding[]>;
}

/**
 * RFC §4.2 descriptor 词汇在数据源工具上的装配时取值（词汇表冻结见 RFC F3.1；
 * 本包不 import harness-core——工具对象是结构化元数据标记，F3.3）。
 */
export interface DatasourceToolDescriptor {
  /** 装配时归属标注（遥测归因 / 冲突诊断 / 契约二 cancel 路由键） */
  sourceId: string;
  /**
   * 权限建议（default-deny 门禁输入）：数据源工具统一建议 `datasources.read`
   * （与 F1.5 注入门同一词汇；静态应用仍以 server.toolPermissions 为权威，
   * descriptor.permissions 是动态工具族的映射位，F3.2）。
   */
  permissions: "datasources.read";
  /** 副作用声明：与 adapters/ai.ts 同源判定（`binding.mutating === true`，默认 false） */
  mutating: boolean;
  /** 时长档位（advisory）：数据源查询受引擎级语句超时约束（RFC §3.7 agent-query 5s） */
  timeoutClass: "standard";
  /**
   * T2 权威位（参照 adapters/ai.ts T2 语义）：数据源工具**不声明自带超时**
   * （ai.ts 同源现状：纳入平台统一超时兜底；引擎级超时按方言参差，Phase 2
   * executor watchdog 落地后如需改标，属 F3.1 词汇内取值更新）。
   */
  hasOwnTimeout: boolean;
}

/** 组合产物中的单个工具：manager 既有绑定原样透出 + descriptor 元数据 */
export type ComposedDatasourceTool = DatasourceToolBinding & DatasourceToolDescriptor;

/**
 * 组合结果。RFC §2.2 冻结形状（DatasourceToolsComposition 四字段）之上**只**
 * 增设 queryPolicy 透传登记位——结构兼容 L0 契约（多出的可选字段不破坏消费面）。
 */
export interface ComposedDatasourceTools extends DatasourceToolsComposition {
  /**
   * 透传登记（不消费实现）：本组合器不校验、不解析、不下发该 policy——
   * 消费归 Phase 2 binding 迁移完成后的绑定层（届时经 resolveQueryPolicy
   * 解析并按 §3.7 agent-query 语义执行）。缺省时本字段不挂载。
   */
  queryPolicy?: QueryPolicy;
}

/** RFC §2.2 options 逐字（manager 窄接口 / selection / queryPolicy / appId / sessionId） */
export interface ComposeDatasourceToolsOptions {
  /** 窄接口：宿主 canonical 单例或应用自建实例皆可注入（Q1.2），真实 manager 结构兼容 */
  manager: ComposeDatasourcesManager;
  /** 会话级三态选择（F1.1 逐字冻结；三态可区分，禁止 truthy 合并） */
  selection: DatasourceSelection;
  /** 仅透传登记（见 ComposedDatasourceTools.queryPolicy），本卡不消费 */
  queryPolicy?: QueryPolicy;
  /** 归属登记（fail-soft 遥测 warn 明细携带；v1 不进组合面输出） */
  appId?: string;
  sessionId?: string;
}

/** descriptor 元数据装配（binding 其余字段原样保留，call 引用不变） */
function withDescriptor(
  binding: DatasourceToolBinding,
  sourceId: string
): ComposedDatasourceTool {
  return {
    ...binding,
    sourceId,
    permissions: "datasources.read",
    mutating: binding.mutating === true,
    timeoutClass: "standard",
    hasOwnTimeout: false,
  };
}

/**
 * 组合数据源工具（F1.3：应用消费数据源的**唯一**组合出口）。
 *
 * 失败语义（fail-soft，永不 throw）：
 * - 单源 `get` 取回失败 / `tools` 绑定抛错 → 该源本轮零工具 + 结构化诊断 +
 *   console.warn 遥测（appId/sessionId 进明细），其余源照常组合；
 * - 诊断码沿用冻结枚举（F1.2：unknown-source/disabled-source）。绑定失败与
 *   选择期「id 未登记」语义不同，但冻结枚举无第三码——按「本轮无法解析出
 *   可用源」归 unknown-source，message 精确区分成因（RFC 增补专用码须走 ADR，
 *   见遗留问题）。
 */
export async function composeDatasourceTools(
  opts: ComposeDatasourceToolsOptions
): Promise<ComposedDatasourceTools> {
  const { manager, selection, queryPolicy, appId, sessionId } = opts;

  // F1.3 同源：resolution/activeSources/diagnostics 全部来自 resolver 既有产物
  const resolution = resolveSessionSources(manager, selection);
  const diagnostics: DatasourceSelectionDiagnostic[] = [...resolution.diagnostics];
  const tools: Record<string, unknown> = {};

  for (const source of resolution.activeSources) {
    try {
      const conf = manager.get(source.id);
      if (!conf) {
        diagnostics.push({
          id: source.id,
          code: "unknown-source",
          message:
            `数据源已通过选择解析激活，但配置面取回失败（get→undefined），本轮 fail-soft 跳过工具绑定: ${source.id}`,
        });
        console.warn(
          `[datasources] compose fail-soft(get): source=${source.id} appId=${appId ?? "-"} sessionId=${sessionId ?? "-"}`
        );
        continue;
      }
      // 复用 manager.tools 既有产物：命名 `${sourceId}_${name}`、inputSchema、
      // call 走共享守卫管线——本组合器零 SQL 通道合成（Phase 2 收口不受影响）
      const bindings = await manager.tools(conf);
      for (const binding of bindings) {
        tools[binding.name] = withDescriptor(binding, source.id);
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      diagnostics.push({
        id: source.id,
        code: "unknown-source",
        message: `数据源工具绑定失败（fail-soft，本轮无工具）: ${source.id} — ${detail}`,
      });
      console.warn(
        `[datasources] compose fail-soft(tools): source=${source.id} appId=${appId ?? "-"} sessionId=${sessionId ?? "-"}: ${detail}`
      );
    }
  }

  const composition: ComposedDatasourceTools = {
    tools,
    activeSources: resolution.activeSources,
    diagnostics,
    resolution: resolution.mode,
  };
  // 透传登记：仅挂载，不消费（不调 resolveQueryPolicy，不触达 executor）
  if (queryPolicy !== undefined) {
    composition.queryPolicy = queryPolicy;
  }
  return composition;
}
