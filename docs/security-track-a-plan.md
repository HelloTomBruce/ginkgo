# 轨道 A 实施方案：安全闭环（A1–A5 详设 · 影响面分析 · 架构影响评估）

> **定位**：本文是 [iteration-plan-v0.7.md](iteration-plan-v0.7.md) §2 轨道 A 各工作项的**唯一详细设计事实来源**（调度层不复制设计；本文与其冲突时以本文为准并回改计划）。证据基线 2026-12-29（v0.6.0），全部结论经代码第一手复核（含两轮证据包交叉校验）。
>
> **对 v0.7 计划的两处口径修正**（已回写计划，见 §8）：
> ① A2 的「HTTP 鉴权凭据收口」**已存在**——`mcpStore.ts` 的 `splitServerSecrets`/`hydrateServer` 已把 headers 拆进 `secrets/mcp/<id>.json`（0600）并在载入时回填，config 只留 `secretRef`；A2 范围收窄为 stdio env 白名单；
> ② `AppPermission` 现为 **7 值**（非 8）；且 B1 引用的 `LLM_TIER_B_BUDGET` env 全仓已不存在，Tier B 预算变量需新增登记。

---

## 1. A1 工具面服务端审批门（前置阻断）

### 1.1 问题与现状证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | 审批规则是 client 契约声明：`approvalRules?: AppToolApprovalRule[]`（字段 `id?/toolName/riskLevel/argsMatch/condition`） | app-sdk `contracts/client.ts:265,65-72` |
| 2 | 规则只下发到**客户端**（clientProjection 剥离 condition 函数后随 `/api/apps` 下发）；服务端 llm handler 的 `AppServerContext` 无此字段 | `clientProjection.ts:114-116`；app-sdk `contracts/server.ts:30-55` |
| 3 | 客户端求值且 fail-open：`matchesApprovalRule` 求值异常一律 `return false` + warnOnce | `src/lib/apps/approvalRules.ts:14-45`（异常分支 :24-27/:38-40） |
| 4 | 审批卡渲染于工具 result 之后，点「批准」= 注入一条自由文本 prompt——**工具已执行完毕** | `ToolInvocationCard.tsx:185-198`（`onRendererAction({prompt})`）、:117（`isRunning = state !== "result"`）、:200-208 |
| 5 | 服务端已有审批求值先例：action/HTTP 面经 `evaluateExecutionGate` 求值，规则取数 = `appRegistry.getEnabled(appId)?.client?.approvalRules`（内存注册表），悬空 ruleId fail-closed | `executionGate.ts:345-368`；取数调用点 `action/route.ts:120`、catch-all `route.ts:115` |
| 6 | HITL 挂起机械已验证：持久化 → data part 下发 → `onSuspended()`（写挂起终态 + 独立 suspendAbort 正常暂停）→ 下一轮 turnAssembly 读标记/清标记/注系统段 | `hitl.ts:58-80`；`handler.ts:286-294`；`finishPipeline.ts:488-495`；`turnAssembly.ts:263-282`；`platformPrompt.ts:80-103` |
| 7 | 死锁守卫只对 `isToolFailureLike` 结果计数，签名 = `toolName + stableStringify(args)` 的 sha256（可复用）；包装在 instrumentTools 切面**之外** | `deadlockGuard.ts:44-60,63-64,91-96` |
| 8 | 工具切面链：telemetry→readonly→safeExecution→timeout；instrumentTools 的两个调用点都在 turnAssembly（MCP :128 / app 工具 :210） | `toolCapability.ts:115-121`；`turnAssembly.ts:128,210` |

**语义缺陷定性**：现状是「事后追认」（UI 确认感），不是强制门。对比 Claude Agent SDK `canUseTool` / LangGraph `interrupt()`+checkpoint，缺的是**执行前阻断 + 挂起恢复**两个服务端原语。

### 1.2 目标语义（不变式）

1. **前置阻断**：命中审批规则的调用不执行 `origExecute`，先挂起；
2. **正常暂停**：复用 HITL 挂起通道（suspendAbort），终态 `awaiting_human_input`，不产生 STREAM_ERROR / resumable(aborted)；
3. **裁决可恢复**：批准 → 同参重发一次放行（白名单即焚）；拒绝 → 结构化拒绝注入，模型改道或如实收尾；
4. **fail-closed**：规则求值异常 = 挂起（不执行），绝不静默放行；
5. **零领域语义**：llm 层只认「规则数据 + 裁决元数据」，规则内容/文案仍由应用声明。

### 1.3 端到端时序

