# 工具统一超时（T2 方案）实施计划与当前进度

> 目的：交给下一个会话继续执行的交接文档。读完本文即可接着改代码、补测试、验收，不必回溯对话。
> 方案已拍板为 **T2**：统一超时切面只兜底“没有自带执行超时”的工具；自带超时的工具通过 `hasOwnTimeout: true` 显式标记并跳过切面。

---

## 1. 背景与目标

- 现状：`@ginkgolab/harness-core` 有 `createTimeoutInterceptor` / `ToolTimeoutError`（`tools/timeoutAspect.ts`，有单测），但**没有任何生产代码调用**；各能力包自带超时（sandbox `run_command` 的 `timeoutMs`、browser 的 dsh `timeoutMs`、web `AbortSignal.timeout`、diagram_import 的 python 超时、MCP `callTool` 的 `timeoutMs`），但应用自有工具等没有统一兜底，单个工具挂死会拖住整条流。
- 目标：在 `ginkgo-llm` 的 `instrumentTools` 洋葱链最内层挂上 `createTimeoutInterceptor`，为未自带超时的工具提供统一上限（`ToolTimeoutError` → 被 `safeExecutionAspect` 收成 `toolFailure`，模型可见可自纠）。
- T2 语义：工具带有 `hasOwnTimeout === true` 标记时，切面直接 `next(args)`，避免统一上限小于工具自带超时把合法长任务误杀。

---

## 2. 设计要点（已确定）

1. **标记字段**：`ToolModeCapability.hasOwnTimeout?: boolean`（`packages/ginkgo-harness-core/src/tools/types.ts`）。
2. **切面顺序**（`packages/ginkgo-llm/src/toolCapability.ts` `instrumentTools`）：
   `telemetryAspect → readonlyAspect → safeExecutionAspect → timeoutAspect → 原生 execute`。
   - timeout 放在 `safeExecutionAspect` 内层：`ToolTimeoutError` 会被 safe 切面收成 `toolFailure`（不会变成流级错误）。
   - `safeExecutionAspect` 只透传 `AbortError`；`ToolTimeoutError.name = "ToolTimeoutError"`，会被 catch 收成 `toolFailure`。
3. **超时值解析**（`packages/ginkgo-llm/src/modelParams.ts`）：
   优先级：请求体 `toolTimeoutMs` > env `LLM_TOOL_TIMEOUT_MS` > 缺省 `90000`；钳制 `5000–600000`（均毫秒）。
   新增 `TurnParams.toolTimeoutMs`，经 `handler.ts` → `assembleTurn(deps)` → 两处 `instrumentTools(...)` 透传。
4. **metadata 透传**：`instrumentTools` 的 `getContext` 同时写 `metadata.mutating` 与 `metadata.hasOwnTimeout`（仅当声明 `true`）。
5. **切面跳过**：`createTimeoutInterceptor` 内 `if (ctx.metadata?.hasOwnTimeout === true) return next(args);`。
6. **`ToolTimeoutError` message** 带行动指引：提示模型缩小范围/换工具/如实收尾，不要同参重试（避免撞 `deadlockGuard`）。

---

## 3. 当前进度（工作区未提交改动，已实测）

> **2026-12-17 更新：§4.2 / §4.3 / §4.4 已全部完成并通过验收（见 3.4）**。

### 3.1 T2 已完成部分（可直接续）

| 文件 | 改动 |
| --- | --- |
| `packages/ginkgo-harness-core/src/tools/types.ts` | `ToolModeCapability` 新增 `hasOwnTimeout?: boolean` 及注释 |
| `packages/ginkgo-harness-core/src/tools/timeoutAspect.ts` | `ToolTimeoutError` message 加行动指引；`createTimeoutInterceptor` 增加 `ctx.metadata?.hasOwnTimeout === true` 跳过分支 |
| `packages/ginkgo-llm/src/toolCapability.ts` | 新增 `readToolHasOwnTimeout`；`instrumentTools` 的 ctx 增 `toolTimeoutMs?: number`；切面数组加 `timeoutAspect`；metadata 透传 `hasOwnTimeout` |
| `packages/ginkgo-llm/src/modelParams.ts` | `TurnParams.toolTimeoutMs`；从 `rawBody.toolTimeoutMs` / env `LLM_TOOL_TIMEOUT_MS` 解析（缺省 90000，钳 5000–600000）；`resolveTurnParams` 返回值带上 |
| `packages/ginkgo-llm/src/contracts.ts` | `AnalyzeRequestBody.toolTimeoutMs?: number \| string`（含注释：优先级/钳制/T2） |
| `packages/ginkgo-llm/src/handler.ts` | 解构 `toolTimeoutMs` 并传入 `assembleTurn({...})` |
| `packages/ginkgo-llm/src/turnAssembly.ts` | `AssembleTurnDeps.toolTimeoutMs?`；MCP 与 app 两处 `instrumentTools(...)` 透传 `toolTimeoutMs` |
| `packages/ginkgo-sandbox/src/tools.ts` | 新增 `withOwnTimeout(tool)`；仅 `run_command` 同时 `withOwnTimeout(withMutating(...))` |

