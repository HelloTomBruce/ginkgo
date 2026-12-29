# 交互模式设计（轻版）：两个档位 + 一个来源标记

> 定位：定义 Plan / Build 在平台层的契约——**用户只有两个档，应用只多读一个布尔，宿主只有两条规则**。
> 上游文档：[应用接入规范](app-integration-guide.md)、[UI-Spec 渲染规范](ui-spec-rendering-spec.md)；
> 协议类型唯一事实来源：`packages/ginkgo-app-sdk/src/types.ts`。
> 状态：**设计定稿（轻版 v2）+ P0/P1/P2 已落地**，2026-12。P0 实现「停止压平动作 / 确认通道统一 /
> 单一写点 / 重连冻结」；P1 实现「协议收敛为 plan|build + confirm / 去 execute / ChatInput props 收敛」；
> P2 实现「工具 `mutating` 能力声明与守卫 / 沙箱权限映射收编 / 结构化 `actionPayload` /
> `PLAN_MODE_DELIVERABLE_VIOLATION` 遥测」。替代同日重版草案（见 §10 被否决的方案）。

---

## 0. 摘要

```text
用户：两个档         Plan  先出方案，我确认   /   Build  直接干
应用：两个值 + 一标记 ctx.mode = plan | build   +   ctx.confirm = 这一轮是不是"刚确认"
宿主：两条规则        切开关 → 改档          /   点确认 → 切到 Build 且这一轮 confirm=true
```

契约增量只有三项：

1. 请求/上下文新增 `confirm?: boolean`；
2. 渲染动作透传 `type`（保留白名单两个值），宿主据此判定"这是确认动作"；
3. 工具可选声明 `mutating?: boolean`（模式 → 能力边界的唯一依据）。

**没有**策略对象、映射表、效果合并、优先级仲裁、clamp、服务端改档事件。`execute` 从协议词汇中删除。

净效果：设计文档砍掉一半，评审待裁决项从 6 个降到 2 个，应用 manifest **零改动**，`clientProjection` **零改动**。

---

## 1. 心智模型（评审只需看这一节）

### 1.1 三个视角各一句话

| 视角 | 需要理解的全部内容 |
|---|---|
| **用户** | 底部开关两个档：Plan（先出方案）/ Build（直接执行）。确认方案后自动落到 Build。 |
| **应用作者** | `ctx.mode` 两值 + `ctx.confirm` 一布尔，自己在 prompt 里分支。没有策略要声明。 |
| **宿主** | 开关改档；确认动作 = 切 Build + 带 `confirm` 发一轮。**两条规则、一个写点。** |

### 1.2 应用侧全部语义：三行表

| `ctx.mode` | `ctx.confirm` | 行为 |
|---|---|---|
| `plan` | — | 只读探查，产出确认卡（不出最终交付物） |
| `build` | `false` | 直接交付 |
| `build` | `true` | 承接已确认方案交付：不重新规划、不追问、按澄清默认值执行 |

三行互斥且穷尽，没有第四种组合需要理解。今天四个应用的所有差异，都落在这三行里。

### 1.3 如果只记三句话

1. **`confirm` 不是模式，是"这一轮为什么被发起"。**
2. **确认动作只有一个后果**：档位到 Build，这一轮 `confirm=true`。
3. **模式和权限是两件事**：`plan` 才是只读档，`build` 无论是否 confirm 都拥有完整能力。

---

## 2. 为什么要砍掉 `execute`

### 2.1 它从来不是档位

`execute` 只在两个地方产生：点击规划确认（`useChatSessionController.ts:518-521`）、批准提权（`:529-540`）。用户选不到它，会话也不持久化它。它的真实含义是"**这一轮的起因是用户点了确认**"——一个来源属性，不是状态。

### 2.2 把它当模式值，会逼出一个伪问题

只要 `execute` 是模式值，宿主就必须回答"Build 档映射成 `direct` 还是 `execute`"。重版草案选择了 `execute`（为了让 analytics 消费方法卡），但这与 `execute` 的 prompt 前提直接冲突：

> analytics 的 execute prompt 第一句是 "The conversation history contains an analysis plan (PlanReviewCard) the user has now confirmed"
> （`prompt.ts:474`；ppt 的落地流程段同理 `prompt.ts:307`）