```text
run N（模型发起高危调用）
  1. streamText → 工具 execute → 切面链 readonly → 【审批门】
  2. 审批门求值：命中规则（toolName + argsMatch）？
     ├─ 未命中 → next()（现状路径，零开销：无规则应用连门都不装）
     └─ 命中 →
        a. 持久化 sessions.updateContext({ pendingToolApproval: {id, toolName, args, ruleId, riskLevel, askedAt} })
        b. writeDataPayload({ type: "tool_approval_requested", id, toolName, args, riskLevel, askedAt })
        c. onSuspended() → finishStage.markSuspended() + suspendAbortController.abort（正常暂停）
        d. 返回 { success: true, pending: true, id, message: "已发起审批…" }（非 failureLike，死锁守卫不计）
  3. 客户端：data-ginkgo 通用通道 → annotation → MessageList 渲染 ToolApprovalCard（新组件）

run N+1（用户点批准/拒绝）
  4. 卡片回调 → useChatSessionController.sendToolApprovalDecision() →
     POST /api/analyze 携带 toolApprovalDecision: {id, decision, feedback?} + 合成用户消息（时间线透明）
  5. requestPrep 提取 decision → turnAssembly 合并 pendingToolApproval：
     ├─ approved → 计算 signature = computeToolCallSignature(toolName, args)
     │            → approvalHandoff = { allowSignatures: [signature] }（单 run 有效、命中即焚）
     └─ rejected → approvalHandoff = { rejection: { toolName, feedback } }
     并清除 pendingToolApproval 标记（消费即清，同 pendingHumanInput 纪律）
  6. 系统段注入 toolApprovalVerdictSection（platformPrompt 新段，段序列尾）
  7. 模型重发调用 → 审批门见 signature ∈ allowSignatures → 放行 + 即焚 → 正常执行
     （或收到拒绝段后改道/finish_task(insufficient_data)）
```

### 1.4 服务端设计

**① 规则下发缝（宿主 → llm，经 opts，不改 ctx 契约）**

`AnalyzeHandlerOptions` 增可选回调（`contracts.ts`）：

```ts
/** 工具面审批规则取数（宿主装配：与 action 路由同一取数表达式，单一事实来源） */
resolveApprovalRules?: (appId: string) =>
  | AppToolApprovalRule[] | undefined
  | Promise<AppToolApprovalRule[] | undefined>;
```

宿主接线（`src/lib/chat/analyzeRuntime.ts`，与 `resolveAppTools` 同装配点）：
`resolveApprovalRules: (appId) => appRegistry.getEnabled(appId)?.client?.approvalRules`。
取数表达式与 action 路由（`action/route.ts:120`）逐字相同——规则仍只有 registry 一份事实来源，无投影无复制。

**② 工具面求值入口（A1-a 已落地——实施证据修正：L0 已有 evaluator，增数组级匹配器即可）**

实施时发现 L0 `contracts/approval.ts` 已内建服务端口径求值器 `evaluateApprovalRule`（G6：异常 fail-closed，注释明言「本函数即服务端口径的唯一实现」，TASK-119 落地）与 `findApprovalRuleById`——原设计「下沉 app-sdk 新模块」不成立，改为在该文件补**数组级门面匹配器**（已随 A1-a 落地）：

```ts
export interface ToolApprovalMatch { rule: AppToolApprovalRule | AppApprovalRuleJson; decision: ApprovalEvalDecision }
export function matchApprovalRuleForTool(rules, toolName, args): ToolApprovalMatch | undefined
```

- first-match-wins（声明序，与渲染面 find 同序）；`condition` 函数态（dev 形态）服务端直接求值，**异常 fail-closed-condition**（新增 reason）；`args === undefined` 时落 JSON 数据面（渲染面同语义）；纯 JSON 复用 `evaluateApprovalRule`（内建 fail-closed）。
- **两面纪律（维持现状，不做薄壳化）**：宿主 `matchesApprovalRule`（渲染面：fail-open + condition 支持）与 L0 evaluator（服务端闸面：fail-closed）是 G6 定义的两个有意面（approval.ts 头注释明示）——渲染面继续走宿主实现不改；A4-1 的 action 面 fail-closed 已随 TASK-119 存量落地（executionGate:347-368 已消费 fail-closed reasons），**A4-1 余量仅为负测补齐**。

**③ 拦截器：切面链内 + 晚绑定槽位（保持 v0.7 承诺的链位）**

挂起依赖（dataStream/onSuspended）只在 handler 的 `execute` 回调作用域存在，而切面链在 `assembleTurn` 期装配——用**per-request 槽位**晚绑定（K3 安全：槽位随请求创建，不挂 globalThis）：

```ts
// ginkgo-llm 新文件 toolApproval.ts
export interface ToolApprovalSlot { current?: ApprovalGateDeps | undefined }
export function createToolApprovalSlot(): ToolApprovalSlot;            // handler 每 POST 一份
export function installApprovalGate(slot, deps: ApprovalGateDeps): void; // execute 内、streamText 前调用
```

`toolCapability.ts` 的 `instrumentTools` ctx 增可选 `approvalSlot?: ToolApprovalSlot`，链位 **readonly 之后、safeExecution 之前**（plan 档已被 readonly 拦掉的 mutating 工具不产生审批卡）：

```ts
const approvalAspect: ToolInterceptor = async (args, ctx, next) => {
  const gate = ctxApprovalSlot?.current;
  if (!gate) return next(args);                    // 未安装 = 功能关闭，一次属性读的开销
  return gate(args, ctx, next);
};
// telemetry → readonly → 【approval】 → safeExecution → timeout
```

turnAssembly 的两个 instrumentTools 调用点（:128 MCP / :210 app 工具）透传同一槽位——**MCP 工具与应用工具同受审批门辖**（这正是对 tools-review 发现的「MCP 免审面」的收口之一）。

