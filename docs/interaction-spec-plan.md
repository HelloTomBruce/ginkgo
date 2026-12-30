# InteractionSpec：LLM 驱动的动态信息收集交互卡 · 设计与实施

> 状态：**生效中**（T1-T5 实施完成，2026-12-30）
> 实施偏差记录：
> - evals tier-b 未增补轨迹级用例——定向消费/自由兜底/凭证遮蔽语义已由 `interaction.consumption.test.ts`（7 用例）+ `interaction.test.ts`（10 用例）单元级全覆盖；
> - 旧 HumanInputCard 保留原样服务 legacy `human_input_requested` 注解（新旧 shape 不同，未走 re-export shim）；
> - 宿主 ChatDashboard 新增 `hasPendingInteraction` 派生（最后一条 interaction_requested 注解后无用户轮次即待响应），驱动输入框引导 placeholder。
> 取代：本文 v1（原 hitl-interactive-card-plan.md，"HITL 卡交互化"）——v1 是本机制的第一个消费者特例，现上升为通用机制。
> 一句话：平台补上「LLM 按需声明交互结构 → 平台渲染表单 → 用户结构化回填 → 载荷回流 LLM」这块通用积木；human_input 与审批卡分别收编/共享其渲染件。

---

## 1. 问题与抽象

### 1.1 现状断点（v1 遗留，判据不变）

| # | 问题 | 位置 |
|---|---|---|
| P1 | HITL 卡纯提示不可交互，四种 purpose 渲染无差别 | `HumanInputCard.tsx` |
| P2 | 任意回复即消费挂起态 | `turnAssembly.ts:281-290` |
| P3 | 凭证明文进时间线 | 无防护 |
| P4（新增视角） | HITL/审批两卡各自为政；多轮才能收集"选项+凭证+备注"这类组合信息 | 无通用交互原语 |

### 1.2 抽象：一个原语，两个消费者

```
LLM 发声明式 InteractionSpec（受控 schema）
  → 宿主 InteractionCard 按数据渲染表单
  → 用户就地提交（结构化 values）
  → TurnBody.interactionReply 上行，按 id 配对消费
  → 回执段注入下一 run（password REDACTED）
```

| 卡 | 关系 | 说明 |
|---|---|---|
| HumanInputCard | **收编为特例** | purpose 枚举退化为惯用组合：question=collect+choice / credentials=collect+password / confirmation=collect+confirm / external_action=confirm+说明区 |
| ToolApprovalCard | **只共享渲染件，不收编** | 审批有安全语义（裁决白名单、强制 Build、R3 防重入），不可降级为普通表单 |

### 1.3 与 UiSpec 的边界（刻意不合并）

展示自由度归 UiSpec（ginkgo 围栏 DSL），交互严肃性归 InteractionSpec：

1. 交互载荷回流参与 LLM 决策，schema 不受控会出现"模型发明控件 → 回执解析失败 → 任务卡死"；
2. 凭证/确认类载荷需要 REDACTED、配对消费等硬保证，走 zod 严格校验的封闭 schema；
3. UiSpec 容忍流式中间态，交互卡必须**原子完整**才能挂起本轮；
4. 未来 UiSpec 可交互组件的动作只允许回落为消息，不接入本消费通道。

---

## 2. 契约设计

### 2.1 请求侧（LLM → 平台）

```ts
// 类型：@ginkgolab/app-sdk（L0，client/server 共享）
// 工具 schema：@ginkgolab/llm

interface InteractionRequest {
  id: string;                    // randomUUID，平台生成
  title: string;                 // 一句话问题/事项
  detail?: string;               // markdown 补充说明
  kind: "collect" | "confirm";
  controls: Control[];           // ≤ 6
}

type Control =
  | { type: "choice"; name: string; label: string; options: string[]; multiple?: boolean }
  | { type: "select"; name: string; label: string; options: string[]; placeholder?: string }
  | { type: "text" | "textarea"; name: string; label: string; placeholder?: string; required?: boolean }
  | { type: "date"; name: string; label: string; min?: string; max?: string; required?: boolean }
  | { type: "number"; name: string; label: string; placeholder?: string; min?: number; max?: number; step?: number; required?: boolean }
  | { type: "password"; name: string; label: string }
  | { type: "confirm"; acceptLabel?: string; rejectLabel?: string };
```

规模上限：controls ≤6、choice options ≤6（select 下拉 ≤20）、文本字段默认 required=true。**控件 type 枚举封闭**——模型发明类型即 schema 校验失败，工具返回错误提示模型自查重试。

### 2.2 回复侧（用户 → LLM）

```ts
// TurnBody 新增当轮字段（不进 rememberTurn 冻结体，沿用审批 R3 结论）
interactionReply?: {
  id: string;
  action: "submit" | "cancel";             // confirm 控件拒绝 = cancel
  values: Record<string, string>;          // 按 control.name 收集
  note?: string;                           // 可选补充说明
};
```

**消费语义（turnAssembly，收紧 P2）**：
- `interactionReply.id === pendingInteraction.id` → 消费 + 注入回执段；
- 无显式回复但本轮存在用户轮次（自由文本兜底）→ 仍消费，回执段标注「自由回复」；
- 都无 → 不注入、不清除（现状是存在即消费，此处为语义收紧点）。