**已跑验证（均通过）**：
- `npx tsc --noEmit` → exit 0
- `npx eslint`（上述文件）→ exit 0
- `npx vitest run` 全量 → **235 Test Files passed / 2027 passed / 1 skipped**（含 `handler.test.ts` 93 条、`tools.test.ts`、`sandbox/tools.test.ts` 等）

### 3.2 尚未打 `hasOwnTimeout` 标记的工具（待做）

> 逐个核对过“是否真的自带超时”：
> - `run_command`（sandbox）：**已标记**（`withOwnTimeout`，`packages/ginkgo-sandbox/src/tools.ts:62-63,475`）
> - browser（dsh）：**待标**（dsh `config.timeoutMs` 默认 30000，内部 `page.setDefaultTimeout` / `timeout` 多处生效）
> - web_fetch / web_search：**待标**（`fetchPage` 用 `AbortSignal.timeout`，`search` 同；默认 15s/12s）
> - diagram_import：**待标**（仅 `diagram_import` 走 `runExtractScript` 传 `timeoutMs`，默认 15000；`diagram_check`/`diagram_list_types`/`diagram_get_spec`/`diagram_export` 没有自己的超时，**不要**标）
> - MCP 适配工具：**待标**（`clientManager.callTool` 的 `timeoutMs = managed.config.timeoutMs ?? 30_000`，`Promise.race` 抛错转失败）
> - 数据源 `toAiTools` 工具（db 工具）：**决策点见 §4.1**，暂不标
> - `request_build_permission` / `read_file` / `write_file` / `edit_file` / `list_dir` / `checkpoint`：无自带超时 → 不标，由统一兜底保护

### 3.3 其他未提交改动（**与 T2 无关，勿回退**）

上一任务（`extractQueryRows` 上移 L0）留下的改动仍在工作区：
`packages/ginkgo-app-sdk/src/index.ts`、`packages/ginkgo-app-sdk/src/queryRows.ts`(新)、`packages/ginkgo-app-sdk/src/queryRows.test.ts`(新)、`packages/ginkgo-components/src/dashboard/queryRows.ts`、`packages/ginkgo-datasources/src/distinctValues.ts`、`packages/ginkgo-datasources/src/queryRows.ts`、`src/lib/packaging-guards.test.ts`。
建议分两条 commit 提交：一条 queryRows 迁移，一条 T2 工具超时。

### 3.4 本轮（2026-12-17）完成明细

| 文件 | 改动 |
| --- | --- |
| `packages/ginkgo-browser/src/tools.ts` | 全部 browser 工具装配产物附加 `hasOwnTimeout: true`（dsh 内核自带 timeoutMs；v5 Tool 无索引签名经 `as unknown as Tool` 注入） |
| `packages/ginkgo-web/src/tools.ts` | `web_fetch` / `web_search` 打标（fetchPage/search 内部 `AbortSignal.timeout`） |
| `packages/ginkgo-diagram/src/tools.ts` | `register` 加第三可选参 `extra`，仅 `diagram_import` 传 `{ hasOwnTimeout: true }`（其余 TS 校验器工具纳入统一兜底） |
| `packages/ginkgo-harness-core/src/mcp/toolAdapter.ts` | MCP 适配工具恒带 `hasOwnTimeout: true`（callTool 30s 默认超时），与 `mutating` 判别一起经 unknown 双跳返回 |
| `docs/guide/environment-variables.md` / `docs/en/…` | 「任务熔断与预算」表新增 `LLM_TOOL_TIMEOUT_MS` 行（中英对应；非法/≤0 回落缺省，无「0=关闭」语义） |
| `packages/ginkgo-harness-core/src/tools/tools.test.ts` | 补 2 例：metadata.hasOwnTimeout 跳过切面（经 getContext 注入）；timeoutMs<=0 切面 no-op |
| `packages/ginkgo-llm/src/toolCapability.test.ts` | **新增**（5 例）：未标工具超时→toolFailure 且文案禁原样重试；hasOwnTimeout 跳过；无/非正 toolTimeoutMs 不挂切面；AbortError 透传 + 普通异常收敛；plan 档 mutating 拦截共存回归 |
| `packages/ginkgo-llm/src/modelParams.test.ts` | **新增**（5 例）：toolTimeoutMs 优先级（body > env > 缺省 90000）、钳制 5s–10min（body/env 双路径）、非法值回落 |