**Gate 判定序**（`ApprovalGateDeps` 内部）：
1. `toolName ∈ APPROVAL_EXEMPT_TOOLS`（`finish_task` / `request_human_input` / `request_build_permission`——平台终态与提权工具自带确认语义）→ next()；
2. `signature ∈ allowSignatures` → **放行并即焚**（`allowSignatures.delete(sig)`，同 run 内第二次同参调用重新进审批）；
3. `matchApprovalRuleForTool(rules, toolName, args)`（L0，A1-a 已落地）：
   - `undefined`（无辖此调用的规则）→ next()；
   - `decision.intercept === true` → 挂起协议；`reason` 为 `fail-closed-*` 时附遥测 `TOOL_APPROVAL_EVAL_FAILED`（fail-closed 语义显式化），其余 reason 常规挂起；
   - `intercept === false` → next()。

**④ 挂起持久化形状**（`SessionContextMeta` 增量字段，`contracts.ts:42` 先例旁）

```ts
pendingToolApproval?: {
  id: string; toolName: string; args: unknown;
  ruleId?: string; riskLevel?: string; askedAt: string;
} | null;
```

单槽语义同 `pendingHumanInput`：已有 pending 未消费时再次挂起 → 覆盖 + 遥测 `TOOL_APPROVAL_PENDING_OVERWRITTEN`（warn）。

**⑤ 恢复协议**

- `AnalyzeRequestBody` 增量字段（body 索引签名已兜底，旧客户端零影响）：
  `toolApprovalDecision?: { id: string; decision: "approved" | "rejected"; feedback?: string }`；
- `requestPrep` 提取（`rawBody` 解析点 :95 后）→ `resolveTurnParams` 透传 → `assembleTurn` 消费；
- turnAssembly 恢复块（紧邻 :263-270 现有 pendingHuman 块）：读 `sessionCtx.pendingToolApproval` → 与 decision 按 id 配对 → 产出 `approvalHandoff`（加入现有返回值 `{loadedTools, systemPrompt, sessionCtx}`）→ 清标记；
- 配对失败（decision.id 不匹配 pending.id，如用户连点两次旧卡）：decision 忽略 + 遥测 `TOOL_APPROVAL_DECISION_STALE`（warn），pending 保留；
- 无 decision 有 pending：视为用户直接打字回复（现状 HITL 行为）→ 注入「等待裁决」提示段，pending 保留到显式裁决到达（**不**沿用「任意回复即消费」——审批必须有显式裁决，这是与 pendingHumanInput 的语义差异点）。

**⑥ 提示词段**（`platformPrompt.ts` 新增，追加在 turnAssembly :274-282 段序列尾、与 `humanInputPendingSection` 相邻）

- `## Tool Approval Verdict:`（有裁决时）：approved = 「用户已批准 [tool] 的调用；请以**与挂起时完全相同**的参数重新发起（参数变化将再次进入审批）。」rejected = 「用户**拒绝**了 [tool] 的执行（反馈：…）。请调整方案、改用其他工具，或调用 finish_task(status=insufficient_data) 如实收尾。」
- pending 无裁决时：「存在待裁决的高危调用审批，本轮请勿重发该调用，先回应用户消息。」
- 幂等 marker 体系沿用（`MCP_SOURCES_SECTION_MARKER` 同款常量导出）。

**⑦ 与死锁守卫互操作**：挂起返回 `{success:true, pending:true}` 非 failureLike（`deadlockGuard.ts:91` 判据）→ 不计数；批准重发走放行分支也不经过失败计数。**零改动**，仅补一条机制评测锁定。

### 1.5 客户端设计

| 件 | 设计 | 锚点 |
| --- | --- | --- |
| **ToolApprovalCard**（新组件，仿 `HumanInputCard.tsx`，落 `src/components/chat/` 组件目录） | props = annotation payload；展示 toolName / args 摘要 / riskLevel 徽标 / 规则 id；按钮：批准、拒绝（复用既有 i18n approve/reject 文案）；aria 语义对齐 HumanInputCard | 新文件 `ToolApprovalCard.tsx` |
| **MessageList 分支** | annotation `type === "tool_approval_requested"` → 渲染卡片（:686-688 现有 human_input_requested 分支旁）；approvalRules props 链不变 | `MessageList.tsx:69,686-688` |
| **裁决上行** | `useChatSessionController` 新增 `sendToolApprovalDecision(payload)`：合成用户消息（i18n 罐头文案，时间线透明）+ `body: { toolApprovalDecision }`——复用 `confirmAndSend`（:700-716）的 turnBody 合并模式 | `useChatSessionController.ts:700-744` |
| **既有卡片语义修正** | tool result payload `pending === true`（挂起结果）→ 渲染「等待审批」态而非「已放行」；`state==="result"` 的历史命中规则工具保留现「已执行+规则提示」信息条（展示语义，不阻断） | `ToolInvocationCard.tsx:200-208` |
| **瞬态面** | v1 不做（卡片随消息持久化渲染；断线重连场景由 pending 标记 + 消息历史兜底） | — |

### 1.6 边界与负向语义表

