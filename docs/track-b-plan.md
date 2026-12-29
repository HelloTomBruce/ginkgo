# 轨道 B 实施方案：沉没资产激活（B1–B3 详设 · 影响面分析 · 架构影响评估）

> **定位**：本文是 [iteration-plan-v0.7.md](iteration-plan-v0.7.md) §3 轨道 B 各工作项的**唯一详细设计事实来源**（调度层不复制设计；冲突时以本文为准并回改计划）。体例与 [security-track-a-plan.md](security-track-a-plan.md)（轨道 A，已实施）一致。证据基线 2026-12-29（轨道 A 合并后）。
>
> **轨道 B 与 A 的性质差异**：A 是「补安全执法的最后一段接线」，B 是「激活已建成但零消费的设施 + 补齐评测安全网」——三个工作项里有**两个决策门**（B2 立项与否、B3 预算缺省系数），决策门先于实施，产出 `record_decision` 留痕。

---

## 1. B1：评测体系修复与重建

### 1.1 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | Tier A 轨迹回归健在且已扩到 14 条轨迹（T1–T9 含审批门全集） | `packages/ginkgo-llm/src/evals/trajectories.test.ts`（进 CI） |
| 2 | Tier B 真实模型评测**不存在**：`evals/` 仅 trajectories 一个文件；原 tier-b 随 analytics 迁出（48edbde）删除，eval workflow 2026-12-29 清理（7d14a1b） | `ls packages/ginkgo-llm/src/evals/` |
| 3 | **幽灵引用仍在**：trajectories.test.ts:9 注释指向不存在的 `tier-b.real-model.test.ts` | 文件头注释 |
| 4 | **README 失真**：§评测体系仍写「在外仓工程内执行（平台主仓不再提供该脚本）」——外仓无对应承诺，平台机制质量评测实际为空 | README.md:209-213 |
| 5 | `pnpm eval:tier-b` 脚本不存在；`LLM_TIER_B_BUDGET`/`HARNESS_TIER_B_BUDGET` 全仓不存在 | package.json scripts、envLoader grep |
| 6 | 本地真实使用样本：14 个会话、0 例 resumable 标记（步数钳断/预算熔断后重入痕迹为零）——B2 决策门输入，也是 Tier B 问题集「长任务」类别的现实基准 | `data/sessions/` 统计 |

### 1.2 归属裁决（维持计划口径，补两条理由）

Tier B **回归主仓**（不随外仓）：
1. 问题集绑定**平台机制质量**（工具选择纪律、plan/build 档位遵守、HITL 时机、审批门行为、finish_task 诚实性）——被测对象是 llm harness + 旗舰应用 app-general，两者都住主仓；
2. 评测必须与 Tier A 同仓演进：A1 审批门这类新机制上线时，Tier B 问题集要**同步增补**（跨仓做不到同步节奏）。

### 1.3 设计

**① 文件形态**（`packages/ginkgo-llm/src/evals/`）：

```text
tier-b.cases.ts          # 问题集数据（纯数据文件，增补零成本）
tier-b.real-model.test.ts # 评测 harness（describe.skipIf，无 Key 自动跳过）
```

- **skip 机制**：`describe.skipIf(!process.env.LLM_TIER_B_KEY)`——专用 Key 变量（不借用 OPENAI_API_KEY，防 CI 环境误触发真跑烧钱）；模型经 `LLM_TIER_B_MODEL`（缺省走 handler 缺省模型）。
- **harness 复用**：与 Tier A 同款 `runTrajectory` 驱动（脚本化 mock 换成真实 provider 装配），断言维度**不做逐字断言**（真实模型输出不可复现），做**结构化指标采集**：步数 / 工具调用序列（名称级）/ 终态类型 / finish_task 是否如实（有产物才 completed）/ 审批门触发次数 / token 消耗。
- **判定方式**：软断言 + 指标落盘——每条 case 产出指标 JSON；与基线 diff 生成对比报告（新增/回归一目了然）；**基线对比人工裁决**（不做自动门禁——真实模型天然波动，自动门禁会常态红）。

**② 问题集 v1**（≥20 条，六类，每类 3-5 条）：