用户主动切 Build 提新问题时，历史里没有已确认方案。此时发 `execute` = 给模型**伪造前提**。于是需要 `turnModeOf` 让应用自己挑映射、需要 clamp 处理非法组合、需要优先级合并——**这一整条复杂度链的根因是"把一个布尔当成了枚举报"**。

### 2.3 还原成布尔后，复杂度链整体消失

| 重版的构件 | 轻版对应物 |
|---|---|
| `TurnMode`（3 值） | `confirm`（布尔） |
| `AppModePolicy.turnModeOf`（映射表） | 不存在——`build` 就是 `build` |
| `AppModePolicy.switchable/labels` | 不存在（无应用需求） |
| `ActionModeEffect` + 优先级合并 + clamp | 内建一条规则：确认 → build + confirm |
| `modeHint`（服务端改档）+ 仲裁 | 不做（推测性需求） |
| `ToolCapability{mutating,effects,source}` + 三期策略 | `mutating?: boolean` 一个字段 |

---

## 3. 现状与缺陷（精简版）

### 3.1 已有实现

- 档位：`session.planMode`，`useSessionManager` 持久化（`useSessionManager.ts:540-563`）；
- 请求映射：`planMode=true → mode:"plan"`，否则不带 `mode`（`useChatSessionController.ts:394-401`），handler 把缺省归一为 `direct`（`handler.ts:1010-1012`）；
- 应用侧：4 个应用各自在 prompt 里分支，analytics 的 `execute` 分支负责注入方法卡（`pendingPlan`）与"承接方案"约束。

### 3.2 缺陷一：卡内确认不迁移（已复现）

`PlanReviewCard` 的确认按钮经 `triggerAction(prompt)` → `UiSpecRenderer.tsx:114-128` **把 `ActionEvent` 压平成字符串、丢弃 `type`** → `MessageList.tsx:678-683` 的 `onAction` 只拿到文案 → 宿主无法识别"这是确认动作"，档位不动，请求仍是 `mode:"plan"`。

而文字兜底按钮因为走了旁路参数 `{planConfirm:true}`（`MessageList.tsx:571-587`）反而正常。**同一个语义有两条实现路径，一条通一条不通**——这是旁路参数机制的结构性问题。

### 3.3 缺陷二：模式限制靠名字猜

只读守卫按工具名前缀匹配（`handler.ts:106-130`）：`write_*/edit_*/delete_*/drop_*/init_*/bash/run_command`。命名不命中即可绕过；三个应用各自重复推导权限档（`general`、`ppt`、`design`），analytics 未声明（其数据工具本就只读）。

### 3.4 缺陷三：模式与产物不一致无人校验

analytics 的看板是模型输出的 ```ginkgo DSL，不是工具调用，工具层无法拦截"plan 期产出看板"。当前无任何迹象可观测。

---

## 4. 契约

### 4.1 客户端：只保留档位

```ts
// packages/ginkgo-app-sdk/src/types.ts —— 保持不变
export type InteractionMode = "plan" | "build";
```

- `AppClientContract.defaultInteractionMode` 保持不变（缺省 `"plan"`），**不引入 `AppModePolicy`**；
- `buildClientProjection` 无需新增字段（`clientProjection.ts:48-49` 已投影该字段）；
- 应用 manifest **零改动**。

### 4.2 请求：`mode` 两值 + `confirm`

```ts
export interface AnalyzeRequestBody {
  /** "plan" | "build"；旧值 "direct"/"execute" 在传输层归一，一个版本后移除 */
  mode?: "plan" | "build" | "direct" | "execute";
  /** 这一轮由用户确认动作发起（不持久化、仅当轮有效） */
  confirm?: boolean;
}
```

归一是**纯函数、单点**：

| 请求值 | 归一结果 |
|---|---|
| `"plan"` | `{ mode:"plan",  confirm:false }` |
| `"build"` / `"direct"` / 缺省 | `{ mode:"build", confirm: body.confirm === true }` |
| `"execute"`（旧客户端） | `{ mode:"build", confirm:true }` |
| `confirm:true` 且 `mode:"plan"` | `{ mode:"build", confirm:true }`（confirm 蕴含 build，记一条 warn） |

安全说明：`confirm` **不授予任何权限**——`build` 本来就是 full，`confirm` 只影响 prompt 语义；伪造 `confirm` 最多让应用多注入一段"承接方案"文案，不扩大能力面。

### 4.3 服务端上下文

```ts
export interface AppServerContext {
  /** "plan" | "build"（删除 "direct"/"execute"） */
  mode?: "plan" | "build";
  /** 本轮由确认动作发起；仅当轮有效 */
  confirm?: boolean;
  // ...其余不变
}
```

应用接收方式不变（`resolveAppPrompt` / `resolveAppTools` 已透传结构，`analyze/route.ts:115-149`），只是多一个字段。

### 4.4 动作：透传上游 `type`，只认两个值

上游 `@openuidev/lang-core` 的 `ActionEvent` 本来就是结构化的（`{ type, params, humanFriendlyMessage, formState?, formName? }`），`useTriggerAction()` 的第三参可携带 `{ type }`（`ActionButton.tsx:32` 已有先例）。平台只需**停止压平**：

```ts
// app-sdk
export interface RendererAction {
  /** 作为用户消息发送的文本（等价旧 actionPrompt；裸 string 仍兼容） */
  prompt: string;
  /** 动作类型；仅下列两个被平台解释，其余原样透传不产生任何副作用 */
  type?: string;
}