| 场景 | 行为 |
| --- | --- |
| 应用未声明任何 approvalRules | 门不装（rules undefined → gate 恒 next()），零开销 |
| `LLM_TOOL_APPROVAL=off` | 槽位不 install，全链旁路 + 一次性 info 遥测 `TOOL_APPROVAL_DISABLED` |
| 规则 argsMatch/condition 求值抛错 | **挂起**（fail-closed）+ `TOOL_APPROVAL_EVAL_FAILED`（warn，含 reason）；绝不执行 |
| 同轮多工具命中审批 | 首个命中即挂起本轮（provider 已中止）；其余调用未执行，下一轮由模型重新发起、逐个走审批 |
| decision.id 与 pending.id 不配对 | decision 忽略 + `TOOL_APPROVAL_DECISION_STALE`；pending 保留 |
| 白名单命中后同 run 再次同参调用 | 白名单已焚 → 重新进审批（防「批准一次、会话内无限重放」） |
| 用户停止 / 看门狗在挂起前触发 | 正常中止语义不变（审批门在 readonly 后、执行前，无中间态残留） |
| 断线重连到挂起 run | 复用挂起终态协议：SUSPENSION_TERMINATION + 清 resumable，重连重放收尾不复活执行 |
| 跨会话 | 白名单与 pending 均 per-session；不跨会话不持久化白名单 |

### 1.7 遥测与 env

- 新遥测码（warn 形状 5 + hitl_request 扩展 purpose 1；已登记 app-verify.mjs 已知码清单）：`TOOL_APPROVAL_SUSPENDED` / `TOOL_APPROVAL_EVAL_FAILED` / `TOOL_APPROVAL_PENDING_OVERWRITTEN` / `TOOL_APPROVAL_SUSPEND_HOOK_FAILED` / `TOOL_APPROVAL_DECISION_STALE` / `TOOL_APPROVAL_DISABLED`；批准重发放行走 `{type:"hitl_request", purpose:"tool_approval_resolved"}`（hitl 事件族扩展，非新 type）。
- 新 env（实施落点修正：门在 llm 包 → 消费走 `modelParams` 直读 env 模式（`LLM_MAX_STEPS` 同族），不经 harness-core envLoader/config zod——避免「envLoader 声明但 llm 不经其消费」的 UNIMPLEMENTED_ENV_KEYS 错位）：`LLM_TOOL_APPROVAL`（`enforce`（缺省）| `off`；别名链 `‖ HARNESS_TOOL_APPROVAL`）。**不设第三档**——「card-only」软门即被废弃的现状，不留回退位。

### 1.8 机制评测与负向测试（trajectories.test.ts 扩展 + 宿主单测）

| # | 轨迹 | 断言 |
| --- | --- | --- |
| T1 | 挂起→批准→重发→成功 | 首轮：pending 结果 + `awaiting_human_input` 终态 + 无 STREAM_ERROR；次轮带 decision：verdict 段在 system、重发调用真实执行（spy 计数 1）、白名单焚后第三次同参重新挂起 |
| T2 | 挂起→拒绝→结构化回传 | verdict 段含拒绝与 feedback；模型不再重发；finish_task(insufficient_data) 收尾 |
| T3 | 求值异常 fail-closed | 非法 argsMatch 正则 → 挂起（spy 证明 origExecute 未调用）+ EVAL_FAILED 遥测 |
| T4 | 豁免清单 | finish_task / request_human_input 调用不进审批（规则 `"*"` 通配也不拦） |
| T5 | env off | 门旁路，调用直执行 |
| T6 | 死锁互操作 | 挂起→批准→重发路径中 deadlockState 无该签名计数 |

### 1.9 提交切分（对应 v0.7 计划票 A1-a…d）

- **A1-a** 求值下沉 L0 + `resolveApprovalRules` 接线（纯重构 + 新缝，零行为变化）；
- **A1-b** 槽位 + 审批门 + 挂起/恢复全链（含 **W1 首日 spike**，见 §7.6 风险 1）；
- **A1-c** ToolApprovalCard + MessageList 分支 + controller 上行 + 既有卡片语义修正 + i18n；
- **A1-d** 机制评测 T1–T6 + env 逃生舱 + 已知码清单更新 + 文档。

---

## 2. A2 MCP stdio env 白名单（范围收窄后）

**已有能力（不重做）**：headers 秘密拆分已实现（`splitServerSecrets` 写 `secrets/mcp/<id>.json` 0600、config 只留 `secretRef:"mcp/<id>"`、`hydrateServer` 载入回填，`mcpStore.ts:38-52`）；seeds 恒不含 mcp-servers.json（`assemble-cli.mjs:738-750` 泄漏防线 + `cli-seeds-guard` 强制 `[]`）。

**设计**：

