# @ginkgolab/llm

领域中立的 LLM 编排装配层：面向 UiSpec 平台的多应用统一分析入口，负责
streamText 生命周期、模型链韧性（WS-9）、流中继（StreamHub）、并发/配额/预算
三维熔断、上下文投影治理与多应用接缝；底层执行、韧性、计量与状态图由通用底座
`@ginkgolab/harness-core` 驱动。**本包零应用领域语义**——任何应用的
prompt、工具、交付物文案全部经四接缝由应用包注入
（如 `@ginkgolab/app-analytics`）。

## 代码放置判据（本包 vs @ginkgolab/harness-core 的边界）

新增代码前先回答一个问题：**这段逻辑的生命周期是否等于一次 POST（单次对话请求）？**

- **是 → 放本包（llm）**：单请求的轮次编排——turnAssembly（系统提示词/工具面装配）、finishPipeline（终态裁决/交付物提取/`onTaskFinish` 收尾）、上下文投影治理（computeBudget/projectMessages）、`platformPrompt`（只服务轮次装配的平台提示词）。
- **否（跨请求复用的无状态基础设施或状态机）→ 放 `@ginkgolab/harness-core`**：streamHub、costLedger、taskStore、MCP 管理器、韧性 providers、`zodTool`/`ToolModeCapability`（sandbox 等其他能力包也消费，故归底座）。

两个包的判据互为镜像，详见 `packages/ginkgo-harness-core/README.md` 同名小节。

## 包定位

- **平台编排层**：位于宿主应用与通用 Harness 底座之间，只关心「如何安全地把一次
  多步生成跑完」，不关心「生成什么」。
- **零基础设施重复建设**：上下文压缩、Token 计量、工具拦截、双重终态状态机、
  流中继均由 `@ginkgolab/harness-core` 提供，本包做装配与策略接线。
- **依赖极简**：仅依赖 `harness-core`、`app-sdk`（协议类型）与 `ai`；不依赖
  datasources / methodology / components 等领域包。

## 应用接缝（唯一的领域注入口）

| 接缝 | 选项 | 说明 |
| --- | --- | --- |
| `resolveAppPrompt(appId, ctx)` | `AnalyzeHandlerOptions.resolveAppPrompt` | 应用自治 System Prompt；返回 undefined 用平台中立兜底（`getPlatformBasePrompt`） |
| `resolveAppTools(appId, ctx)` | `AnalyzeHandlerOptions.resolveAppTools` | 应用工具集（经遥测切面包装后挂载；数据源工具由应用装配） |
| 交付物契约 | `deliverable: AppDeliverableContract` | finish_task 终态语义（描述/拒绝文案/收尾指令/证据标记） |
| 收尾钩子 | `onTaskFinish(event)` | onFinish 后异步触发（应用登记编排状态，如 pendingPlan） |

`AppResolutionContext`（ctx）向应用开放：`mode / sessionId / messages / userQuery /
enabledSources / activeSources（MCP 源摘要）/ sessions（会话上下文通道）/ warn（遥测出口）`。

**平台强制纪律**：所有 System Prompt 经 `withPlatformGuardrails` 追加
「Untrusted Data Handling」注入防御段（应用 prompt 已含则不重复）。

## 核心机制

- **三态交互模式**：`direct` / `plan` / `execute`（语义由应用定义；平台只做归一与
  maxSteps 预算分档）。
- **模型链韧性（WS-9）**：主模型 + fallback 链；仅未产出任何 content 分块时允许
  切换（防重复输出/重复执行工具副作用）；context_overflow 可换更大窗模型并重投影。
  流消费按行检测 data stream 错误分块（`3:` 前缀，行缓冲容忍 read 字节边界不对齐）
  并还原为真实抛错进入分类/fallback/遥测——ai@4 缺省把流内 provider 失败脱敏为
  `"An error occurred."`，此处经 `getErrorMessage` 还原原始错误消息。
- **坏工具调用兜底（三层防线之二）**：`experimental_repairToolCall` 把参数校验失败
  （InvalidToolArgumentsError）与幻觉工具名（NoSuchToolError）重定向到内部反馈工具
  `__tool_call_feedback__`（经 `experimental_activeTools` 对模型隐藏，仅 repair 重定向
  可达）——错误详情 + 目标工具 JSON Schema 以 tool result 反馈给模型自我纠正，
  **单次手误不终结会话流**；每次重定向发 `TOOL_CALL_REPAIRED` 遥测（含原始 args 与
  校验原因）。其他错误返回 null 走原生抛错路径。
- **入站历史净化（悬空工具调用自愈）**：上轮任务中止（看门狗超时/服务重启/手动
  停止）会在持久化历史里留下 `state:"call"` 的悬空工具调用——客户端每轮重发完整
  历史，AI SDK 转换层直接抛错，**一条悬空调用锁死整条会话**。请求入口
  （`sanitizeUiMessages`）统一净化：悬空调用（顶层 `toolInvocations` 与 `parts`
  双挂载）合成「已中止」失败结果，模型获明确语义可重试或绕行；幂等、引用保守、
  非 assistant 消息零扰动（`toolHistorySanitize.ts`）。
