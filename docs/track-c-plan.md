# 轨道 C 实施方案：生态地基（C1–C5 详设 · 影响面分析 · 架构影响评估）

> **定位**：本文是 [iteration-plan-v0.7.md](iteration-plan-v0.7.md) §1 轨道 C 各工作项的**唯一详细设计事实来源**（体例同 [security-track-a-plan.md](security-track-a-plan.md) / [track-b-plan.md](track-b-plan.md)）。证据基线 2026-12-29（轨道 A/B 合并后）。
>
> **轨道 C 的性质**：A 修安全旁路、B 激活沉没资产，C 解决「**第三方开发者能不能顺利做出应用并留下来**」——五项全部来自 DX 评审与评测发现的真实摩擦点，无安全敏感面，风险集中在「契约面变更的兼容纪律」。

---

## 1. C1：defineApp 工具类型推导（类型先行，运行时渐进）

### 1.1 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | `defineApp` 已含 runtime 验证与字段补全（非恒等）；但工具面无类型契约 | `app-sdk/src/define.ts` |
| 2 | 模板工具写法：AI SDK 原生 `tool({ inputSchema: jsonSchema<{text:string}>(...), execute })`——类型要**手写两份**（schema 字段一遍 + 泛型一遍）；且模板注释把 zod 路径（harness-core `zodTool`）标注为「生产建议，需另声明 harness-core 依赖」 | `app-build/template/src/server.ts:73-88` |
| 3 | `getTools` 契约返回宽类型——工具表进 server 契约后工具名级类型丢失（DX 评审：类型安全 2/5 vs 契约工程 5/5） | app-sdk `contracts/server.ts` |
| 4 | `zodTool`（zod 单一事实源：模型侧 schema 与 execute 校验同源）在 harness-core——L0 不能反向依赖 | harness-core tools 出口 |

### 1.2 设计

**app-sdk 新 `contracts/tools.ts`**（isomorphic，零运行时依赖——L0 红线）：

```ts
import type { z } from "zod";   // peer 类型（zod 已是 app-sdk 既有 peer/依赖面）

export interface AppToolDef<I, O> {
  description: string;
  /** zod 单一事实源（推荐）或 AI SDK jsonSchema（兼容现状） */
  inputSchema: z.ZodType<I> | { type: "jsonSchema"; schema: unknown };
  execute(args: I, ctx: AppToolsContext): Promise<O>;
}

/** 类型推导 helper（恒等运行时）：schema 推 execute 入参，工具名进契约面 */
export function defineTools<T extends Record<string, AppToolDef<any, any>>>(t: T): T;

/** server 契约可选新面：getTools 返回 defineTools 产物时保留键级类型 */
export type AppToolTable = ReturnType<typeof defineTools>;
```

- **兼容纪律（实施期回写，评审 R1）**：原设计「getTools 返回类型双兼容放宽一个版本」**取消**——`AppToolTable`（`Record<string, AppToolDef<any, any>>`）结构上是现有 `getTools` 返回签名（`Record<string, unknown>`）的子类型，赋值兼容天然成立，无需放宽；`AppToolTable` 作为宽契约面使用（键级类型经 `defineTools` 字面量推断承载，非该别名）；
- **模板改造**：`template/src/server.ts` 的示例工具改用 `defineTools` + zod（单一事实源示范：删手写泛型）；「生产建议 zodTool」注释改指向 defineTools（默认轻依赖路径）；
- **不做**：运行时 schema 执行上移 L0（zodTool 仍在 harness-core）、AI SDK 类型穿透（请求级泛型）。

### 1.3 验收与交付单元

- 验收：模板工具 `execute` 入参有类型推导（IDE 截图入 PR）；旧应用 `pnpm verify` + 外仓烟测零破坏；类型面单测（工具名键级保留、schema 推导正确性）。
- 交付单元：[x] C1-a 类型契约 + defineTools（contracts/tools.ts，评审 C1 修正/R1 兼容纪律回写在案）；[x] C1-b 模板改造 + 单测（template server.ts defineTool+defineTools；tools.test.ts 5 用例）。

