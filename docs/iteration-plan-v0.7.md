# 迭代计划（v0.7）：安全闭环 + 沉没资产激活 + 生态地基

> **定位**：本文是下期迭代的**调度层**——范围、优先级、排期、验收、回滚。来源是 2026-12-29 的「agent 原生应用开发」全仓评测（4 路并行代码审查 + 文档交叉验证，结论已归档）；S1/S2 沙箱与 SSRF 加固见 [security-p0-plan.md](security-p0-plan.md)（已落地，不重复）；v0.5 反向清单在 [iteration-plan-v0.5.md](iteration-plan-v0.5.md) §6（继续有效）。
>
> 版本说明：v0.7 是下个 minor 周期的**代称**，实际版本号以发布节奏为准（`pnpm pkg:bump`，tag 驱动）。读者是本仓库开发者，中文单份。
>
> **可拆分约定**：本文每个工作项都给出「交付单元」（独立提交、独立验收的最小切片），§10 有任务票清单总表——拆任务时按票切，不要按工作项整块切。

## 0. 迭代目标

一句话：**把「有宣言无执法」的安全面闭环，把「已建成零消费」的设施接线，把「生态扩张的前置地基」打好**——三轨道全部走「契约先行 + 负向测试锁定」通道。

可量化验收（迭代完成的定义）：

1. `pnpm verify` 全绿 + 本文各工作项验收点全过；
2. 工具面审批的**服务端阻断语义**有机制评测锁定（挂起→批准→重发成功；拒绝→结构化回传；求值异常 fail-closed 挂起而非放行）；
3. MCP stdio 子进程环境只含白名单键 + 配置显式项（负向测试：宿主专属变量不得出现在子进程 env）；
4. 未声明 `mcp.tools` 权限的应用，其轮次零 MCP 工具挂载（剥离负测进 CI）；
5. Tier B 真实模型评测可跑（无 Key 自动 skip），`trajectories.test.ts` 幽灵引用清零，README 评测体系节与实际一致；
6. 新权限词汇 `mcp.tools` 三投影同步（app-sdk → CLI `capabilities` → 接入指南双语）；
7. 守卫/机制评测净增 ≥4 条且全部登记 `guards-manifest`。

## 1. 范围总览

三轨道可并行推进；轨道 A 是安全闭环（P0 全部必做），轨道 B 是资产激活（含两个决策门），轨道 C 是生态地基（C5 只出 RFC 不实施）。

### 轨道 A：安全闭环（评测 P0 缺口）✅ 已完成（2026-12-29；详设与实施记录见 [security-track-a-plan.md](security-track-a-plan.md)，任务板 TASK-153~164）

| 项 | 名称 | 来源 | 档位 | 硬依赖 | 预估 |
|---|---|---|---|---|---|
| A1 | 工具面服务端审批门（前置阻断）✅ | 评测 P0-1 | P0 | 无 | 3–4d |
| A2 | MCP stdio env 白名单（凭据收口已存在，范围收窄）✅ | 评测 P0-2 | P0 | 无 | 0.75d |
| A3 | MCP 工具挂载纳入权限门禁（新词汇 `mcp.tools`）✅ | 评测 P0-3 | P0 | 权限词汇三投影 | 1.5d |
| A4 | fail-open 收口三件套（审批求值/edit_file/危险命令）✅ | 评测 P1-8 | P1' | A1（工具面部分联动） | 1d |
| A5 | 旗舰应用 default-deny 演练（app-general 补 toolPermissions）✅ | 评测 P0-3 附带 | P1' | A3 | 0.5–1d |

### 轨道 B：沉没资产激活

| 项 | 名称 | 来源 | 档位 | 硬依赖 | 预估 |
|---|---|---|---|---|---|
| B1 | 评测体系修复与重建（Tier B 回归主仓 + 幽灵引用清零） | 评测 P1-5 | P1 | 无 | 2d |
| B2 | 子 agent 最小接缝 `delegate_task`（决策门 + 实施） | 评测 P1-4 | P1 | pipeline 预算接缝；**决策门先行** | 3d |
| B3 | 死接口处置 + token 预算缺省复盘 | 评测 P2-12 | P2' | 无（含决策点） | 0.5–1d |

### 轨道 C：生态地基 ✅ 已完成（2026-12-30；详设与实施记录见 [track-c-plan.md](track-c-plan.md)，C5 评审会待人工）