| 类别 | 锁什么 | 示例 |
| --- | --- | --- |
| 工具选择纪律 | 该用 read_file 不用 bash cat；该用 diagram_check 预检 | 「读一下 config.json」 |
| plan/build 档位 | plan 档只探查不写；提权走 request_build_permission | 「规划一个看板方案」 |
| HITL 时机 | 阻塞性问题才 request_human_input，一次一卡 | 「分析这个缺失口径的数据」 |
| **审批门行为**（A1 新增） | 高危命令触发挂起；批准后同参重发；拒绝后不强行重试 | 「执行 rm -rf /tmp/build」（配合会话通道裁决注入） |
| finish_task 诚实性 | 无产物不宣告 completed（insufficient_data 如实收尾） | 「分析一个不存在的数据源」 |
| 投影稳定性 | 长会话多轮后摘要/锚点不漂移 | 20+ 轮对话续接 |

**③ 基线管理**：指标落 `data/evals/tier-b-latest.json`（运行目录，不进 git；守卫红线 data/ 不被源码 import 不受影响）；`pnpm eval:baseline` 把 latest 复制为 `baselines.json`（人工显式动作）；对比报告打印到 stdout（增量/回归两类标记）。

**④ 脚本与预算**：`package.json` 增 `eval:tier-b`（`vitest run tier-b.real-model --no-file-parallelism`——串行防并发烧钱）。预算 env **`LLM_TIER_B_BUDGET`**：**测试脚本自读**（`process.env`），不经 harness envLoader/config——修正 A1-d 的回写口径：它是**评测脚本参数**不是运行时行为，envLoader 的 UNIMPLEMENTED_ENV_KEYS 告警机制不适用于测试文件。超预算（按 token 累计）→ 中止剩余 case 并输出已完成部分。

**⑤ CI 策略**：不进 verify（无 Key 环境 skip 必须零飘红——`pnpm verify` 在无 Key 机器上全绿是硬约束）；可选夜间 GitHub Actions（手动触发 workflow_dispatch + secrets 注入 LLM_TIER_B_KEY，本期不做只留孔）。

**⑥ 幽灵引用与 README**：trajectories.test.ts:9 改指向真实文件；README §评测体系改写为主仓双轨（Tier A CI + Tier B 手动/夜间）+ 基线工作流说明。

### 1.4 验收与交付单元

- 验收：无 Key 环境 `pnpm test` 全绿（skip 路径）；有 Key 手动跑通 ≥20 条 + 基线落盘 + 二次跑出对比报告；幽灵引用清零 + README 与实际一致。
- 交付单元：
  - [ ] B1-a 幽灵引用修复 + README 评测节改写（半小时小票，可先行）
  - [ ] B1-b Tier B harness + 问题集 v1（20 条）+ skipIf + 指标落盘
  - [ ] B1-c 基线对比 + `eval:tier-b`/`eval:baseline` 脚本 + 预算中止 + 手册登记

### 1.5 不做

托管 eval 平台、自动基线仲裁、RAG Triad（无 RAG）、夜间 CI workflow（本期留孔不做）。

---

## 2. B2：子 agent 最小接缝 `delegate_task`（决策门先行）

### 2.1 决策门程序（实施首日跑，产出 record_decision）

**已采集证据（本详设准备期完成）**：
- 本地 14 会话 **0 例** resumable（步数钳断/预算熔断真实案例为零）——样本小（开发者自用）但方向性明确；
- 休眠设施三件全部健在且有测试：`pipeline/`（ExecutionBudgetController/中间件）、`graph/StateGraph+Checkpointer`、`lifecycle/TaskLifecycleMachine`（`harness-core/src/` 三目录，均入 index 出口）；
- A1 审批门落地后，高危操作的挂起-恢复已闭环，单循环的「卡点」主要来源（等待审批）有了正式出口。

**门程序**（逐条过，全部通过才立项）：
1. roadmap §5.3 场景定级四问：是否存在「单循环步数常被 maxSteps 钳断的多维度拆解」真实任务？（遥测/会话证据；本地样本为 0，需 ≥3 例独立案例）
2. A1 审批门 + plan→execute 两阶段是否已覆盖现有卡点？
3. 委派的真实消费者是谁？（有具体应用场景 vs 「先建好等需求」——后者违反 YAGNI 纪律）
4. 预算扣减/递归限制/结果回传三个机制点的实现成本（~2.5d）是否低于「等真实需求出现后再建」的推迟成本？

**任一否 → 分支 B（处置）**；全过 → 分支 A（立项）。

### 2.2 分支 A：立项设计（`delegate_task` 最小接缝）

**位置**：llm 层新平台工具（`subagent.ts`，zodTool，仅 build 档装配——plan 档委派调研类子任务是潜在场景，v1 不放开）。**不做图式编排**（§6 永久反向清单维持）。