---

## 2. C2：外仓自足接入指南 + UiSpec 最小示例

### 2.1 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | 接入指南多处锚点指向仓内 `i18n-plan §4/§5`（外仓拿不到），关键解析规则靠跳转 | 指南 :24,191,342,345,388,848 |
| 2 | `RFC-2 F4.9` 锚点（:47）已带内联半句自足说明——i18n 锚点未做 | 同上对照 |
| 3 | UiSpec DSL 无最小可抄示例：模板 clientRuntime 只有 WorkspaceComponent 计数器；唯一 UiSpec 实例（analytics）在外仓 | `app-build/template/src/clientRuntime.tsx` |

### 2.2 设计

- **自足化判据**：外仓开发者只凭 npm 包 + 文档站完成接入。改法：每处 `i18n-plan §N` 锚点内联**一句话关键规则**（如「覆盖层不是替换：扁平字段照旧必填」——:191 实际已内联了，把其余锚点补齐同款处理），仓内文档链接降级为「设计细节延伸阅读」（缺失不阻断）；
- **UiSpec 最小示例**：`template/src/clientRuntime.tsx` 增最小 `uiSpecLibrary` 导出（`createLibrary` + Root + 单 InsightBox 组件 + ```ginkgo 围栏产出说明注释）——**选模板内示例**（v0.7 计划已定：零分支复杂度）；模板 buildSystemPrompt 同步一句「产出看板用 ```ginkgo 围栏 + 已注册组件」；
- 验收：删掉仓内 docs 目录后按指南走通 create→dev→verify 全流程（自查清单入 PR）；模板产物含可运行 UiSpec 示例。

### 2.3 交付单元

- [x] C2-a 指南锚点自足化（zh/en 同步）✅（2026-12-30：actionPolicies guideRef 去 RFC-2 仓内引用改自足描述——能力矩阵自动重渲染；扫描确认无其余仓内计划文档锚点）
- [x] C2-b 模板 UiSpec 最小示例 + prompt 同步 ✅（clientRuntime.tsx C2-b InsightBox：createLibrary/defineComponent + Node 求值 try/catch；server.ts prompt 含 ginkgo 围栏产出指引——实施首日定稿选了模板内示例）

---

## 3. C3：dev 期静默降级告警（IIFE 导出面运行时校验）

### 3.1 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | 静默回落实证点：`useAppClientEntry.ts:182` `runtimeModule?.WorkspaceComponent ?? null`——平铺读取，插件嵌套导出（包一层对象再导出）→ 取不到 → null → 宿主回落通用视图，**零告警** | hooks + template clientRuntime.tsx:15-19 红线注释（全靠读文档） |
| 2 | 静态档已有 `ginkgo app verify` source 词表兜底——但 dev 期跑的是 tsup watch 产物，verify 不在环上 | DX 评审 |

### 3.2 设计

- **校验点**：`useAppClientEntry` 拿到 `runtimeModule` 后，对比**应用 client 契约声明**与**实际导出键**：
  - 契约 `workspaceMount/hasWorkspace` 声明 → `WorkspaceComponent` 导出缺失 → warn；
  - 契约 `uiSpecLibrary` 声明 → 导出缺失 → warn；
  - `MessageBlockExtension` 同理；
  - 导出对象疑似**嵌套形态**（唯一键为 `__GINKGO_PLUGIN__` 且其值为对象）→ 专门 warn「嵌套导出，请改顶层平铺」（最高频踩坑，独立文案）；
- **告警通道**：dev 构建 `console.warn`（`[client-entry]` 前缀 + appId + 缺失键清单）；生产构建静默（`process.env.NODE_ENV` 判定）；
- **不做**：dev-status API 扩展（角标 UI 留给后续迭代——console.warn 已消除「静默」）、静态档重复校验。

### 3.3 验收与交付单元