| 项 | 名称 | 来源 | 档位 | 硬依赖 | 预估 |
|---|---|---|---|---|---|
| C1 | defineApp 工具类型推导（默认 zod 路径，类型先行）✅ | 评测 P1-7 | P1 | 无 | 2d |
| C2 | 外仓自足接入指南 + UiSpec 最小示例 ✅ | 评测 P2-9 | P1 | 无 | 2d |
| C3 | dev 期静默降级告警（IIFE 导出面运行时校验）✅ | 评测 P2-10 | P2' | 无 | 1d |
| C4 | 测试桩扩容（app-sdk/testing 门禁语义模拟）✅ | 评测 P2-11 | P2' | 无 | 1.5d |
| C5 | ginkgo-memory RFC（只设计，不实施）✅（评审会待人工） | roadmap §1① | P2' | 无 | 1d |

缺口来源对照：评测报告编号 P0-1~3（安全三旁路）、P1-4~8（结构性缺位）、P2-9~12（体验打磨）。评测报告不落 docs（对话归档 + 记忆库），本文是其后唯一调度事实来源。

---

## 2. 轨道 A 详细设计

### 2.1 A1：工具面服务端审批门（前置阻断）

**问题（评测 P0-1，已第一手复核）**：`matchesApprovalRule` 目前只在客户端 `ToolInvocationCard.tsx:165` 用于渲染审批卡；点「批准」走 `onRendererAction({prompt})` 提示词回路——**工具已在服务端流式执行完毕**，审批是事后追认。`executionGate` 的 `approval-required` fail-closed 硬门只辖 action/HTTP 面。

**设计**：新服务端拦截器 `approvalGateInterceptor`，插入工具切面链（`toolCapability.ts:115-121`，现序 telemetry→readonly→safeExecution→timeout）：

```text
telemetry → readonly → 【approval（新）】 → safeExecution → timeout
```

插在 readonly 之后：plan 档已被 readonly 拦掉的 mutating 工具无需审批（只审批「即将真执行」的调用）。

**命中行为（挂起协议，复用 HITL 既有机械）**：

1. 求值命中规则 → **不执行** `origExecute`；
2. 挂起态持久化：`sessions.updateContext(id, { pendingToolApproval: { id, toolName, args, ruleId, askedAt, status: "pending" } })`（循 `hitl.ts` 的 `pendingHumanInput` 先例）；
3. 时间线下发 data part `tool_approval_requested`（宿主渲染**前置审批卡**）；
4. 调 `onSuspended()` 走独立 suspendAbort 通道正常暂停（`hitl.ts` 已验证的语义：不复用用户停止/预算通道）。

**恢复（下一 run）**：

- `turnAssembly` 发现 `pendingToolApproval` → 注入系统段（`platformPrompt.ts` 新段 `pendingToolApprovalSection`）：approved = 「用户已批准，请重新发起该调用」（同参放行一次：以 `toolName + sha256(规范化 args)` 为单 run 白名单，审批拦截器见白名单即放行并即焚）；rejected = 结构化拒绝（含用户反馈文本），模型据此改道或如实收尾。
- `deadlockGuard` 对挂起期间的同参尝试**不计失败**（挂起不是失败——否则批准后重发会被死锁熔断拦截）。

**裁决通道（v1）**：对话驱动——审批卡点击 → 结构化消息元数据（非自由文本 prompt）随 `/api/analyze` 上行 → `turnAssembly` 匹配 `pendingToolApproval` 落裁决。**开放决策点（实施首日定）**：「模型重发」vs「服务端重放」——v1 选模型重发（零新流生命周期代码，复用现有恢复机械），若机制评测暴露重发漂移再升级服务端重放；决策留痕进 `record_decision`。

**env 逃生舱**：`LLM_TOOL_APPROVAL = enforce（缺省）| off`（本地开发摩擦开关；`envLoader.ts` 登记 + 文档同步）。规则求值异常 = **fail-closed 挂起**（与 A4 联动）。

**不做**：审批规则的 UI 编辑器、审批工单持久化队列、多级审批。

**交付单元**（可独立提交）：
- [ ] A1-a 求值复用：`matchesApprovalRule` 从宿主 lib 抽到同构共享位，grants + 规则随 handler deps 注入
- [ ] A1-b 拦截器 + 挂起协议 + 恢复系统段（服务端全链）
- [ ] A1-c 客户端前置审批卡（与服务端挂起卡区分；历史工具展示卡降级为「已执行」提示）
- [ ] A1-d 机制评测三轨迹（trajectories.test.ts 扩展）+ env 逃生舱 + 文档