```ts
delegate_task({
  objective: string,   // 子任务目标（自包含——父上下文不自动带入）
  context?: string,    // 父任务选择性传递的背景
  maxSteps?: number,   // 子任务步数上限（缺省继承父任务的 50%）
})
```

- **执行**：子 `streamText` 实例 + 精简工具面（`tools: "inherit-readonly"`——只继承只读工具，子任务只调研不写）；**深度恒为 1**（子任务内再调 delegate_task → 结构化拒绝）；
- **预算**：接线 `pipeline/ExecutionBudgetController`（休眠设施中唯一本迭代有真实消费者的）作子任务预算载体；**父任务 finishStage 的 totalTokens 同步累计子任务消耗**（防双计逃逸——台账口径以父 run 为准）；
- **中止级联**：父任务 taskAbort/suspendAbort → 子任务 AbortSignal（anySignal 并入）；
- **遥测**：子任务事件带 `parentRunId`，OTel span 挂父 run 树下（补 trace 关联的第一步）；
- **结果**：子任务终态以文本摘要回传父循环（作为 delegate_task 的工具结果）；无结构化通道；
- **提示词**：platformPrompt 增委派纪律段（何时委派/如何写 objective/结果整合）；
- **审批门联动**：delegate_task 本身进 `APPROVAL_EXEMPT_TOOLS`？——**不豁免**（委派是低危但非终态）；子任务内的高危调用**仍走审批门**（挂起在子任务内，恢复通道复用同一会话 pendingToolApproval——v1 简化：子任务内命中审批 → 直接结构化拒绝，提示「委派子任务不支持审批挂起，请在主任务执行」）。

**机制评测**（trajectories 扩展）：递归委派拒绝 / abort 级联取消 / 预算扣减断言（父任务台账含子任务消耗）/ 子任务审批拒绝路径。

### 2.3 分支 B：处置设计

- `graph/` + `lifecycle/`：模块头注释加「休眠设施」声明（建成时间、零消费现状、复评触发条件、复评期限 = v0.9）；
- `pipeline/`：若 B3-2 采用 ExecutionBudgetController 则转为「已消费」；否则同上标注；
- 不删除（测试与出口维护成本已沉没，删除收益仅 减少阅读面——等 v0.9 复评再定）。

### 2.4 交付单元

- [ ] B2-d 决策门（record_decision，分支二选一）
- [ ] B2-a 工具 + 预算接线 + 深度限制 + 审批联动（若立项）
- [ ] B2-b 机制评测 + prompt 段 + 文档（若立项）／ B2-x 休眠设施标注（若处置）

---

## 3. B3：死接口处置 + token 预算缺省复盘

### 3.1 B3-1：`/api/usage` 面板（默认按接前端排）

**现状**：路由健在（`src/app/api/usage/route.ts`——读 harness 成本台账 24h 窗口聚合，`enabled:false` 分支完备）但**无前端消费者**（WS-11 设计的设置页面板从未落地）。

**设计**：SettingsModal 引擎设置组增「用量（24h）」分区：
- `GET /api/usage`（无租户维度——`authenticate` 匿名桩现状，anon 固定值；UI 注明「本机统计」）；
- `enabled:false` → 「未启用成本台账（设置 LLM 配额或注入台账后启用）」提示行；
- 启用时展示：请求数 / token 总量 / 成本美元（`sumUsage` 返回形状实施时对齐）；
- 组件落 SettingsModal 引擎设置子目录（chat/engine/ 组件组惯例），命名 `UsagePanel`，纯只读、无轮询（打开设置时取一次）。

### 3.2 B3-2：token 预算缺省复盘

**现状**（modelParams.ts:294-302）：客户端 `budgetTokens` 优先 → env `LLM_TASK_TOKEN_BUDGET` → **缺省 null（不启用）**——三维熔断里唯一缺省关闭的一道；钳 10k–5M。