数据源工具按 §4.1 决策**未打标**（sqlite 无自带超时，90s 统一兜底反而是保险）。

---

## 4. 剩余执行计划（按顺序）

### 4.1 待决策：数据源 `toAiTools` 工具是否标 `hasOwnTimeout`

核查结论：
- pg：`SET LOCAL statement_timeout = '5s'`（`connectors/db/postgresDialect.ts:64`）
- mysql：`SET SESSION max_execution_time=5000`（`mysqlDialect.ts:68`）
- clickhouse：`request_timeout: 10_000`（`clickhouseDialect.ts:95`）
- duckdb：`QUERY_TIMEOUT_MS = 5000` + `raw.interrupt()`（`duckdbDialect.ts:6,118-129`）
- **sqlite：`readOnlyQuery` 无任何超时**（`sqliteDialect.ts:79-83`）

**建议**：本轮**不标**数据源工具（统一 90s 兜底对它们是保险，不会误杀且能覆盖 sqlite）。若将来要标，先把 sqlite 补上超时（或 `setTimeout` interrupt），再在 `packages/ginkgo-datasources/src/adapters/ai.ts:91-94` 的 `aiTools[binding.name]` 上统一加 `hasOwnTimeout: true`。
（若产品要求“数据源工具也不受统一上限干扰”，则必须先补 sqlite 超时，再标全部 db 工具。）

### 4.2 给剩余四组工具打标（小改动，逐个文件）

1. **browser** — `packages/ginkgo-browser/src/tools.ts`
   - L107 `tools[name] = tool({ ... })`：改为对返回值附加标记，例如：
     ```ts
     tools[name] = { ...tool({ ... }), hasOwnTimeout: true } as unknown as Tool;
     ```
     （或加本地工具函数 `withOwnTimeout(tool: Tool): Tool`，参照 sandbox 写法，避免到处 `as`。）
   - 注意 `browser_close` 也来自同一循环（有 dsh timeout），同样会被标；符合语义。
2. **web** — `packages/ginkgo-web/src/tools.ts`
   - L50 `const web_fetch = zodTool({...})`，L102 `const tools: Record<string, Tool> = { web_fetch };` → `{ ...web_fetch, hasOwnTimeout: true } as Tool`。
   - L106 `const web_search = zodTool({...})`，L150 `tools.web_search = web_search;` → `tools.web_search = { ...web_search, hasOwnTimeout: true } as Tool;`
3. **diagram** — `packages/ginkgo-diagram/src/tools.ts`
   - L163 `register(name, toolDef)` 构造 `tools[name]`：加第三个可选参 `ownTimeout?: boolean`，返回对象上 `...(ownTimeout ? { hasOwnTimeout: true } : {})`。
   - L277 `register("diagram_import", ...)` 传 `true`；其余 `register` 调用不传（不要给 `diagram_check`/`diagram_export` 等标）。
4. **MCP** — `packages/ginkgo-harness-core/src/mcp/toolAdapter.ts`
   - L82-86 返回处：当前仅在 `mutating !== undefined` 时对象注入；改为**无论 mutating 是否定义**都返回带 `hasOwnTimeout: true` 的对象（保留原有 mutating 条件语义），例如：
     ```ts
     const withCapabilities = (t: HcTool) => {
       const extra: Record<string, unknown> = { hasOwnTimeout: true };
       if (mutating !== undefined) extra.mutating = mutating;
       return { ...t, ...extra } as unknown as HcTool;
     };
     return withCapabilities(coreTool);
     ```
   - 注意保持注释里对“v5 Tool 是判别联合、只能经 unknown 双跳注入平台扩展位”的说明。