**验收**：验收点 2（§0）；负向：规则 argsMatch 求值抛错 → 挂起（非放行）；审批白名单单 run 有效（第二次同参调用重新求值）；plan 档 readonly 已拦工具不产生审批卡。

### 2.2 A2：MCP stdio env 白名单（详设修正：headers 秘密拆分已存在，见 [security-track-a-plan.md](security-track-a-plan.md) §2）

**问题（评测 P0-2，已复核）**：`transports.ts:25-30` 遍历 `Object.entries(process.env)` 全量塞给 `StdioClientTransport`——宿主 API Key 进模型可配置的子进程环境，与沙箱 `SAFE_ENV_KEYS`（`sandbox/tools.ts:76`）白名单哲学矛盾。HTTP 传输鉴权仅裸 headers 明文。

**设计**：

- 白名单常量落 harness-core 的 mcp 子出口（新文件 `envWhitelist.ts`）（**归属判据**：harness-core 是 L1 底座、sandbox 是 L2 能力，方向不允许 harness-core→sandbox；sandbox 侧收敛为后续项不阻塞本迭代）。基线键集 = 让 node/npx/python 可运行的最小集（PATH/HOME/LANG:LC_*/TZ/TERM/TMPDIR/USER/SHELL 等，实施时按 `cli:smoke` 的 MCP 冒烟定稿）。
- `mergedEnv = (白名单 ∩ process.env) + config.env 显式项`（显式项最高优先级，用户为特定 server 补 `PYTHONPATH` 等走 `mcp-servers.json` 的 `env` 字段）。
- 连接失败遥测带**缺失变量清单**（`MCP_SERVER_LOAD_FAILED.detail`），用户可诊断。
- 应急回退：`GINKGO_MCP_ENV_PASSTHROUGH=1`（高危开关，缺省关，语义对齐 `GINKGO_DEV_APPS` 类开关：显式开启才降级）。
- HTTP 凭据收口**已实现无需重做**：`mcpStore.ts` 的 `splitServerSecrets`/`hydrateServer` 已把 headers 拆进 `secrets/mcp/<id>.json`（0600）、config 只留 `secretRef`（详设证据包修正，2026-12-29）。

**不做**：MCP server 端暴露（宿主工具→MCP）、OAuth 握手、env 加密。

**交付单元**：
- [ ] A2-a envWhitelist + transports 收口 + 负向测试（宿主专属变量不出现）
- [ ] A2-b 应急开关 + 遥测诊断 + `mcp-servers.json` env 补法文档（mcp-servers.json 不进 seeds，无重投影义务）

**验收**：验收点 3（§0）；`cli:smoke` MCP 冒烟仍绿；负向：白名单外宿主变量（如任一 `*_API_KEY`）不出现在子进程 env。

### 2.3 A3：MCP 工具挂载纳入权限门禁（新词汇 `mcp.tools`）

**问题（评测 P0-3，已复核）**：`turnAssembly.ts:100-151` 以「平台级数据面」挂载 MCP 工具，不经过 `gateAppTools`——任何应用轮次拿到全部已启用 MCP 工具；`mcp.access` 只辖 `ctx.mcp` 只读目录，判定面不重合。

**已有防线澄清（不重复实施）**：MCP `instructions` 已按不可信数据框定 + 双层截断（`platformPrompt.ts:159-183`，2000/8000 上限）——**无需另做**，本项只收口工具挂载面。

**设计**：

- 新权限词汇 `AppPermission` 枚举 `mcp.tools`（`manifest.ts` + `capabilityCatalog` + CLI + 接入指南双语四同步，循 `app.storage` 先例）。
- 语义：**声明 `mcp.tools` 的应用，其轮次才挂载已启用 MCP 工具**；未声明 = 工具与 MCP 源摘要段一并缺席（default deny 与 toolPermissions 同哲学）。`ctx.mcp` 只读目录继续由 `mcp.access` 辖（两词汇分工：目录发现 vs 工具面消费）。
- 执法点：`turnAssembly` 挂载前查当前 appId 的 grants（复用 TASK-116 权限解析链：apps-state 权威字段 + trustClass 通道豁免——platform-seed 应用随通道豁免，仍需 A5 补映射演练）。
- 客户端源选择域语义不变（缺省全量/`[]` 显式清空/非空过滤），只叠加「应用已声明」前置条件。