### 2.3 回执段（platformPrompt）

```
## Interaction Reply: <title>
用户已通过交互卡片回复（<kind>）：
- <label>: <value>
- <password 字段>: [REDACTED]
- 补充: <note>
```

**罐头消息**（时间线透明，镜像审批先例）：「已回复交互请求：<title 摘要>（凭证已遮蔽）」——只含字段名不含值。

### 2.4 工具 description 纪律

- 只在阻塞性决策/缺失信息时发起，一次一张卡；
- 能给 options 的必须给 options，不让用户复述；
- 凭证一律 password 控件；多项信息合并为一张卡的多个控件，不拆多轮；
- 用户表示取消/无法提供 → `finish_task(status: insufficient_data)`，不虚构。

---

## 3. 分层落位

| 层 | 内容 | 文件 |
|---|---|---|
| L0 app-sdk | `InteractionRequest`/`Control`/`InteractionReply` 类型 | `packages/ginkgo-app-sdk/src/*`（exports 登记） |
| L2 llm | 工具（改造 `createHumanInputTool` → `createInteractionTool`，保留 request_human_input 兼容期）、挂起态、回执段、定向消费 | `hitl.ts`→`interaction.ts`、`contracts.ts`、`turnAssembly.ts`、`platformPrompt.ts` |
| L2 components | 无业务表单控件：`choice-group`、`field-input`（text/textarea/password 统一封装） | `packages/ginkgo-components/src/ui/`（实现+测试+exports/tsup 三件套登记） |
| L4 宿主 | `InteractionCard` 组装（三态：open/answered/closed）、提交通道 `sendInteractionReply`（镜像 `sendToolApprovalDecision`）、ChatInput placeholder 联动 | `src/components/chat/`、`src/hooks/useChatSessionController.ts` |
| i18n | 交互卡全部文案键，中英双语 | `src/i18n/*` |

依赖方向：L4→L2→L0 单向；无 appId 语义；领域中立红线不触及。

### 3.1 兼容与迁移

- **过渡期**：`request_human_input` 工具名保留，schema 平滑升级为 controls 形态（模型侧 prompt 无断裂）；旧 `pendingHumanInput` 会话槽位改名 `pendingInteraction`，读取时兼容旧 shape（无 controls 的旧挂起视为单 collect 控件）；
- **审批卡不动**：仅复用 choice-group/field-input 渲染件与三态样式 token；
- **HumanInputCard 文件**：改造后更名 `InteractionCard.tsx`（旧名留 re-export 一个版本期，测试同步迁移）。

### 3.2 安全口径（诚实边界）

- password 控件：输入遮蔽、不落前端持久化、罐头消息无值、回执段 REDACTED；
- **用户自由文本回复无法防护**（用户无视引导打明文）——文档如实声明，只承诺卡片路径安全；
- values 载荷按不可信数据消费（可能源自模型诱导的表单构造），长度上限（单值 ≤2KB）进 schema。

---

## 4. 实施顺序（5 步，每步独立可验证）

| # | 任务 | 内容 | 验证 |
|---|---|---|---|
| T1 | L0 契约 + L2 工具改造 | app-sdk 类型、interaction 工具 schema、挂起态迁移、description 纪律 | llm 包 vitest；旧 shape 兼容用例 |
| T2 | 定向消费 + 回执段 | turnAssembly id 配对、REDACTED、platformPrompt 回执段、罐头消息契约 | turnAssembly/handler 测试；evals 三类用例（定向消费/自由兜底/遮蔽） |
| T3 | L2 表单控件 | choice-group、field-input 及三件套登记 | components 包 vitest |
| T4 | 宿主 InteractionCard + 上行通道 | 三态渲染、分控件表单、sendInteractionReply（防重入/不进冻结体）、旧卡更名迁移 | 卡片单测全形态；浏览器实测 credentials 组合卡 |
| T5 | 联动 + i18n + 收尾 | ChatInput placeholder、i18n 双语、本文档状态「生效中」、HITL 纪律段回填 | `pnpm verify` 四道门禁 |

依赖：T1→T2→T4 串行；T3 可与 T2 并行；T5 收口。

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| 模型组装出无意义表单（过度发问/控件堆砌） | description 纪律 + evals；规模上限兜底 |
| 旧挂起态/旧工具调用兼容 | §3.1 过渡期兼容读取 + 平滑升级，无断裂切换 |
| 审批卡复用渲染件时样式漂移 | 控件只做无业务 primitives，审批卡不迁移逻辑，diff 面可控 |
| 断线重连重放回复 | 回复不进冻结体（审批 R3 结论直接沿用） |
| 自由文本凭证泄露 | §3.2 如实声明边界 + 输入框联动引导 |

## 6. 验收口径

- 组合卡（choice + password + text）一次提交完成，回执段字段完整、password REDACTED；
- confirm 控件双按钮、cancel 语义成立（模型收到 cancel 按纪律收尾）；
- 无关用户消息不再错误消费挂起态（收紧语义生效）；
- 旧 request_human_input 用法在过渡期正常工作；
- 审批卡视觉复用新控件且行为零回归；
- `pnpm verify` 全绿。