- 验收：故意嵌套导出的插件在 dev 下出 warn（负测）；正常插件零噪音（正测）。
- 交付单元：[x] C3 useAppClientEntry 校验 + 负正测 ✅（useAppClientEntry.ts 三类检测：嵌套导出独立文案/未知键/声明缺失；NODE_ENV 生产静默；9 用例含负测嵌套与正测零噪音）。

---

## 4. C4：测试桩扩容（app-sdk/testing 门禁语义模拟）

### 4.1 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | `testing.ts` 仅 2 桩（createMockServerContext/createMockActionContext）——default-deny 剥离、审批求值、storage 语义应用单测不可模拟 | `app-sdk/src/testing.ts`（71 行） |
| 2 | 可复用的 L0 现成函数：`filterToolsByPermission`（permissions.ts:74，gateAppTools 的执法内核）、`evaluateApprovalRule`/`matchApprovalRuleForTool`（approval.ts）、`createAppStorage`（storage.ts） | 全在 L0——桩零新依赖 |

### 4.2 设计（全部落 `app-sdk/src/testing.ts`，复用 L0 自有函数——不是重新实现宿主）

```ts
/** 模拟宿主 gateAppTools 的剥离语义（执法内核同源：L0 filterToolsByPermission） */
export function simulateToolGate(input: {
  tools: Record<string, unknown>;
  toolPermissions: Record<string, AppPermission>;
  grantedPermissions: string[];   // 或 { fullAccess: boolean; grantedPermissions: string[] }
}): { tools: Record<string, unknown>; stripped: Record<string, { reason: string }> };

/** 模拟审批规则求值（L0 matchApprovalRuleForTool 直通） */
export function simulateApprovalMatch(rules, toolName, args): ToolApprovalMatch | undefined;

/** 内存版应用私有存储（createAppStorage 同语义、零 fs——单测不落盘） */
export function createMockAppStorage(): AppStorageChannel;
```

- **JSDoc 定位声明**（评审纪律）：「桩模拟宿主**语义**供应用单测快速反馈；执法点在宿主，桩不是执法——发布前仍须 `ginkgo app verify`」；
- **不做**：mock 宿主 IO 面（遥测/会话通道）、端到端装配模拟。

### 4.3 验收与交付单元

- 验收：三桩单测（含与 L0 函数一致性对照）；模板附带示例测试改用新桩（示范）。
- 交付单元：[x] C4 三桩 + 单测 + 模板示例更新 ✅（simulateToolGate/simulateApprovalMatch/createMockAppStorage + testing.test.ts；模板示范走 JSDoc 形态——脚手架无测试基建，加 vitest 超出模板重量）。

---

## 5. C5：ginkgo-memory RFC（只设计，不实施）

### 5.1 背景与锚点

- roadmap §1①（★★★ 首位）：「跨会话记忆、用户偏好、轻量知识库——general/客服/研究类应用共同刚需」；锚点：sessions 通道先例（pendingPlan 同模式扩展）+ harness tokenizer 做记忆预算；
- 评测审计对标：Claude memory 工具 / LangGraph store / DSH 记忆图谱——平台缺口的性质是「应用粘性」而非「平台能力」：**记忆语义必须应用自持**（客服记忆≠研究记忆），平台只供基建；
- 不做实现的原因（维持「预付架构税」纪律）：真实需求未到排期窗口，先固化设计防「临场发明契约」。

### 5.2 RFC 大纲（产出 `docs/ginkgo-memory-rfc.md`）