1. **白名单落 harness-core**（归属判据：transports.ts 在 harness-core；harness-core → sandbox 为逆向依赖，不可复用沙箱 `SAFE_ENV_KEYS` 导出）：mcp 子出口新文件 `envWhitelist.ts`，`MCP_STDIO_ENV_BASE_KEYS` 以沙箱 18 键清单（`sandbox/tools.ts:76-95`）为基线拷贝（PATH/HOME/USER/LOGNAME/SHELL/LANG/LC_ALL/TZ/TMPDIR/TERM/COLUMNS/LINES + 6 个代理变量），注释双向指认「与 sandbox SAFE_ENV_KEYS 语义同源、有意各持一份」；
2. **transports 收口**（`transports.ts:20-28`）：`mergedEnv = (BASE ∩ process.env) + config.env`（显式项最高优先级）；收口后 `PATH` 缺失 → 抛错（带「mcp-servers.json 的 env 字段可补」指引），被 turnAssembly 现有 `MCP_SERVER_LOAD_FAILED`（:149-168）捕获降级，detail 自带诊断；
3. **应急回退开关**：`HARNESS_MCP_ENV_PASSTHROUGH`（parseBoolean，zod 缺省 false）→ 经 harness config 装配进 `MCPClientManager` 新 option → transports 分支读之（true = 现状全量透传）；高危开关档注释对齐 `GINKGO_DEV_APPS` 语汇；
4. **漂移告警守卫**：新增测试读两包源文件断言 MCP 基线键集与 sandbox `SAFE_ENV_KEYS` 的差异可解释（白名单外键差异列出）——防两份清单静默漂移（guards-manifest 登记）；
5. **文档**：`mcp-servers.json` 的 `env` 字段补法（PYTHONPATH 等场景）+ env 手册双语登记新键。

**验收**：负向——宿主专属变量（任一 `*_API_KEY`/`GINKGO_*`）不出现在 StdioClientTransport 收到的 env（mock transport 断言）；开关两态正测；PATH 缺失报错文案。

---

## 3. A3 MCP 工具挂载纳入权限门禁（新词汇 `mcp.tools`）

### 3.1 词汇落地（七处同步，`app.storage` 先例 = commit aedacbe）

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | app-sdk `contracts/manifest.ts`（词汇 union，:18-26） | + `"mcp.tools"`，注释「MCP 工具面消费门（工具挂载，区别于 mcp.access 只读目录）」 |
| 2 | app-sdk `permissions.ts:25-33` | `APP_PERMISSION_LABELS` Record 强制补条目 |
| 3 | app-sdk `capabilityCatalog.ts` | `PERMISSION_INFO` 补条目（typecheck 相等守卫 :738-746 会强制） |
| 4 | app-sdk `contracts/execution.ts:121-127` | 计入 `EXECUTION_WRITE_CAPABLE_PERMISSIONS`（MCP 工具面可触达外部系统变更，写能力级） |
| 5 | CLI `app-verify.mjs:50-58` | `APP_PERMISSION_VOCAB` 补条目 |
| 6 | 双模板 `manifestMeta.ts`（cli templates / app-build template） | 注释清单同步 |
| 7 | 接入指南 §4.9 矩阵（zh + en） | 重渲（`capability-matrix-guard` 逐字符守卫会拦漂移） |

### 3.2 判定语义（复用 `resolveGrantsView` 三态，宿主执法）

判定 helper 落 `src/lib/apps/appContextChannels.ts`（与 `mcpChannelFor` :51-67 并排，同款模式）：

```ts
resolveMcpToolFace(appId): { mounted: boolean; tier: "strict"; reason?: string }
```

- **未注册 appId 一律 strict 剥离**（评审 C1：伪造 id 不得借迁移档旁路——registry 短路最先判）；
- **信任通道**（`isTrustExemptChannel`，platform-seed / 内置）：`manifest.permissions ⊇ {mcp.tools}` → mounted；未声明 → strict 剥离；
- **第三方通道**：grants 经 `resolveGrantsView`——含词汇 → mounted；**缺词汇 → strict 剥离**。
  **legacy-warn 迁移档已裁撤（评审 R5，decision 留痕）**：原设计「未物化 grants 仍挂载一个 minor 周期」与现实相悖——启动期 bootstrap `reconcileAppGrants`（TASK-114）对存量安装**静默物化** grants（audit 推导不含 mcp.tools），该档不可达且口径四处失真。现状口径：**存量第三方安装升级后 MCP 工具面即按 grants 剥离；恢复路径 = 应用更新握手物化新授权（409 delta 确认）**。fail 方向安全（fail-closed 优先于迁移平滑）。

### 3.3 执法点：宿主过滤，llm 零改动（依赖单向保持）

llm 层**不感知 grants**——执法在宿主装配处（`analyzeRuntime.ts:241-242` 构建 llm opts 的 `mcp: {manager, getServers}`）：`resolveMcpToolFace().mounted === false` → llm opts **整体省略 `mcp`** → turnAssembly 现有 `if (opts.mcp)` 分支自然跳过（挂载、摘要段、instructions 注入一并缺席，无半挂载态）。`ctx.mcp` 只读目录继续由 `mcp.access` 辖（两词汇分工写进词汇注释与指南）。

**验收**：剥离负测（未注册 appId → strict；trust 未声明 → strict；grants 已物化缺词汇 → strict）；`ctx.mcp` 注入行为不受影响的回归。

---

## 4. A4 fail-open 收口三件套