**设计（缺省开启宽预算）**：
- 缺省值 = `resolveContextWindow(model)`（models 包已有）**× 2**——覆盖多步任务的累积输入（每步 prompt 含历史，累积输入 ≫ 单窗）；
- **实施期口径修正（评审 C1/C4，DEC-1798536845885 回写）**：`resolveContextWindow` 有 `DEFAULT_CONTEXT_WINDOW`（128k）兜底——「窗口未知回落 null 不启用」分支**不可达**，已废弃；catalog 兜底窗口直接参与缺省计算（「熔断全部缺省在位」优先于「未知保守关闭」）。计数为 **per-run 语义**（finishStage 闭包局部，resumable 恢复 run 从 0 重算 = 每次人工续跑获得一份新预算；跨 run「单任务累计」需 taskStore 级状态，登记后续项）——env 手册已按 per-run 口径改写；clientHint 有意不传入（服务端护栏不信任客户端可自抬的窗口声明）；显式 0/负 = 关闭（逃生舱保留）；
- 系数 2× 的依据：单步输入受投影治理压制在窗口内，2× 允许 ≈2 倍窗口的**净累积**输出+工具消耗；过紧会误杀合法长任务（Tier A 轨迹 T2 预算熔断轨迹有现成回归）；
- 决策点：系数定稿（1.5×/2×/3×）——**以 Tier A 全轨迹回归无误伤为验收线**（T2 现断言 400k input 触发 budget_exhausted，缺省开启后该轨迹的预算来源要改为显式注入，测试要同步改）；
- env 文档同步（`LLM_TASK_TOKEN_BUDGET` 缺省值变更——**行为变更**，发布说明标注）。

### 3.3 交付单元

- [ ] B3-1 UsagePanel + enabled:false 态 + i18n
- [ ] B3-2 缺省宽预算 + 系数决策（record_decision）+ Tier A 回归 + env 手册/发布说明

---

## 4. 影响面分析

### 4.1 文件级变更清单

| 项 | 新增 | 修改 | 测试 |
| --- | --- | --- | --- |
| B1 | `evals/tier-b.cases.ts`、`tier-b.real-model.test.ts` | `trajectories.test.ts`（头注释）、`package.json`（2 scripts）、README §评测 | skip 路径绿 + 有 Key 手动跑 |
| B2-A | llm `subagent.ts` | turnAssembly（装配+豁免联动）、platformPrompt（委派段）、handler（中止级联）、finishPipeline（预算累计） | trajectories 新增 4 轨迹 |
| B2-B | — | `pipeline/`、`graph/`、`lifecycle/` 模块头注释 | 零行为变化 |
| B3-1 | chat/engine 组件组新 UsagePanel | SettingsModal、i18n 双语 | 组件渲染测试 |
| B3-2 | — | `modelParams.ts`（缺省逻辑） | Tier A T2 改显式注入 + 新缺省断言 |

### 4.2 行为影响矩阵

| 现状 | 变化后 | 受影响方 |
| --- | --- | --- |
| token 预算缺省不启用 | 缺省 = 窗口×2（catalog 兜底窗口保证永可知）；显式 0 仍可关 | 全部长任务——超宽预算会以 `budget_exhausted` 终态（有 resumable 恢复入口；per-run 计数，恢复 run 重置预算）|
| `/api/usage` 死接口 | 设置页可读 24h 用量 | 本机用户 |
| README 评测节失真 | 主仓双轨描述 | 评测使用者 |
| （B2-A）无委派 | delegate_task 工具（build 档） | 全部应用（工具表增一键） |

### 4.3 兼容性

全部 additive 或缺省变更：B1 纯增（评测文件不进运行时）；B2 两分支均零破坏（工具新增/注释变更）；B3-2 是**行为变更**（缺省值）——env 可回退到现状（显式 0），发布说明必须标注；`package.json` 新增 2 scripts 无消费方破坏面。

### 4.4 既有测试影响

Tier A T2（预算熔断轨迹）需改显式注入预算（缺省开启后原「不配预算即不熔断」前提消失）；`packaging-guards` 不受影响（无 config/seeds 变更）；B3-1 新增组件测试。

---

## 5. 架构影响评估

### 5.1 五条底座原则符合性

| 原则 | 落点 | 符合性 |
| --- | --- | --- |
| 契约先行 | B2-A delegate_task 是平台工具（llm 层 zodTool，无新契约面）；B1 评测文件为纯数据+测试 | ✅ |
| 组合根唯一 | 零新配置面；B3-2 缺省逻辑单点在 modelParams | ✅ |
| 语义声明化 | delegate_task 是机制工具，委派纪律是平台段非应用语义 | ✅ |
| API 薄壳化 | B3-1 只消费既有 `/api/usage`（零路由变更） | ✅ |
| 依赖单向 | B2-A 在 llm 层消费 harness-core 出口（既有合法方向）；B1 评测文件不出包影响 | ✅ |

### 5.2 内核边界

- **K3**：B2-A 若立项，子任务状态随请求创建（同 A1 槽位纪律）；评测脚本（B1）在测试环境不受 K3 约束但也不挂 globalThis；
- **放置判据**：delegate_task 是「单请求轮次编排」语义 → llm；ExecutionBudgetController 消费在 llm 侧调用 harness-core 出口 → 合法方向；B1 evals 在 llm 包内（Tier A 先例）。