1. **契约位**：`AppPermission` 增 `memory.read/write`（沿用通道注入闸口模式）；`ctx.memory` 句柄（`remember(entry)` / `recall(query, opts)` / `forget(id)`）——签名草案与 `ctx.storage`/`ctx.mcp` 同构；
2. **存储布局**：`<GINKGO_HOME>/data/memory/<appId>/`（per-app 隔离，路径监狱同 storage）；条目结构（内容 + 向量占位 + metadata + TTL）；
3. **召回注入通道**：候选方案对比（A：turnAssembly 系统段注入循 pendingHumanInput 先例；B：工具化 recall 让模型主动查）——RFC 给倾向与理由；
4. **与应用自持语义的边界**：平台供「存取 + 预算 + 隔离」基建；记什么/何时记/召回排序权重 = 应用 prompt 自持（五原则「语义声明化」）；
5. **预算与治理**：harness tokenizer 做召回条目预算（roadmap 锚点）；审计面；
6. **开放问题清单**（向量库选型时机、跨应用共享记忆的边界、多租户）。

### 5.3 交付单元

- [x] C5 RFC 文档 ✅（docs/ginkgo-memory-rfc.md：契约位/存储布局/工具化召回取向/预算治理/开放问题七节齐备）
- [ ] 评审会（人工步骤——结论回填 RFC §7 后进 v0.8 排期）

---

## 6. 影响面分析

### 6.1 文件级变更清单

| 项 | 新增 | 修改 | 测试 |
| --- | --- | --- | --- |
| C1 | app-sdk `contracts/tools.ts` | contracts/server.ts（返回放宽）、app-build template server.ts、模板 CONTRACT.md | 类型面单测 + 模板 verify |
| C2 | — | app-integration-guide.md（zh/en）、template clientRuntime.tsx + server.ts prompt | verify + 外仓自查清单 |
| C3 | — | useAppClientEntry.ts | 负正测（嵌套/缺失/正常） |
| C4 | — | app-sdk testing.ts、模板示例测试 | 三桩单测 |
| C5 | docs/ginkgo-memory-rfc.md | — | —（评审文档） |

### 6.2 行为影响与兼容性

| 项 | 行为变化 | 兼容 |
| --- | --- | --- |
| C1 | 无运行时行为变化（纯类型 + 恒等 helper） | getTools 返回放宽双兼容一个版本 |
| C2 | 模板产物多了 uiSpecLibrary 示例（新 create 的应用才有） | 存量应用零影响 |
| C3 | dev 构建新增 warn（生产静默） | 零破坏 |
| C4 | testing 子出口纯增 | 零破坏 |
| C5 | 零代码 | — |

**clientAbi 不 bump**（插件契约面零变化）；`capabilityCatalog` 无新词汇（C5 的 memory.* 词汇属 RFC 阶段，不进本期 catalog）。

### 6.3 既有测试影响

`layering-guard`（components 出口分层）不受影响；`capability-matrix-guard` 不受影响（无新契约接缝）；C1 的 server 契约放宽需过 `app-sdk` 类型守卫；C3 需要新增 useAppClientEntry 测试（该 hook 此前有无测试？实施时查——有则扩展）。

---

## 7. 架构影响评估

### 7.1 五条底座原则符合性

| 原则 | 落点 | 符合性 |
| --- | --- | --- |
| 契约先行 | C1 defineTools 在 L0 声明（contracts/tools.ts）；C5 RFC 先于实现 | ✅ |
| 组合根唯一 | 零新配置面/appId 字面量 | ✅ |
| 语义声明化 | C3 告警读 client 契约声明 vs 导出（数据对比非话术正则）；C5 记忆语义应用自持 | ✅ |
| API 薄壳化 | 零新路由 | ✅ |
| 依赖单向 | C1/C4 全在 L0（零新依赖——zod 是 app-sdk 既有 peer 面）；C3 在宿主 hooks（读契约数据合法） | ✅ |

### 7.2 分层与红线

- C1 类型契约在 L0、`zodTool` 仍在 harness-core（运行时执行不下移——L0 零运行时依赖红线保持）；
- C3 校验在宿主 hooks（消费契约数据），不进 llm/内核；
- C4 桩复用 L0 自有函数（filterToolsByPermission/matchApprovalRuleForTool）——**不是**重新实现宿主执法（无「near-duplicate helper」问题：宿主 gateAppTools 是 IO 包装，桩是语义直通）；
- C5 RFC 明确「平台基建 + 应用自持语义」边界（预写五原则符合性，防实施期越界）。