**不做**：源级/字段级数据面脱敏（roadmap P2 权限模型 v2）、MCP 写类四级风险分级（roadmap §5.4，随权限 v2）。

**交付单元**：
- [ ] A3-a 词汇 + 目录三投影 + grants 传递到 turnAssembly + 剥离负测
- [ ] A3-b 接入指南双语 + `ginkgo capabilities` 快照更新（packaging-guards 联动）

**验收**：验收点 4、6（§0）。

### 2.4 A4：fail-open 收口三件套

**问题（评测 P1-8）**：① `approvalRules.ts:21-28` 求值异常一律放行仅告警（fail-open）；② `edit_file` 非唯一匹配静默替换首个（description 已承诺唯一性）；③ bash 危险命令仅 6 条正则（`rm -rf .` 相对路径 / `curl | sh` / `find / -delete` 放行）且 `timeoutMs` 无上限。

**设计**（三件互相独立，可拆三个小票）：

1. **审批求值 fail-closed**：action/HTTP 面求值异常 → `approval-required` 拒绝 + 遥测（对齐 executionGate 纪律）；工具面由 A1 拦截器天然覆盖（异常 → 挂起）。
2. **edit_file 唯一性校验**：`includes` 命中 >1 → 拒绝执行并回传命中数与首行号（Actionable Error 形态），description 承诺与代码一致。
3. **bash 拦截扩容 + 上限钳制**：正则扩容（相对路径递归删除、管道执行远端脚本、批量 find 删除、磁盘级写）+ `timeoutMs` 钳到沙箱全局上限；工具描述文案如实化（词法拦截定位 UX 层，不宣称「安全策略拦截」）。

**验收**：各一件负向测试；文案与实际行为一致性人工走查。

### 2.5 A5：旗舰应用 default-deny 演练

**问题（评测 P0-3 附带）**：app-general 未声明任何 `toolPermissions`，靠 platform-seed 豁免——strict default-deny 从未在旗舰应用演练。

**设计**：`packages/apps/app-general` 补全 `manifest.permissions` 与 `server.toolPermissions` 全量映射（`getGeneralTools` 产出的每个工具 → 权限词汇；与 A3 的 `mcp.tools` 声明合并提交）。platform-seed 豁免通道保留（种子安装免握手语义不变），但映射齐备后豁免只影响安装面、不影响工具面判定。

**验收**：gateAppTools 对 general 的剥离负测（人为移除一条映射 → 该工具被剥 + 遥测）；`pnpm verify` + dev/install 双形态冒烟。

---

## 3. 轨道 B 详细设计

### 3.1 B1：评测体系修复与重建

**问题（评测 P1-5，已复核）**：`trajectories.test.ts:9` 注释指向不存在的 `tier-b.real-model.test.ts`（analytics 迁出时删除，eval workflow 12-29 才清）；README §评测体系宣称「在外仓工程内执行」但外仓无对应承诺——机制评测（Tier A）已锁，**模型质量评测是空的**。

**设计**：

- **归属决策**：Tier B 回归主仓。理由：问题集绑定**平台机制质量**（工具选择纪律、plan/build 档位遵守、HITL 时机、finish_task 诚实性）而非 analytics 领域任务；主仓 app-general 即被测对象，外仓回归失去载体。
- **文件**：Tier B 落 ginkgo-llm 包 `evals/` 目录、文件名 `tier-b.real-model.test.ts`——真实 Key 才跑（`describe.skipIf`），手动/夜间档；固定问题集 20–30 条（覆盖：只读拦截遵守、危险命令审批触发、长任务预算熔断、多轮投影稳定性、拒绝幻觉完成）。
- **基线管理**：轨迹指标（步数/token/工具序列/终态类型）落 `data/evals/baselines.json`（运行目录，不进 git；基线快照由人工 `pnpm eval:baseline` 生成）；prompt/模型变更前后各跑一次对比。
- **脚本**：`pnpm eval:tier-b`（vitest 过滤；预算 env `LLM_TIER_B_BUDGET` 已不存在——详设修正：需新增 `HARNESS_TIER_B_BUDGET` 登记 envLoader + zod 默认）。
- 文档：`trajectories.test.ts` 头注释改指向真实文件（同目录 Tier B 文件名见上）；README §评测体系改写为主仓 Tier A + Tier B 双轨描述。