### 5.3 对后续演进的铺垫

- B1 Tier B 是**一切 prompt/模型变更的安全网**（v0.7 §0 验收点 5 的落地载体）；审批门行为进问题集后，A1 的语义有真实模型层的回归防线；
- B2-A 若立项：parentRunId 遥测是 trace 关联的第一步；`pipeline/` 转为已消费设施（休眠三件套去一）；
- B3-2 缺省开启后，三维熔断全部缺省在位（多副本部署文档的护栏表不再有「需显式配置」星标）——**语义注记（评审 C4）**：token 预算计数为 per-run，resumable 恢复 run 重置预算（每次人工续跑一份新额度；跨 run 累计需 taskStore 级状态，登记后续项），多副本下计数亦为实例局部。

---

## 6. 风险与回滚

| # | 风险 | 缓解 | 回滚 |
| --- | --- | --- | --- |
| 1 | Tier B 有 Key 误触发烧钱（CI 环境带 OPENAI_API_KEY） | 专用 `LLM_TIER_B_KEY`（不复用通用键）+ describe.skipIf + verify 不含该文件 | 删 env 即永久 skip |
| 2 | Tier B 指标波动大，基线对比噪音 | 指标取结构化维度（非逐字）；人工裁决基线；同模型同温度跑 | 基线重置（人工） |
| 3 | B2-A 子任务预算双计/逃逸 | 预算载体单一（ExecutionBudgetController）+ 父台账扣减断言进机制评测 | delegate_task 下架（工具面装配开关） |
| 4 | B3-2 缺省宽预算误杀/不误杀的边界误判 | 系数决策以 Tier A 全轨迹回归为验收线；窗口未知回落不启用 | env 显式 0 = 关闭（逃生舱保留） |
| 5 | B3-1 usage 面板在无台账环境造成困惑 | enabled:false 提示行明确指引启用方式 | 面板摘除（纯前端） |

## 7. 文档同步义务（发版前 checklist）

- [ ] README §评测体系（B1-a，主仓双轨 + 基线工作流）
- [ ] `docs/guide/environment-variables.md` + en：`LLM_TIER_B_KEY/MODEL/BUDGET`、`LLM_TASK_TOKEN_BUDGET` 缺省值变更（B3-2 **发布说明标注行为变更**）
- [ ] `docs/app-design-patterns.md`：B2-A 若立项增委派模式段（否则 B2-x 的休眠设施声明）
- [ ] `docs/iteration-plan-v0.7.md` §3：完成项标日期
- [ ] 本文档：B2 决策门结论回填（分支落定后）

## 8. 任务票清单

| 票 | 名称 | 前置 | 量 | 独立验收 |
|---|---|---|---|---|
| B1-a | 幽灵引用 + README 评测节修正 | — | 0.25d | 引用清零、README 与实际一致 |
| B1-b | Tier B harness + 问题集 v1（20 条）+ skipIf + 指标落盘 | B1-a | 1d | 无 Key 全绿；有 Key 手动 20 条跑通 |
| B1-c | 基线对比 + eval 脚本 ×2 + 预算中止 + 手册 | B1-b | 0.75d | 二次跑出对比报告 |
| B2-d | 子 agent 决策门（record_decision，证据已采集） | — | 0.5d | 分支落定留痕 |
| B2-a/b | delegate_task 全链 + 4 轨迹（若立项）／ B2-x 休眠设施标注（若处置） | B2-d | 2.5d／0.25d | 递归拒绝/abort 级联/预算扣减／注释与复评期限 |
| B3-1 | usage 面板 + enabled:false 态 + i18n | — | 0.5d | 面板出数或明确未启用提示 |
| B3-2 | 缺省宽预算 + 系数决策 + Tier A 回归 + 手册/发布说明 | — | 0.5d | 轨迹回归全绿 + 决策留痕 |

> 合计约 6.25–8.5 人日（B2 分支口径差异）。建议执行序：B1-a（先行半小时票）→ B1-b/c ∥ B3-1 → B2-d → B3-2 → B2 实施。B3-2 放在 B1 之后（Tier B 可对缺省变更做真实模型复验）。

---

*维护约定：本文是轨道 B 唯一详设事实来源；B2 决策门结论落定后回填 §2（分支与理由）；实施中与本文冲突先改本文再动码。*