### 4.3 文档：新增 `LLM_TOOL_TIMEOUT_MS` 行（中英双语）

- `docs/guide/environment-variables.md` 的「## 任务熔断与预算」表格，紧挨 `LLM_TOOL_OUTPUT_MAX_BYTES` 后加一行：
  `| LLM_TOOL_TIMEOUT_MS | 工具执行统一超时兜底（未声明自带超时的工具；超时返回失败结果交模型自纠） | 90000（钳 5000–600000） |`
- `docs/en/guide/environment-variables.md` 对应英文表：
  `| LLM_TOOL_TIMEOUT_MS | Unified per-tool execution timeout fallback (applies only to tools without an own timeout; on timeout returns a tool failure for model self-correction) | 90000 (clamped 5000–600000) |`
- 注意语义写清 T2：**自带超时的工具（run_command/browser/web/diagram_import/MCP）跳过本兜底**。

### 4.4 补测试（必须，当前这些点无测试覆盖）

1. `packages/ginkgo-harness-core/src/tools/tools.test.ts`（已有 `createTimeoutInterceptor` 用例）：
   - `ctx.metadata.hasOwnTimeout === true` 时切面跳过：构造慢工具 + `composeToolInterceptors(raw, [createTimeoutInterceptor(20)], () => ({ metadata: { hasOwnTimeout: true } }))`，断言不抛 `ToolTimeoutError`。
   - 保留原有时超时用例回归。
2. **新增** `packages/ginkgo-llm/src/toolCapability.test.ts`（目前**没有**该文件，`instrumentTools` 无直接单测）：
   - 未标工具超时 → 返回 `toolFailure`（`error` 含 `timed out` / 行动指引），不是抛错；
   - 标 `hasOwnTimeout: true` 的工具不超时（慢过阈值仍返回结果）；
   - 无 `toolTimeoutMs` 时不启用 timeout 切面（慢工具正常完成）；
   - 回归：`instrumentTools` 仍保留遥测切面（`tool_result` 事件）、readonly 守卫（plan 档拦截 mutating）。
3. `packages/ginkgo-llm/src/handler.test.ts`：加 env `LLM_TOOL_TIMEOUT_MS` 与 body `toolTimeoutMs` 优先级/钳制用例（可参考同文件现有 `maxSteps` / `LLM_MAX_STEPS` 的写法）。
4. 各能力包打标点的回归：如有 `toEqual` 对工具对象的断言，确认新增 `hasOwnTimeout` 字段不破坏断言（`grep` 所有 `.toEqual` 对 `tools` 的比较；`ginkgo-sandbox/src/tools.test.ts:27,166,169` 只比 keys，`ginkgo-diagram/src/tools.test.ts:36,51` 比 `toolNames`——均安全）。

### 4.5 验收

- `npx tsc --noEmit`、`npx eslint <改动文件>` 全绿；
- `npx vitest run` 全量绿（当前基线：235 文件 / 2027 passed / 1 skipped）；
- 反向验证（可选但推荐）：把 browser/web 标记临时去掉，确认对应单测（若写）能捕获；
- 提交建议：`feat(llm): 工具执行统一超时兜底（T2：自带超时工具跳过）`

---

## 5. 风险点备忘

- `Promise.race` 只停止等待，**不取消底层执行**（execa/MCP 请求仍可能在跑）；本期不做真取消，如需做要改 `composeToolInterceptors` 把 `abortSignal` 透传给 `next`（改动面大，另立项）。
- 超时失败被 `isToolFailureLike` 视为失败 → 会计入 `deadlockGuard` 签名计数；故 `ToolTimeoutError` 文案要求“换工具/缩范围/如实收尾”，不要写“请重试同一调用”。
- sandbox `run_command` 的 `timeoutMs` 模型可传任意正整数；已通过 T2 标记跳过统一切面，避免 90s 上限误杀。
- MCP `callTool` 有 30s 默认超时，故 MCP 工具统一标 `hasOwnTimeout: true` 是安全的。
- 注意 `docs/en/guide/environment-variables.md` 与中文表结构要一一对应，避免文档漂移。