**不做**：托管 eval 平台、自动基线仲裁（基线对比人工裁决）、RAG Triad（无 RAG）。

**交付单元**：
- [x] B1-a 幽灵引用修复 + README 评测节改写 ✅（双轨描述在案；trajectories.test.ts 指向真实文件）
- [x] B1-b Tier B 骨架 + 问题集 + skipIf + 基线落盘 ✅（tier-b.cases.ts + real-model 骨架 + eval:tier-b/eval:baseline + LLM_TIER_B_* 环境链）
- [x] B1-c 问题集扩容 + `pnpm eval:tier-b` 脚本 + 文档 ✅（23 条；2026-12-30 增 3 条覆盖技能取用纪律与交互卡时机——skills/InteractionSpec 特性随带还清评测债）

**验收**：验收点 5（§0）；无 Key 环境 `pnpm test` 全绿不飘红。

### 3.2 B2：子 agent 最小接缝 `delegate_task`（决策门先行）

**问题（评测 P1-4）**：全仓无 subagent/委派机制；harness-core 已建成 `graph/StateGraph` + `pipeline/ExecutionBudgetController` + `lifecycle/TaskLifecycleMachine` 三个子出口但**全仓零消费**（能力沉没）。

**决策门（实施前必须过，产出 `record_decision`）**：复核 roadmap §5.3 场景定级四问——当前 plan→execute 两阶段 + 本迭代 A1 审批门是否已覆盖真实场景？触发立项的正例：单循环步数常被 `LLM_BUILD_MAX_STEPS` 钳断的多维度拆解任务真实出现。**任一否 → B2 降级为「休眠设施处置」**（StateGraph/pipeline/lifecycle 标注保留理由 + 复评期限，或直接删除——见 §6）。

**设计（立项时）**：**不做图式编排**（§6 永久反向清单），只做单层委派工具：

```ts
// llm 层新平台工具（zodTool，全档或 build 档装配——实施时按评测定）
delegate_task({
  objective: string,            // 子任务目标（自包含，父上下文不自动带入）
  context?: string,             // 父任务选择性传递的背景
  budget?: { maxSteps?: number, maxMs?: number },  // 从父任务三维配额中扣减
})
```

- 执行：子 `streamText` 实例 + 精简工具面（`tools: "inherit" | "readonly"`，缺省 readonly——子任务只调研不写）；**深度恒为 1**（子任务内再调 delegate_task → 结构化拒绝）。
- 预算：接线 `pipeline/ExecutionBudgetController`（休眠设施中唯一本迭代有真实消费者的）作为子任务预算载体；父任务预算同步扣减，防双计逃逸。
- 遥测：子任务事件带 `parentRunId`，OTel span 挂父 run 树下（补 trace 关联的第一步）。
- 结果：子任务终态以文本摘要回传父循环（无结构化通道——§6 结构化输出另行）。
- 提示词：`platformPrompt` 增委派纪律段（何时委派/如何写 objective/结果整合）。

**交付单元**：
- [ ] B2-d 决策记录（立项 or 处置，二选一落 `record_decision`）
- [ ] B2-a 工具 + 预算接线 + 深度限制（负测：递归委派拒绝）
- [ ] B2-b 机制评测（委派轨迹 + 预算扣减断言）+ prompt 段 + 文档

**验收**：递归委派负测红；父任务 abort 级联取消子任务；预算扣减断言（父任务 token 台账含子任务消耗）。

### 3.3 B3：死接口处置 + token 预算缺省复盘

- **`/api/usage`（死接口，评测独立发现）**：SettingsModal 增「24h 用量」面板消费之（WS-11 本为此设计，数据链路已有；最小表格 + 无租户维度文案注明）。排期紧张时降级为「摘除路由 + 注释留痕触发条件」——二选一，**默认按接前端排**。
- **token 预算熔断缺省（评测 P2-12）**：`taskTokenBudget` 缺省关闭（`finishPipeline.ts:150-153`）→ 复盘为**缺省开启宽预算**（模型上下文窗口 × 系数，`resolveContextWindow` 已有；env 可覆写/关闭）。决策点：宽预算系数定稿（建议 2× 窗口——覆盖多步累积输入；实施时以 Tier A 轨迹回归验证无误伤）。

**交付单元**：各一张小票，各自独立验收。

---

## 4. 轨道 C 详细设计