**① 审批求值 fail-closed**：随 A1-a 的 L0 求值下沉一并完成——`eval-error` 联合类型落 L0 后，`executionGate` action 面映射 `eval-error → approval-required`（对齐其 G6 fail-closed 口径，`executionGate.ts:347-368`）；客户端展示面保持 fail-open（只影响卡片渲染）。负测：非法正则 → action 请求被拒（非放行）。

**② edit_file 唯一性校验**（`sandbox/tools.ts:221-227`）：替换前统计 target 出现次数（`indexOf` 循环），>1 → `toolFailure`（含命中次数与首次行号，Actionable Error 形态）；与 :210 description 的唯一性承诺对齐。负测：两命中 → 拒绝 + 文件未被修改。

**③ run_command 拦截扩容 + 上限钳制 + 文案如实化**：
- `timeoutMs` zod 增 `.max(600_000)`（工具自带 `hasOwnTimeout` :63-65 会跳过平台统一超时兜底，模型可传任意大值是失控面；10 分钟与任务看门狗同量级）；
- `DANGEROUS_COMMAND_PATTERNS`（:23-30）扩容：`rm` 相对路径/通配递归删（`\.`、`\*` 变体）、`curl|wget … | sh`、`find / -delete`（工作区外根删除）、`chmod -R 777 /`——定位仍是 **UX 层词法拦截**（硬约束 = 沙箱路径监狱 + A1 审批门 + 沙箱目录边界），新增每条附注释与负测；
- description 文案如实化（:293）：「高危破坏性命令会被安全策略拦截」→「已知高危命令形态会被词法层拦截；未识别形态依赖审批门与沙箱边界兜底」。

---

## 5. A5 旗舰应用 default-deny 演练

**现状**：`app-general/src/server/index.ts:88-103` 经 `composeCapabilityTools(ctx, {sandbox:"full", browser:"core", web:true, diagram:true})` 装配；kit 已产出完整建议映射（`kit/index.ts:64-166`：run_command→shell.execute、write/edit/checkpoint→workspace.write、read/list/request_build_permission→workspace.read、browser+web→network.outbound、diagram→workspace.write）；但 server 契约**未消费**该映射，全靠 platform-seed 通道豁免。

**设计**：
1. kit 导出静态 `suggestedToolPermissions` 常量（从 `composeCapabilityTools` 返回值同源派生，杜绝两处手写）；
2. app-general server 契约补 `toolPermissions: suggestedToolPermissions`；平台级工具（finish_task / request_human_input / request_build_permission）由 A1 豁免清单承接，不入映射；
3. manifest（`manifestMeta.ts:23` 现有 4 词汇）补 `"mcp.tools"`（通用助手消费 MCP 工具面属预期；信任通道声明即生效，与 A3 同迭代无缝）；
4. **演练验收**：gateAppTools 负测——人为从映射移除一条 → 该工具被剥 + `[permissions]` 结构化遥测；dev/install 双形态冒烟全绿。

---

## 6. 影响面分析

### 6.1 文件级变更清单

| 项 | 新增 | 修改 | 测试 |
| --- | --- | --- | --- |
| A1 | ginkgo-llm `toolApproval.ts`；app-sdk `contracts/approval.ts` 增 `matchApprovalRuleForTool`（A1-a 已落地）；宿主 chat 目录新卡片 `ToolApprovalCard.tsx` | llm：`contracts.ts`（三处增量类型）/`requestPrep.ts`/`turnAssembly.ts`（槽位透传 + 恢复块 + 返回值扩展）/`toolCapability.ts`（ctx.approvalSlot）/`platformPrompt.ts`（两段）/`handler.ts`（槽位创建与 install）；宿主：`analyzeRuntime.ts`（resolver 接线，A1-a 已落地）/`executionGate.ts`（A4-1 仅补负测——fail-closed 已存量落地）；客户端：`MessageList.tsx`/`ToolInvocationCard.tsx`/`useChatSessionController.ts`；`src/i18n/zh-CN.ts`·`en-US.ts` | trajectories T1–T6；matchApprovalRuleForTool 单测（A1-a 已落地）；ToolApprovalCard 渲染测试 |
| A2 | harness-core mcp `envWhitelist.ts` | `transports.ts`/`clientManager.ts`（option）/`config/envLoader.ts`/`config/types.ts`；宿主 manager 构建点 | env 负测 + 漂移告警守卫（新） |
| A3 | — | 七处词汇（§3.1 表）+ `appContextChannels.ts`（resolveMcpToolFace）+ `analyzeRuntime.ts`（过滤）+ app-general `manifestMeta.ts` + 指南双语 | 剥离三态负测 + capability-matrix-guard 回归 |
| A4 | — | `sandbox/tools.ts`（三处）+ `executionGate.ts`（eval-error，随 A1-a） | 每件一负测 |
| A5 | — | app-general `server/index.ts` + `manifestMeta.ts`；kit 导出常量 | gateAppTools 剥离负测 + 双形态冒烟 |

### 6.2 行为影响矩阵（对外可见变化）