export const CONFIRM_ACTION_TYPES = ["ginkgo.confirm-plan", "ginkgo.approve-build"] as const;
export function normalizeRendererAction(input: string | object): RendererAction;
```

规则：

- `type` 命中 `CONFIRM_ACTION_TYPES` → 宿主执行"切 Build + confirm"；
- 其他任何 `type`（含模型经 DSL 给 `ActionButton` 传入的自定义 type）→ **视为普通消息，无副作用**；
- 不做 `ginkgo.*` 前缀通配；`params` 不参与模式判定，且**只随确认类动作上行**为
  `actionPayload`（普通动作的 params 不上行，缩小不可信载荷面）。

> 为什么不给动作加 `modeAfter`/`turnMode`：只有一个后果需要表达（确认 → build），内建即可；一旦允许动作自带迁移，就回到了"策略合并"的复杂度。

### 4.5 `planConfirm` 兜底：语义内建

`AppMessageExtensions.planConfirm` **结构不变**（`patterns/label/actionPrompt`），宿主点击时构造 `{ type:"ginkgo.confirm-plan", prompt: actionPrompt }`。因此：

- 现有四个应用的 manifest **零改动**；
- "模型漏 DSL"（文字兜底）与"正常出卡"（组件动作）产出同一个 `RendererAction`，不可能再分叉。

### 4.6 工具：一个 `mutating`（P2 已落地实现）

```ts
// 工具定义上可选标注（CoreTool 的附加字段，结构化读取）
interface ModeScopedTool { capability?: { mutating: boolean } }
```

守卫判定（`packages/ginkgo-llm/src/handler.ts`）：

```text
plan 档：
  mutating === true  → 拦截，提示调用 request_build_permission
  mutating === false → 放行（声明优先于工具名）
  mutating 缺失       → 回落名字启发式 + TOOL_MUTATING_UNDECLARED 遥测
```

- 标记以结构化字段 `mutating` 挂在 CoreTool 上，经 `composeToolInterceptors` 的 `getContext` 注入拦截器上下文（`ToolExecutionContext.metadata`），harness-core 无需改类型；
- 声明方：沙箱六件套（只读 false / 写与命令 true）、数据源 `toAiTools`（默认 false，可写源显式 true）、MCP 适配器（`readOnlyHint:true` → false；`readOnlyHint:false` 或 `destructiveHint:true` → true；两者皆缺才留未声明）；
- 能力类型 `ToolModeCapability` 归 `@ginkgolab/harness-core`（沙箱/编排共用），协议包不再重复声明；
- 权限档映射收编为 `permissionForMode(ctx.mode)`（`@ginkgolab/sandbox/permission` 子路径，无 Node 副作用，prompt 可安全引用）；
- 不做 `effects` 细分、不做 fail-closed 分期。**语义边界只有一条：能不能写。**

### 4.7 沙箱：一个派生函数

```ts
// @ginkgolab/sandbox
export const permissionForMode = (mode?: "plan" | "build") =>
  mode === "plan" ? "readonly" : "full";