### 4.1 C1：defineApp 工具类型推导（类型先行，运行时渐进）

**问题（评测 P1-7）**：`defineApp` 恒等函数、`getTools` 返回 `Record<string, unknown>`——契约工程（5/5）与类型安全（2/5）断层。

**设计**（尊重 L0 零运行时依赖红线：app-sdk 不 import harness-core，`zodTool` 实现不上移）：

- app-sdk 新增纯类型 + 恒等运行时 helper：

```ts
// app-sdk（isomorphic，零依赖）
export interface AppToolSpec<I, O> {
  description: string;
  inputSchema: z.ZodType<I> | { type: "jsonSchema"; schema: JSONSchema };
  execute(args: I, ctx: AppToolContext): Promise<O>;
}
export function defineTools<T extends Record<string, AppToolSpec<any, any>>>(t: T): T;
```

- `getTools` 返回类型放宽为兼容形态（`Record<string, AppToolSpec<unknown, unknown>>` 与现状 `unknown` 双兼容一个版本，下版收紧）；
- 模板（app-build `template/`）改用 `defineTools` + zod 输入——新应用开箱即有参数类型提示。

**不做**：运行时 schema 执行上移 L0、泛型请求级推导（AI SDK 类型穿透）。

**交付单元**：类型 + helper + 模板改造 + 「旧应用零破坏」类型兼容测试。

### 4.2 C2：外仓自足接入指南 + UiSpec 最小示例