| 现状行为 | 变化后 | 受影响方 |
| --- | --- | --- |
| 高危工具（如 app-general 规则下的 run_command）先执行后出审批卡 | **先挂起等裁决**，批准后才执行 | 全部声明 approvalRules 的应用（app-general run_command danger 规则首当其冲——发布说明须标注） |
| MCP 工具注入所有应用轮次 | 仅声明/授权 `mcp.tools` 的应用轮次（存量第三方一个版本 warn 档） | 使用 MCP 的全部应用；未声明应用的工具清单变短 |
| MCP stdio 子进程拿全量宿主 env | 白名单 + 显式 env；依赖隐性 env 的自建 server 需补 `env` 字段（或临时开 `HARNESS_MCP_ENV_PASSTHROUGH`） | 自建 MCP server 用户 |
| edit_file 多命中静默改首个 | 拒绝并报命中数 | 依赖多命中「改首个」隐性行为的流程（理论上是误用面） |
| run_command timeoutMs 无上限 | ≤10 分钟 | 需要超长命令的场景（应在应用层拆步） |
| 审批规则写错（非法正则）静默不拦截 | 服务端挂起/拒绝（fail-closed）；客户端展示仍宽降 | 规则作者（应用开发者） |

### 6.3 兼容性矩阵

| 面 | 结论 | 依据 |
| --- | --- | --- |
| `AnalyzeRequestBody` | additive（索引签名已兜底；旧客户端不带 decision = 现状行为） | `contracts.ts:358` |
| `SessionContextMeta` | additive（会话 JSON 增一键，读侧容缺） | `contracts.ts:42` 先例 |
| data part | 新 payload.type 走既有 `data-ginkgo` 通用通道，uiMessage 零改动 | `uiMessage.ts:142-145` |
| clientAbi / 插件契约 | 零变化——审批规则投影、IIFE 导出面、`__GINKGO_RUNTIME__` 均未动 → **不 bump ABI** | 插件面未被触及 |
| app-sdk exports | additive（求值函数 + 词汇 + 标签），旧应用零破坏 | 词汇只增纪律 |
| env | 新增 2 键（缺省安全：enforce 档对无规则应用零可感变化） | envLoader 双词族纪律 |
| 存量第三方应用 MCP 面 | 升级后即按 grants 判定剥离（legacy-warn 档已裁撤，评审 R5）——恢复 = 应用更新握手物化新授权 | 执法档降 warn 常驻（词汇保留，需产品裁决重启） |
| 已知遥测码清单 | +6 码需同步 handler.test / app-verify 清单 | §1.7 |

### 6.4 既有测试影响

`handler.test.ts`（已知码清单 + 新轨迹）、`capability-matrix-guard`（词汇重渲）、`i18n-guard`（新键）、`theme/ui-contract` 不受影响、`packaging-guards` 不受影响（A2 不动 seeds）、`trustClass.guard.test.ts`（A3 词汇与信任通道联动回归）。

---

## 7. 架构影响评估

### 7.1 五条底座原则符合性

| 原则 | 本方案落点 | 符合性 |
| --- | --- | --- |
| 契约先行 | 三处契约增量全在 L0 app-sdk：`approvalRuleEval`（求值）、`mcp.tools` 词汇、（llm 侧 contracts 的请求体/会话元数据增量） | ✅ |
| 组合根唯一 | 规则取数沿用 registry 单一表达式（与 action 路由同款）；无新配置面、无 appId 字面量 | ✅ |
| 语义声明化 | 审批规则本就是应用声明数据；`mcp.tools` 是声明词汇；门禁判定读声明与 grants，无话术正则（A4-3 词法拦截为既有 UX 层机制扩容，定性不变且文案如实化） | ✅ |
| API 薄壳化 | 零新路由：裁决走既有 `/api/analyze` body 增量；执法在包内（gateAppTools / turnAssembly） | ✅ |
| 依赖单向 | 求值函数下沉 L0 使 llm/宿主/客户端三方合法共用；grants 判定留宿主、llm 只接收门控结果——llm 领域中立保持；harness-core 白名单自持不 import sandbox | ✅ |

### 7.2 分层影响分布

- **L0 app-sdk**：求值函数、词汇、标签（纯增）；
- **L1 llm**：挂起协议 + 审批门 + 恢复协议（本方案核心增量）；**L1 harness-core**：env 白名单 + manager option；
- **L2 sandbox**：三件收口；**L3 app-general**：映射消费 + 词汇声明（演练位）；
- **L4 宿主**：resolver 接线、resolveMcpToolFace、卡片与控制器、i18n、文档。

内核双包边界不破：挂起协议是「单请求轮次编排」语义 → 归 llm（放置判据表第二行）；env 白名单是跨请求基础设施 → 归 harness-core。

### 7.3 内核红线

- **K3（llm 禁 globalThis）**：审批槽位 per-request 创建（对照：`getTrustExemption` 的 globalThis 标注在宿主层，合法）；实现评审加一条断言。
- **领域中立红线**：verdict 提示段为平台机制文案（无应用语义）；规则内容/风险文案来自应用声明。
- **守卫面**：净增 2 条登记 guards-manifest——env 白名单漂移告警（A2）、审批 fail-closed 自检负例（A1，元守卫自检义务形状）。

### 7.4 对后续演进的铺垫与约束