- **流中继（StreamHub）**：后台续跑 + 多端重放续接 + 看门狗 + 终态 30s 保留窗
  （`reconnect=true` / `action=stop`）。
- **三维熔断**：并发准入（`LLM_MAX_CONCURRENT_TASKS`，429）→ 租户配额（WS-11）→
  任务 token 预算（可选，缺省不限制；启用后超限写 `budget_exhausted` 终态 +
  独立 abort，只取消 provider 不破坏流）。
- **上下文投影治理**：两阶段压缩（tool-result pruning → LLM 摘要缓存复用）；
  摘要提示词可注入（`summaryPromptBuilder`，缺省 harness-core 通用版）。
- **参数死锁熔断**：同参（toolName + 稳定序列化参数 sha256 签名）连续失败 2 次
  后，第 3 次同参调用在 execute 层拦截不真实执行，回传结构化熔断指引（修正参数 /
  换工具 / `finish_task(insufficient_data)` 如实收尾）——全局 maxSteps 之前的
  防烧 token 防线；成功清零计数、AbortError 透传、跨模型链 fallback 存活，
  熔断发 `TOOL_DEADLOCK_FUSED` 遥测（finish_task/兜底反馈工具不包）。
- **Anthropic Prompt Caching 滑动断点**：provider 中间件（`transformParams` 每次
  调用前改写最终 prompt）给最后一条消息打 `cacheControl: ephemeral` 标记——多步
  循环中 SDK 流内追加的 responseMessages 只有此处能覆盖（投影层不可见）；标记
  落在轮次末尾 block（4 断点铁律），前缀缓存步步增量命中。仅 anthropic 协议
  包装，openai 走服务端自动前缀缓存。
- **Anthropic Extended Thinking 透传**：`reasoningEffort` 三档映射
  `thinking.budgetTokens`（1024/4096/16384），providerOptions 在模型链循环内按
  `spec.protocol` 选用（fallback 跨协议不丢参数）；anthropic 分支 `maxTokens`
  自动抬升保证 > budget。claude 3.7+/4 系经 `isReasoningModel` 自动识别为思考
  模型（温度锁定 + 档位开关露出）。
- **缓存用量观测**：`onStepFinish` 从 `providerMetadata` 提取缓存命中 token
  （anthropic `cacheReadInputTokens` / openai `cachedPromptTokens`），进
  `context_usage` 数据块、`step_finish` 遥测与 `costLedger.cachedPromptTokens`
  （`computeCostUsd` 按 cacheRead 折价；缺 model-pricing.json 时只记量不记钱）。
- **finish_task 空跑防护**：证据标记命中（deliverable.evidenceMarkers，缺省
  ```` ```ginkgo ```` ）或实质文本产出才允许 `completed`。
- **上下文治理锚点**：`sessions` 通道读写 `lastPromptTokens` 实测锚点与摘要缓存。

## 请求流转时序

1. 鉴权/中止/重连预检 → 并发与配额准入；
2. 凭证守卫（自定义 baseURL 必须自带 apiKey；fallback 同理）；
3. MCP 扩展工具装配（平台级数据面）→ `resolveAppTools` 应用工具装配（遥测切面包装）；
4. `resolveAppPrompt` → 平台守卫段封装 → 上下文投影（预算/剪枝/摘要）；
5. streamText 循环（模型链 + finish_task + 证据累计 + 预算熔断）→ StreamHub 挂载；
6. onFinish：终态归一 + finops 双写 + `onTaskFinish` 钩子 + token 锚点回写。

## 测试

- `src/handler.test.ts` / `auth.test.ts` / `crossReplica.test.ts`：平台机制回归
  （凭证/并发/韧性/终态/治理；应用工具经 `resolveAppTools` stub 注入）。
- `src/evals/trajectories.test.ts`（Tier A，CI）：脚本化模型剧本全链路断言——
  事件序列、单步锚点、投影、不变量门。
- 真实模型评测（Tier B）在应用工程内运行（如外仓 app-analytics 的
  `src/evals/`），平台主仓不提供该脚本。

## 扩展指南

- **新增应用接缝能力**：改 `AnalyzeHandlerOptions` + `AppResolutionContext`，
  保持缺省行为中立（不注入 = 零行为变化）。
- **平台提示词纪律**：新增强制段加到 `platformPrompt.ts` 的
  `withPlatformGuardrails`，并做去重标记。


## 应用契约与发布形态

本包是平台能力包（领域中立）。契约（manifest / client 插槽 / server 契约 / 权限 / 健康检查）
统一在 [`@ginkgolab/app-sdk`](https://www.npmjs.com/package/@ginkgolab/app-sdk) 声明；
应用接入规范见仓库 `docs/app-integration-guide.md`。

- 开发期消费源码（`exports` → `src`）；发布期为 ESM + `.d.ts`（`main → dist`），`engines.node >= 22.12`
- 内部依赖按正常 npm 依赖解析（不再内联）；多入口包开启代码分割
- 编排层领域中立：禁止任何应用领域语义，prompt/工具/交付物经四接缝注入。


## License

MIT © 2026 Ginkgo contributors — 完整条款见包内 `LICENSE`（或仓库根 `LICENSE`）。