### 7.3 对后续演进的铺垫

- C1 defineTools 是未来「工具市场/工具签名校验」的类型地基；
- C3 的声明-导出对比模式可复用到未来新插槽（一次基建）；
- C5 RFC 评审通过即解除「应用粘性」这个生态最大缺口的排期障碍。

---

## 8. 风险与回滚

| # | 风险 | 缓解 | 回滚 |
| --- | --- | --- | --- |
| 1 | C1 server 契约放宽引发隐性类型放宽（unknown 逃逸） | 双兼容仅一个版本 + 类型面单测锁键级保留 | 收紧回滚（类型层，无运行时影响） |
| 2 | C2 UiSpec 示例成为维护负担（模板改动牵连 verify 守卫） | 示例最小化（单组件）；cli-template-guard 联动验收 | 删示例段 |
| 3 | C3 warn 噪音（合法场景误报，如懒加载插槽） | 校验只对比「契约显式声明」的键；误报场景白名单机制预留 | warn 降级为 dev-status 仅记录 |
| 4 | C4 桩与宿主执法语义漂移 | 桩复用 L0 函数（同源）；JSDoc 定位声明；app verify 为最终防线 | 删桩（应用退回 verify 路线） |
| 5 | C5 RFC 与未来实施脱节 | RFC 含开放问题清单 + 评审记录；进 v0.8 排期时以 RFC 为唯一事实来源 | RFC 归档（零成本） |

## 9. 文档同步义务（发版前 checklist）


- [x] `docs/app-integration-guide.md` + en：defineTools 用法（C1）✅（2026-12-30，能力消费段）+ testing 桩清单（C4）
- [x] UiSpec 模板示例指引（C2）✅（模板 server.ts prompt 已含围栏指引）
- [x] `docs/app-design-patterns.md`：工具类型推导模式（C1）✅（§3.0）
- [x] `docs/architecture-map.md`：§7 契约索引（contracts/tools.ts）✅（server 表 defineTool/defineTools 行）
- [x] `docs/ginkgo-memory-rfc.md`（C5 新建）✅（七节齐备；评审会待人工回填 §7）
- [x] `docs/iteration-plan-v0.7.md` §1 轨道 C：完成项标日期 ✅（2026-12-30）
- [x] 本文档：实施偏差回写 ✅（各交付单元行内注记）

## 10. 任务票清单

| 票 | 名称 | 前置 | 量 | 独立验收 |
|---|---|---|---|---|
| C1-a | contracts/tools.ts 类型契约 + defineTools | — | 1d | 类型面单测 + 旧应用零破坏 |
| C1-b | 模板改造 + server 契约放宽 + CONTRACT.md 同步 | C1-a | 1d | 模板 execute 有推导 + verify 绿 |
| C3 | useAppClientEntry 声明-导出校验 + 负正测 | — | 1d | 嵌套导出 warn / 正常零噪音 |
| C2-a | 指南锚点自足化（zh/en） | — | 1d | 删仓内 docs 走通接入自查 |
| C2-b | 模板 UiSpec 最小示例 + prompt 同步 | — | 1d | 模板产物含可运行示例 + verify 绿 |
| C4 | testing 三桩 + 单测 + 模板示例更新 | — | 1.5d | 三桩单测 + 模板示例改用 |
| C5 | ginkgo-memory RFC + 评审会 | — | 1d | RFC 评审通过进 v0.8 |

> 合计约 7.5 人日。建议执行序：**C1-a → C1-b**（开发者第一触点）→ **C3**（最小成本消最大静默坑）→ **C2-a → C2-b**（文档随 C1 新 API 一起改，避免二次返工）→ **C4** → **C5**（RFC 从容写）。C2-a/C3/C4 无相互依赖可并行。

---

*维护约定：本文是轨道 C 唯一详设事实来源；实施中与本文冲突先改本文再动码；C5 RFC 评审结论回填本文 §5。*