```

general / ppt / design 三处重复推导替换为调用它；`createSandboxTools({ permission })` 不变（`tools.ts:445-475`）。

### 4.8 来源 C：会话态合议（elevate-only，已落地）

F6.7 预留的第三档位来源（`tasks/phase0/T3.1`：「会话态来源预留给会话契约 RFC 不预支」）兑现。
仅作用于**聊天轮次**（来源 A）；UI 直调（来源 B）维持 §4.2 单点归一不变。

```ts
// ginkgo-llm AnalyzeHandlerOptions（可选注入，未注入 = 行为逐位不变）
resolveAuthoritativeTurn?: (input: { sessionId: string; request: NormalizedTurn }) =>
  Promise<NormalizedTurn | undefined>;
```

合议方向在 llm 层 `mergeAuthoritativeTurn` 单点收口：

| 请求归一值 | 会话权威档位 | 生效档位 |
|---|---|---|
| plan（无 confirm） | build | **build**——elevate，事故形态（旧链路丢确认语义时按会话落盘档位兜住） |
| build | plan | build——降档永不采信：降档语义归 §5.1 `applyMode`，服务端单方面降档会在 planMode PUT 时延竞态下打断正当 build 轮 |
| confirm 轮（confirm=true） | — | 请求归一值（confirm 蕴含 build，语义独立，不吃合议） |
| 会话无记录 / planMode 字段缺省 / 读失败 | — | 请求归一值（无意见；合议是增强不是前置） |

- 宿主实现（`src/lib/chat/analyzeRuntime.ts`）：读 `sessionStore.planMode`（字段缺省 = true，与
  `useSessionManager` 客户端缺省「无字段视为 plan」同口径）；档位漂移发 `[mode-drift]` 结构化审计
  （`[plan-deny]` 同款 console JSON，可 grep）；downgrade 方向的漂移也记录（llm 层会 clamp 忽略），
  供多标签漂移诊断。
- llm 层零领域语义：hook 签名只见中性「权威档位」，`planMode` 解释权在宿主；已知边界 = 多标签
  降档漂移不处理（D5 单用户本地，多租户化时随提权凭证制一并裁决）。
- 已知不对称（有意为之，记录在案）：切档 PUT（`applyMode`）与下一轮请求存在竞态窗口——用户切回
  plan 后立即发送的一轮，可能因在途 PUT 未落盘被提升为 build（fail-open 一轮、随后自愈）；这是
  「降档永不采信」保护正当 build 轮的另一面。多租户化时随提权凭证制一并收紧。
- 客户端 / 应用 manifest / 存储协议零改动（`planMode` 既有持久化直接复用）。

---

## 5. 宿主：两条规则、一个写点

### 5.1 规则

```ts
// 唯一状态写点
const applyMode = (next: InteractionMode) => {
  if (next === currentMode) return;      // 幂等
  setPlanMode(next === "plan");          // 持久化 + UI
};

// 唯一请求体构造
const turnBody = (opts?: { confirm?: boolean }) =>
  opts?.confirm
    ? { mode: "build" as const, confirm: true }        // confirm 蕴含 build，不读 planMode
    : { mode: planMode ? ("plan" as const) : ("build" as const) };

// 两个入口
onToggle(mode)            → applyMode(mode) + 用户下一轮 append 用 turnBody()
onRendererAction(input)   → const a = normalizeRendererAction(input);
                            if (CONFIRM_ACTION_TYPES.includes(a.type)) applyMode("build");
                            append(a.prompt, { body: turnBody({ confirm: isConfirm }) });