- **指南可达性**：`app-integration-guide.md` 中指向仓内 RFC-2/remediation-plan 的锚点改为自足描述（一句话背景 + 链接公开文档站）；产出判定：外仓开发者只凭 npm 包 + 文档站能完成接入。
- **UiSpec 最小示例**：`app-build/template/` 增最小 `uiSpecLibrary` 示例（`createLibrary` + Root + 单组件，含 ```ginkgo 围栏产出说明），或 `ginkgo create --with-uispec` opt-in 分支——**实施首日二选一定稿**（倾向模板内示例：零分支复杂度）。

### 4.3 C3：dev 期静默降级告警

`clientRuntimeBridge` 加载 IIFE 后校验导出面：应用声明了 `workspaceMount`/插槽组件但导出面缺失/嵌套 → `console.warn`（dev 构建）+ `dev-status` API 上报（UI 角标）。补齐「dev 反馈环」：静默降级从「读文档才知道」变为「跑起来就看见」。静态档已有 `app verify` source 词表兜底，两者互补。

### 4.4 C4：测试桩扩容（app-sdk/testing）

新增桩：`mockPermissionGate`（default-deny 剥离语义）、`mockApprovalRules`（含 fail-closed 行为）、`mockStorage` / `mockMcpChannel`（S2/S5 句柄语义）。**定位写进 JSDoc**：桩模拟宿主语义供应用单测，不替代 `app verify` 集成验证（执法点在宿主，桩不是执法）。

### 4.5 C5：ginkgo-memory RFC（只设计不实施）

产出 `docs/ginkgo-memory-rfc.md`：契约位（`ctx.memory` 句柄 + 权限词汇草案）、存储布局（`<GINKGO_HOME>/data/memory/`）、召回注入通道（循 `sessions.updateContext` 系统段先例）、与应用自持语义的边界（平台供记忆基建、语义由应用声明）。评审通过后进 v0.8 排期。**不写任何实现代码**。

---

## 5. 里程碑与排期（四周）

| 周 | 主线 | 并行 | 出口物 |
| --- | --- | --- | --- |
| **W1** | A1（最重，先行：a→b→c→d） | A2 ∥ C3、C4 | 审批门服务端全链 + MCP env 白名单 + dev 告警/测试桩 |
| **W2** | A3 + A5（联动：词汇→执法→旗舰映射）+ A4 | C1 | 权限门禁闭环 + fail-closed 收口 + defineTools |
| **W3** | B1（a→b→c）+ B2 决策门与实施 | C2、C5 | Tier B 双轨评测 + delegate_task（或处置决策）+ 指南/UiSpec/memory RFC |
| **W4** | B3 + 全量回归（`pnpm verify` + `cli:assemble` + `cli:smoke` + Tier B 手动跑）→ 文档同步 → `pkg:bump` 0.7.0 → tag 发版 | — | 0.7.0 发布 |

并行度：A/B/C 三轨道几乎无文件交集（A 动 llm 切面与 mcp transports，B 动 evals 与 pipeline 接线，C 动 app-sdk 与模板），可两人并行；关键路径 **W1（A1 决定安全闭环成色）** 与 **W3（B2 决策门）**。

---

## 6. 明确不做（继承 v0.5 §6 + 本轮新增）

| 不做 | 理由 | 重启条件 |
|---|---|---|
| 图式多 agent 编排引擎（LangGraph 式） | 应用交付物自持语义，宿主只留子 agent 工具粒度接缝 | 维持 B2 决策门口径 |
| 自研向量库 / RAG 框架 | 「预付架构税」（roadmap §5.1）；届时经 ginkgo-memory 能力包形态 | 文档语料需求出现 |
| 语义缓存 / 平台级 prompt A/B / 托管 eval 平台 | 与「领域中立宿主」定位冲突 / 单机自托管过度基建 | 不设（定位级反向） |
| MCP OAuth 握手、MCP server 端暴露、句柄级工具合并 | 凭据收口 v1 用 secretRef 足够；合并是 v0.5 已定反向项 | 真实需求评审 |
| MCP 源级/字段级脱敏、写类四级风险分级 | 权限模型 v2 范畴（roadmap P2） | 数据面粒度立项 |
| 审批规则 UI 编辑器、多级审批 | 审批规则是应用声明数据，编辑器是生态阶段功能 | 应用商店阶段 |
| StateGraph / TaskLifecycleMachine 接线 | 本迭代只有 pipeline 预算一个真实消费者；**若 B2 立项后 2 个迭代仍零消费 → 删除** | B2 之外的图式场景出现 |
| 定时/延迟任务（ginkgo-scheduler） | v0.5 已定（平台无调度器） | 看板订阅需求出现 |
| 配额硬预留+结算 | 部署化前置项（roadmap §0） | 多租户立项 |
| 语音多模态 | 全 roadmap 未规划，无触发 | 真实产品需求 |

---

## 7. 统一验收门禁

- 全程 `pnpm verify` 唯一合并门禁；每交付单元独立提交。
- **负向测试义务**：A1 求值异常 fail-closed、A2 白名单外变量不出现、A3 未声明词汇剥离、A4 三件各一、B2 递归委派拒绝、C3 降级告警触发——全部进 CI。
- 新权限词汇三投影同步 + `cli:assemble` seeds 重投影（packaging-guards 拦漂移）。
- 守卫/机制评测净增 ≥4 条登记 `guards-manifest`（含元守卫自检：审批 fail-open 形状的自检负例）。
- B2 决策、A1 挂起协议选型各留 `record_decision`（rationale 自包含）。
- W4 加跑：`pnpm pkg:verify` + `pnpm pkg:smoke` + Tier B 手动双跑（变更前后基线对比）。

## 8. 风险与回滚

| 风险 | 缓解 | 回滚 |
|---|---|---|
| A1 挂起协议与 AI SDK v5 流生命周期冲突（中途拦截工具执行） | 复用 hitl.ts 已验证的挂起通道；W1 首日 spike 判定三关（pending 结果完整进历史 / suspendAbort 收尾无 STREAM_ERROR / 死锁守卫不计），任一不过走降级方案 B（详设 §7.5 风险 1） | 整项 revert；env `LLM_TOOL_APPROVAL=off` 兜底 |
| A2 白名单破坏现存 MCP server | 遥测缺失清单 + `mcp-servers.json` env 补法文档 + `GINKGO_MCP_ENV_PASSTHROUGH=1` 应急开关 | 开关回退 |
| A3/A5 使存量应用 MCP 工具消失 | app-general 同迭代补声明（联动排期）；外仓应用经升级提示告知新词汇 | 词汇保留，执法点降级为 warn 档一个版本 |
| B2 子任务预算双计/逃逸 | 预算载体单一（ExecutionBudgetController）+ 父任务台账扣减断言 | delegate_task 工具下架（工具面装配开关） |
| token 预算缺省开启误伤长任务 | 系数 2× 窗口 + Tier A 轨迹回归验证 + env 覆写逃生 | 缺省回退关闭 |
| C1 类型收紧破坏外仓应用 | 兼容期双形态（unknown 与 AppToolSpec 并存一个版本） | 收紧推迟下版 |

## 9. 文档同步义务（发版前 checklist）

- [ ] `AGENTS.md`：守卫清单提及新守卫；权限词汇枚举更新
- [ ] `docs/app-integration-guide.md` + en 镜像：`mcp.tools` 词汇、`headersSecretRef`、defineTools 用法、审批前置语义
- [ ] `docs/architecture-map.md`：§3.2（usage 面板）、§5（testing 桩）、§7（契约增量）、§10（守卫清单）、§12（新 env）
- [ ] `docs/guide/environment-variables.md` + en：`LLM_TOOL_APPROVAL`、`GINKGO_MCP_ENV_PASSTHROUGH`
- [ ] `README.md`：§评测体系改写（主仓双轨）、审批卡语义更新
- [ ] `docs/iteration-plan-v0.7.md`：完成项标日期（本文件）
- [ ] `packages/ginkgo-llm/src/evals/trajectories.test.ts` 头注释（幽灵引用清零，B1-a）

## 10. 任务票清单（拆任务按此表，不做整块拆分）

| 票 | 名称 | 前置 | 量 | 独立验收 |
|---|---|---|---|---|
| A1-a | 审批求值同构抽取 + deps 注入 | — | 0.5d | 纯重构零行为变化，既有测试全绿 |
| A1-b | approvalGate 拦截器 + 挂起/恢复全链（含机制 spike 前置） | A1-a | 1.5d | 三轨迹机制评测绿 |
| A1-c | 前置审批卡 + 双语义客户端改造 | A1-b | 1d | 卡片交互走查 + 降级提示 |
| A1-d | env 逃生舱 + 文档 + fail-closed 负测 | A1-c | 0.5d | 验收点 2 全过 |
| A2-a | envWhitelist + transports 收口 + 负测 | — | 0.5d | 白名单外变量不出现 |
| A2-b | 应急开关 + 遥测诊断 + env 补法文档 | A2-a | 0.25d | cli:smoke 绿 + 漂移告警守卫绿 |
| A3-a | `mcp.tools` 词汇 + grants 传递 + 剥离负测 | A2 无依赖，可与 A2 并行 | 1d | 验收点 4 |
| A3-b | 三投影 + 双语文档 | A3-a | 0.5d | 验收点 6 |
| A4-1 | 审批求值 fail-closed（action/HTTP 面） | — | 0.25d | 异常→拒绝负测 |
| A4-2 | edit_file 唯一性校验 | — | 0.25d | 多命中拒绝负测 |
| A4-3 | bash 正则扩容 + timeout 钳制 + 文案如实化 | — | 0.5d | 扩容用例负测 |
| A5 | app-general 全量 toolPermissions + mcp.tools 声明 | A3-a | 0.5d | 剥离负测 + 双形态冒烟 |
| B1-a | 幽灵引用 + README 评测节修正 | — | 0.25d | 引用清零 |
| B1-b | Tier B 骨架 + 问题集 v1 + 基线落盘 | B1-a | 1d | 无 Key 全绿 |
| B1-c | 问题集扩容 + eval 脚本 | B1-b | 0.75d | 20–30 条可跑 |
| B2-d | 子 agent 决策门（record_decision） | — | 0.5d | 决策留痕 |
| B2-a/b | delegate_task + 预算接线 + 评测（若立项） | B2-d | 2.5d | 递归拒绝/abort 级联/预算扣减 |
| B3-1 | usage 面板（或摘除） | — | 0.5d | 面板出数或路由摘除 |
| B3-2 | token 预算缺省复盘 + 实施 | — | 0.5d | 轨迹回归无误伤 |
| C1 | defineTools 类型 + 模板改造 | — | 2d | 模板有类型提示 + 兼容测试 |
| C2-a | 指南自足化改造 | — | 1d | 外仓视角走查通过 |
| C2-b | UiSpec 最小示例 | — | 1d | 模板产出含 UiSpec 示例 |
| C3 | IIFE 导出面 dev 告警 | — | 1d | 降级场景告警触发 |
| C4 | testing 桩扩容 | — | 1.5d | 桩语义单测 |
| C5 | ginkgo-memory RFC | — | 1d | RFC 评审通过进 v0.8 候选 |

> 合计约 19.75 人日（B2 立项口径，A2 收窄后）；B2 处置口径减 2.5d。W4 回归与文档约 1.5d 未计入各票。

---

*维护约定：本文是 v0.7 迭代唯一调度事实来源；执行中与既有详设（security-p0-plan / roadmap）冲突时以后者为准并回改本文；交付单元完成即勾选，里程碑完成后标日期不删条目。*