- **A1 挂起协议 = 通用「工具级 HITL」承载机械**：roadmap §5.4 的 MCP 写类四级风险分级（只读/低危写/敏感写/破坏性 + HITL 工单）届时只需在规则数据面加 `riskTier` 字段复用本协议，无需新机制；
- **A3 词汇 = 权限模型 v2（数据面粒度）的词汇基础**：源级脱敏届时按 `mcp.tools` + 源 id 细化 grants；
- **约束**：本协议落定后，「客户端事后审批卡」语义永久废弃——后续任何审批 UX 演进必须走挂起协议，不许回退到提示词回路（建议写入 app-design-patterns 的「事故→模式速查」）。

### 7.5 残余风险与回滚（详设级）

| # | 风险 | 缓解 | 回滚 |
| --- | --- | --- | --- |
| 1 | **切面内挂起的流生命周期未经验证**（工具切面中 abort + 返回 pending 结果，v5 流管道是否完整落历史/正常收尾） | **✅ spike 已过（2026-12-29，trajectories.test.ts T5）**：三关全绿——pending 信封返回值直接断言（真实 SDK 将写入历史；mock 流不渲染工具输出属 harness 已知限制）；suspendAbort 收尾恰一次 awaiting_human_input、无 natural/error；死锁守卫无计数。降级方案 B 作废 | 票级 revert；`LLM_TOOL_APPROVAL=off`（A1-d 落地后生效）运行期兜底 |
| 2 | 白名单破坏现存自建 MCP server | 遥测 detail 带缺失指引 + `env` 字段补法文档 + PASSTHROUGH 应急开关 | 开关回退 |
| 3 | 存量第三方应用 MCP 工具面突变 | legacy-warn 档经评审 R5 **裁撤**（bootstrap 物化使其不可达）——升级即剥离为最终口径，恢复路径写明 | 执法档降 warn 常驻（词汇保留，需产品裁决重启） |
| 4 | 审批卡打断既有自动化流程（依赖 run_command 直执行的脚本化使用） | 规则本就声明了 danger——语义修复而非行为破坏；无规则应用零变化 | 应用侧移除规则或平台 env off（临时） |
| 5 | ~~legacy-warn 判定依赖 grants 未物化状态~~ 档位已裁撤（R5） | — | — |

---

## 8. 对 v0.7 计划的回写清单（本文定稿即执行）

1. §2.2 A2：删「headersSecretRef」票（A2-b 改为「应急开关 + 遥测 + 文档」，范围注明秘密拆分已存在）；删 A2-c 中「cli:assemble 重投影」措辞（mcp-servers.json 不进 seeds，`assemble-cli.mjs:738-750` 红线）；
2. §3.1 B1-b：`LLM_TIER_B_BUDGET` 全仓不存在 → 改为「新增 `HARNESS_TIER_B_BUDGET`（envLoader 登记 + zod 默认）」；
3. §6 风险表 A1 行补 spike 判定三关（§7.5 风险 1）；
4. §10 票表：A2 合计 1d → 0.75d（秘密拆分票移除）；总工期口径 20 人日 → 19.75 人日（B2 立项口径）。

## 9. 实施期机制偏差登记（对抗评审后回写，2026-12-29）

以下为实施时与本文原设计的偏差，均已按现状回写对应章节：

1. **§1.4②**：求值器未新建模块——L0 `contracts/approval.ts`（TASK-119/G6）已有 fail-closed evaluator，只补数组级 `matchApprovalRuleForTool`；
2. **§1.7 env**：逃生舱消费走 llm `modelParams` 直读 env（`LLM_MAX_STEPS` 同族、别名对 `LLM_TOOL_APPROVAL ‖ HARNESS_TOOL_APPROVAL`），不经 harness-core envLoader/config zod；
3. **§1.7 遥测码**：实际 6 warn 码 + `hitl_request` 扩展 purpose（`tool_approval_resolved`）；原设计的 `TOOL_APPROVAL_DECISION_APPLIED` 未采用；
4. **§2.2 开关**：`HARNESS_MCP_ENV_PASSTHROUGH` 直读 `process.env === "1"`（transports 分支内），未经 harness config → MCPClientManager option 线——文档按「显式 1」口径双语登记；
5. **§3.2 legacy-warn 档裁撤**（评审 R5，decision 留痕）：bootstrap 静默物化使该档不可达；剥离的提示走进程级一次性 console.warn（`[mcp-tools]` 前缀），原 `MCP_TOOLS_LEGACY_GRANT/UNDECLARED` 遥测码不落地；
6. **§3.1 模板项**：两处模板 manifestMeta 无权限词汇清单注释，同步为空操作（已核查）；
7. **§5 快照归属**：`suggestedToolPermissions` 上移 L0 `contracts/kit.ts`（`KIT_SUGGESTED_TOOL_PERMISSIONS`）——dev/install 双形态必须经 L0 共享（workspace 主入口 client-safe 不能 import kit）；browser core 快照以运行时全集为准（25 键，parity 测试锁定）。

---

*维护约定：本文是轨道 A 唯一详设事实来源；实施中与本文冲突先改本文再动码；spike 结论（§7.5 风险 1）落地后回填 §1.4③ 的最终链位与 §1.9 A1-b 状态。*