```

提权审批（`ToolInvocationCard.tsx:121-140`）产出的就是 `ginkgo.approve-build`，不再有独立写点。

### 5.2 顺带修掉的两个隐藏问题

1. **重连漂移**：探测重连当前用实时 `nextModeBody()`（`useChatSessionController.ts:452`），在途切档会让重连请求体与在跑任务错配。改为发起时冻结 `streamTurnRef`，重连与 `onTaskFinish` 一律读冻结值。
2. **旁路参数移除**：`nextModeBody({planConfirm:true})` 与 `handleApproveEscalation` 的独立 `setPlanMode(false)` 一并删除，所有确认走同一路由。

### 5.3 props 收敛

`ChatInput` 现有 4 个 props 表达 1 个状态（`ChatInput.tsx:20-28`）：`mode`/`planMode`/`onModeChange`/`onPlanModeChange`。收敛为 `mode` + `onModeChange`，`ChatDashboard` 同步（`ChatDashboard.tsx:469-484`）。`planMode` 保留一个版本并标 `@deprecated`。

---

## 6. 应用侧改动

### 6.1 每个应用改一行条件

| 应用 | 现在 | 改为 | manifest |
|---|---|---|---|
| analytics | `mode === "execute"` | `mode === "build" && ctx.confirm` | 不变 |
| ppt | `mode === "execute"` | 同上 | 不变 |
| general | `mode === "execute"` | 同上 | 不变 |
| design | 仅 `isPlanMode` | 不改 | 不变 |

analytics 的 `pendingPlan` 消费、方法卡注入、`onTaskFinish` 提取逻辑全部不动——只是分支条件换了个写法。
P1 已顺手把 `getExecuteSystemPrompt` 改名为 `getConfirmedExecutionPrompt`（纯命名），避免"execute 是模式"的旧心智残留。

### 6.2 组件与渲染点

| 位置 | 改动 |
|---|---|
| `UiSpecRenderer.tsx:114-128` | 不再压平，产出 `RendererAction`（保留 `type`） |
| `PlanReviewCard.tsx:110-125` | `triggerAction(prompt, undefined, { type:"ginkgo.confirm-plan" })` |
| `MessageList.tsx:571-587` | 兜底按钮构造同类型动作，删除旁路参数 |
| `ToolInvocationCard.tsx:121-140` | 批准产出 `ginkgo.approve-build` |
| `AppWorkspaceProps.onAction`（`types.ts:169`） | 类型放宽为 `RendererAction \| string`；`AnalysisCanvas` 已透传，无需改逻辑 |
| `DashboardPreviewModal` | 只取 `prompt`，预览态**不迁移档位**（显式约定） |

---

## 7. 一致性与可观测（可选，一并做也便宜）

仅在 plan 轮结束时检查"是否产出了不该有的交付物"：

```ts
export interface AppDeliverableContract {
  /** plan 档允许的产物标记，缺省 ["PlanReviewCard"] */
  planModeMarkers?: string[];
}
```

`mode === "plan"` 且文本命中 `evidenceMarkers` 但不含 `planModeMarkers` ⇒ 打 `PLAN_MODE_DELIVERABLE_VIOLATION{sessionId, appId}`。**不裁剪输出**（用户已看到的内容不回滚）。

遥测事件（3 个，不多加）：

| 事件 | 触发 |
|---|---|
| `MODE_TRANSITION` | 档位实际变化（含 source: user/action） |
| `PLAN_MODE_DELIVERABLE_VIOLATION` | 模式—产物不一致 |
| `TOOL_MUTATING_UNDECLARED` | plan 轮命中未声明 `mutating` 的工具（回落名字启发式） |

---

## 8. 迁移计划

### P0 · 修缺陷（✅ 已落地）

> 实现：`packages/ginkgo-app-sdk/src/action.ts`、`UiSpecRenderer` 透传、`PlanReviewCard` 声明类型、
> 宿主 `applyMode`/`confirmAndSend`、`streamTurnRef` 冻结。

- `RendererAction` + `normalizeRendererAction`（app-sdk）；
- `UiSpecRenderer` 透传 `type`；`PlanReviewCard` 发 `ginkgo.confirm-plan`；
- 宿主：`handleRendererAction` 识别确认类型 → `applyMode("build")` + `turnBody({confirm:true})`；
- 兜底按钮与提权审批改走同一类型；删除旁路参数与独立写点；
- 此时**保留** `mode:"execute"` 作为确认轮的传输值（服务端零改动）。

**验收**：卡内确认 → 底部切 Build + 请求 `mode:"execute"` + `planMode=false` 落盘；兜底与提权行为不回退。

**回滚**：纯前端 + 组件库，回滚即恢复现状。

### P1 · 砍掉 `execute`（✅ 已落地）

> 实现：`handler.normalizeTurn()`（`"direct"/"execute"` 传输层归一，SDK 类型已收敛）；
> `AppServerContext.mode` 两值 + `confirm`；analytics/ppt/general 分支改一行（design 不变）；
> `ChatInput` 四 props 收敛为 `mode` + `onModeChange`；`onTaskFinish` 事件带 `confirm`。
> **注意**：P0 的验收描述（请求 `mode:"execute"`）已被 P1 取代——现在确认轮的请求体是
> `{ mode:"build", confirm:true }`。

- handler 加 `normalizeTurn()`（§4.2 表），`AppServerContext.mode` 收为两值 + `confirm`；
- 三个应用分支条件改一行；`onFinish` 事件带 `confirm`（供遥测）；
- SDK 类型直接改（平台尚未分发第三方应用；传输层保留 `"direct"/"execute"` 归一一个版本）；
- `ChatInput` props 收敛；`streamTurnRef` 冻结。

**验收**：`rg '"execute"' packages/apps` 为空；三行表在所有应用可复现；`pnpm verify` 全绿。

### P2 · 能力矩阵与结构化载荷（✅ 已落地）

- 工具 `mutating` 标记 + 守卫改为「声明优先、名字启发式兜底 + 遥测」；
- `permissionForMode` 收编 general/ppt/design 三处权限推导（新增无副作用子路径）；
- 请求体 `actionPayload`（≤32KB，仅当轮）→ `AppServerContext.actionPayload`；
- `PlanReviewCard` 确认时下发 `{ clarifications, methods }`；analytics 方法注入改为
  **载荷 > pendingPlan > 散文** 三级，并把澄清答复以结构化段注入执行提示词
  （**DATA only 口径**：单字段 200 字符截断 + JSON 转义，避免模型生成的载荷被抬成系统提示词指令）；
- `AppDeliverableContract.planModeMarkers`（缺省 `["PlanReviewCard"]`）+ plan 轮产出越界时
  `PLAN_MODE_DELIVERABLE_VIOLATION` 遥测（不裁剪输出）。

三项互相独立，已一并落地。

**审查修复（同批）**：`@ginkgolab/sandbox/permission` 补进 tsup entry 与
`publishConfig.exports`（否则发布包 `app-ppt` 导入即报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，
已由 `pnpm pkg:smoke --from-pack` 复现）；同期修复 `@ginkgolab/components` 两个同类历史漏项
（`./layout/Root`、`./primitives/slideThumbnailsProps`）；新增「源码子路径引用 ⊆ 目标包发布出口」
打包守卫测试。另补控制器级回归用例（兜底确认 → 切档 → 请求体 confirm → `planMode` 落盘）。

---

## 9. 测试策略

**协议纯函数**（app-sdk）
- `normalizeRendererAction`：string / 上游 `ActionEvent` / 脏数据；
- `normalizeTurn`：`plan` / `build` / `direct` / `execute` / `confirm:true & mode:plan`。

**宿主**
- 卡内确认、文字兜底、提权批准三条通道 → 同一结果（Build + `confirm:true`）；
- 自定义 type（模拟 DSL 伪造）→ 不迁移档位、不设 confirm；
- 幂等：同档位不重复 PUT；
- 重连冻结：在途切档后重连请求体不变。

**组件**
- `PlanReviewCard` 产出 `type:"ginkgo.confirm-plan"`；
- `UiSpecRenderer` 不压平（`type` 原样到达）。

**架构守卫**（`src/lib/architecture-guards.test.ts` 追加）
- `setPlanMode(` 的调用点仅 `useSessionManager`（定义）与 `applyMode`（执行器）；
- 宿主不出现 `planConfirm` 条件分支（除统一动作路由）。

**手工验收**

| # | 场景 | 期望 |
|---|---|---|
| 1 | analytics plan → 卡内确认 | 看板产出；底部 Build；次轮为 build |
| 2 | 模型漏 DSL → 文字兜底 | 与 1 一致 |
| 3 | general 提权 → 批准 | 与 1 一致 |
| 4 | 确认后手切回 Plan | 以用户为准，无异常重连 |
| 5 | Build 档新提问（confirm=false） | 直接交付，不注入"承接方案"文案 |

---

## 10. 被否决的方案（含同日重版草案）

| 方案 | 否决理由 |
|---|---|
| **`execute` 作为第三模式值**（重版 v1 的核心） | 它描述的是"本轮起因"而非"会话状态"；一旦成为模式值，就必须回答 build 的映射问题，而唯一的映射答案（execute）会伪造"历史中存在已确认方案"的前提。 |
| **`AppModePolicy`（`turnModeOf`/`switchable`/`labels`）** | 映射问题本身是上述错误的衍生；`switchable`/`labels` 无任何真实应用需求。应用要不同语义，直接在 prompt 里按 `mode+confirm` 分支即可。 |
| **`ActionModeEffect` + 效果合并 + clamp** | 需要表达的后果只有一个（确认 → build）。允许动作自带迁移就回到策略合并复杂度，且扩大"模型经 DSL 伪造迁移"的面。 |
| **`modeHint`（服务端建议改档）** | 推测性需求，当前无应用提出；真出现时再加一个最小事件。 |
| **能力矩阵（`effects`/`source`/fail-closed 三期）** | 语义边界只有一个问题："能不能写"。细分效果与分期策略是安全工程，不是应用契约，归守卫内部实现。 |
| **给 `onAction` 继续加旁路参数**（现行 `{planConfirm:true}`） | 每加一个通道就要宿主加一个 flag 与判定；现网缺陷正是这套机制的产物。 |
| **应用直接写 `session.planMode`** | 破坏用户可见状态的所有权，多应用并发互踩。 |
| **模式做成通用状态机** | `ctx.mode` 会变成字符串模板，prompt/工具装配失去可判定性；应用多阶段需求用 `sessions.updateContext`（analytics 的 `pendingPlan` 已是范例）。 |

---

## 11. 待裁决（2 项）

1. ~~**请求字段命名**~~ **已裁决**：采用 `confirm?: boolean`（P1 实现）。
2. ~~**旧值兼容窗口**~~ **已落地**：传输层保留 `"direct"` / `"execute"` 归一（`normalizeTurn`），
   SDK 类型与所有应用代码已收敛为两值 + `confirm`；下个版本可删掉兼容分支。

---

## 12. 变更清单

| 类型 | 位置 | 变化 |
|---|---|---|
| 新增 | `app-sdk/src/types.ts` | `RendererAction`、`CONFIRM_ACTION_TYPES`、`AppServerContext.confirm` |
| 新增 | `app-sdk/src/modePolicy.ts`（或 `action.ts`） | `normalizeRendererAction`、`normalizeTurn` |
| 修改 | `app-sdk/src/types.ts` | `AppServerContext.mode` 收为 `"plan" \| "build"` |
| 修改 | `ginkgo-components/UiSpecRenderer.tsx` | 透传 `type`，不压平 |
| 修改 | `ginkgo-components/interaction/PlanReviewCard.tsx` | 发 `ginkgo.confirm-plan` |
| 修改 | `src/hooks/useChatSessionController.ts` | `applyMode`、`turnBody`、冻结 `streamTurnRef`、删旁路参数 |
| 修改 | `src/components/chat/{MessageList,ChatInput,ToolInvocationCard,DashboardPreviewModal}.tsx` | 统一动作类型；props 收敛 |
| 修改 | `ginkgo-llm/src/handler.ts` | `normalizeTurn`；`AppResolutionContext` 带 `confirm`/`actionPayload`；守卫读 `mutating`；`PLAN_MODE_DELIVERABLE_VIOLATION` |
| 新增 | `ginkgo-sandbox/src/permission.ts` + `./permission` 子路径 | `permissionForMode`（无 Node 副作用，prompt 可引用） |
| 修改 | `ginkgo-sandbox/src/tools.ts`、`ginkgo-datasources/src/adapters/ai.ts`、`harness-core/src/mcp/toolAdapter.ts` | `mutating` 标记（沙箱/数据源/MCP 注解） |
| 修改 | `ginkgo-components/interaction/PlanReviewCard.tsx` | 确认动作下发 `{clarifications, methods}` |
| 修改 | `apps/{analytics,ppt,general}` prompt | 条件改一行 |
| 修改 | [ui-spec-rendering-spec.md:67](ui-spec-rendering-spec.md#L67)（`onAction` 签名）、[app-integration-guide.md](app-integration-guide.md) | 文档同步 |
| 新增 | `ginkgo-llm/src/turnMode.ts`、`contracts.ts`、`modelParams.ts`、`handler.ts` | `mergeAuthoritativeTurn`（elevate-only 合议收口）+ `resolveAuthoritativeTurn` hook（来源 C，可选注入） |
| 新增 | `src/lib/chat/analyzeRuntime.ts` | 宿主权威档位实现（读 `sessionStore.planMode`，`[mode-drift]` 审计） |
| 不变 | 四个应用 manifest、`clientProjection`、`sandbox` 工具集、`AppDeliverableContract` | — |
