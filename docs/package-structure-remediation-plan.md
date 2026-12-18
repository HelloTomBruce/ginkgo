# 包结构治理整改计划

> 来源：2026-12 对平台包划分的架构评审（「分层骨架合理、无结构性错误」，问题集中在
> 过宽包、app-sdk 单文件与外仓迁移过渡期残留）。
> 本文档是整改的**唯一执行依据**：每项任务自带现状核实结论、实施步骤、验收标准与触发条件。
> 执行原则：不重新划层、不破坏既有依赖方向；L0→L4 单向红线与全部架构守卫测试保持不变。

## 0. 评审结论摘要

| 维度 | 结论 |
|---|---|
| 分层方向（L0 app-sdk → L2 能力 → L3 应用 → L4 宿主） | ✅ 合理，6 条守卫断言固化 |
| 内核切分（harness-core = 基础设施/状态机；llm = 请求级编排） | ✅ 边界真实，判据依赖文档维持 |
| 工具能力包同构形态（sandbox/browser/web/diagram） | ✅ createXTools + health + prompts 聚合恰当 |
| ginkgo-components | ⚠️ 体量过宽（`./server` 子出口为刻意设计，**不是**失控） |
| ginkgo-datasources | ⚠️ 数据面与平台机制（crossSource）/方法论（certified）同居 |
| app-sdk | ⚠️ 包正确，`types.ts` 1033 行单文件应拆 |
| 演进一致性 | ❌ app-analytics 外仓迁移后的文档/脚本残留 |

## 0.1 现状核实记录（2026-12-18 实测，避免计划建立在错误假设上）

1. **components `./server` 出口是刻意设计**：`src/server.ts` 为 isomorphic 纯 zod/lang-core
   实现（无 `"use client"`），RSC 安全；组件 kit 文档必须与组件同包，拆出反而制造两份事实来源。
   → 整改方向从「拆出 serverLibrary」修正为「固化分层规则 + 守卫」（见 P3-④）。
2. **datasources 的 `./crossSource`、`./certified` 子出口已存在**（package.json exports 已登记）；
   但根入口 `src/index.ts` 仍 `export *` 这两个子域（41/42/43/47 行），根入口消费未收敛。
   → 整改方向从「新建子出口」修正为「消费方迁移 + 根出口收敛（协同外仓）」（见 P3-⑤）。
3. **contractAllowlist 过渡行实为两组**：
   - `"ai"`：外仓 app-analytics 已发布产物未内联 ai（M2）；
   - `"ajv"` / `"ajv-formats"`：已发布/种子 app-general 0.4.2 产物仍外部 import（M3 已改内联，等新版产物随 CLI 发版生效）。
   两组各有明确移除条件，均**不可提前删**（见 P1-①）。
4. **宿主 `src/lib` 无看板领域残留**（analytics/design/ppt/video 已迁出外仓 `ginkgo-apps`），
   仅有领域中立的 `extractUiSpec.ts`。
5. **消费面实测**：
   - `crossSource`：宿主路由链（`/api/cross-source` → `@/lib/datasourcesHttp` → `@/lib/datasources` 单例）+ 宿主客户端 `useDatasources.ts` + 外仓 app-analytics dist；
   - `certified`：本仓零消费（仅外仓 dist）。

---

## 第一档（P1）：本周可完成，零风险或纯文件级，可各自独立提交

### P1-① 外仓迁移残留清理 + 文档回潮守卫

**预估**：约 0.5h（清理）+ 0.5h（守卫测试）。

**步骤**：

1. 根 `package.json`：删除 `eval:tier-b` 脚本（`pnpm --filter @ginkgolab/app-analytics` 在本
   workspace 无此包，本地执行必失败）。若评测流程仍需要，在外仓仓库的 scripts 中承载。
2. `README.md` 三处（32 行架构图 / 71 行包表格 / 157 行 methodology 节）：
   - 包表格中 app-analytics 改为外仓链接行，写法对齐 `docs/guide/architecture.md` 已有的
     「已迁出平台仓库」条目；
   - methodology 一节标注：内置方法卡资产随应用外迁，仓库内只保留
     `<存储根>/data/methodology/*.json` 自定义卡通道。
3. `AGENTS.md`（§数据源零硬编码 · 推荐列表条目）：
   `resolvePresetQueries` 描述改为通用契约描述（应用经插槽运行时解析，未声明回落
   `client.presetQueries`），删除「实现在 @ginkgolab/app-analytics/client」的仓内定位表述。
4. `src/lib/apps/contractAllowlist.ts`：**两组过渡行均保留**，仅升级注释为可执行追踪格式：
   ```
   // 过渡期（M2）：外仓 app-analytics 已发布产物未内联 ai。
   // 移除条件：外仓发版内联后删除本行；验收：pnpm verify + 装载外仓 app tarball 冒烟。
   // 过渡期（M3 同款）：seeds 的 app-general 0.4.2 tarball 仍外部 import ajv/ajv-formats。
   // 移除条件：tarball 重建为内联版并随 CLI 版本发布后删两行；验收：pnpm cli:smoke。
   ```
5. **新增文档回潮守卫**（挂在 `src/lib/architecture-guards.test.ts`，与既有六条并列）：
   - 扫描根 `package.json` 的 scripts、`README.md`、`AGENTS.md` 中出现的
     `@ginkgolab/*` 包名；
   - 凡不在 workspace `packages/` 实际目录集合内、且不在 `contractAllowlist` 白名单中的引用
     → 断言失败；
   - 作用：架构守卫防的是代码回潮，本条补齐文档/脚本回潮缺口（外仓迁出类变更的
     残留引用从此在 CI 阶段暴露）。

**验收**：`pnpm lint && pnpm test`；守卫测试在「故意写回一个外仓包名」的反向用例下能失败。

---

### P1-② app-sdk `types.ts`（1033 行）按域拆文件

**预估**：1~2h。**性质**：纯文件级重构，包 exports、类型名、对外导入路径零变化。

**步骤**：

1. 新建 `packages/ginkgo-app-sdk/src/contracts/` 目录，按域迁移（原 `types.ts` 各段落归属）：

   | 新文件 | 内容 |
   |---|---|
   | `contracts/manifest.ts` | `AppManifest` + `AppLifecycleContract` + 安装/健康检查上下文与结果类型 |
   | `contracts/client.ts` | `AppClientContract` + 插槽/多语言/`AppPresetQuery`/交互模式 UI 契约 |
   | `contracts/server.ts` | `AppServerContract` + `AppHttpHandler` + `AppServerContext`/`AppActionContext` |
   | `contracts/workspace.ts` | `AppWorkspaceContext` + `AppWorkspaceMessage` + `SessionContextChannel`/`SessionContextMeta` |
   | `contracts/artifacts.ts` | `AppArtifactItem` + `AppArtifactRefreshVerdict` + 产物协议类型 |
   | `contracts/turn.ts` | `TurnMode` + `AppTaskFinishEvent` + `pendingHumanInput`/HITL 相关 |

2. 原 `src/types.ts` 改为 barrel：仅 `export * from "./contracts/*"`（保留该路径兼容任何
   直接 import types.ts 的内部引用）；`src/index.ts` 不动。
3. 拆分纪律：**不改名、不改任何类型形状、不趁机「顺手优化」**——本任务只做物理归位，
   防止契约语义漂移混进重构。

**验收**：`pnpm verify`（typecheck 是主要安全网）；`git diff` 确认无语义性修改。

---

### P1-③ harness-core / llm 内核切分判据固化

**预估**：0.5h，纯文档。

**步骤**：

1. `packages/ginkgo-harness-core/README.md` 与 `packages/ginkgo-llm/README.md` 首屏各加
   「代码放置判据」一节，两段互相引用：

   > - **harness-core**：跨请求复用的无状态基础设施与状态机（streamHub / costLedger /
   >   taskStore / MCP 管理器 / 韧性 providers）。判据：这段代码的生命周期**长于单次对话
   >   请求**、且不感知「轮次」语义。
   > - **llm**：单请求的轮次编排（turnAssembly / finishPipeline / 上下文治理 / 提示词组装）。
   >   判据：这段逻辑的生命周期是否**等于一次 POST**。
   > - 交叉件归属示例：`zodTool` / `ToolModeCapability` 归 harness-core（sandbox 也消费）；
   >   `platformPrompt` 归 llm（只服务轮次装配）。

2. 在 `AGENTS.md` 平台应用架构一节补一行指向两个 README 的判据（一句话 + 链接），
   保证新会话的 agent 上下文也能拿到判据。

**验收**：无代码变更；两 README 首屏可读性人工确认。

---

## 第二档（P2）：机会性执行（下次功能变更触碰相关文件时一并完成，不单开重构 PR）

### P2-⑦ llm `handler.ts`（844 行）拆薄

**触发条件**：下一次因功能需求修改 `handler.ts` 时顺手执行；**不**为此单开纯重构 PR。

**方案**（目标：handler.ts 收敛为薄编排器 <300 行）：

1. 模型链装配闭包（`buildLanguageModel` + 缓存断点包装 + telemetry hook 接线）
   → 新模块 `src/modelChainRuntime.ts`；
2. streamHub / costLedger / abortSession 等 POST 出口字段挂载
   → 新模块 `src/runtimeExports.ts`（POST 运行时出口的唯一组装点）；
3. `handler.ts` 保留 prep → assemble → streamText → finish 的主链骨架。

**安全网**：现有 `route.test.ts` + llm 包测试，无新增测试要求。

---

## 第三档（P3）：协同外仓 / 发布节奏（先立触发条件与前置动作，不立即动手）

### P3-④ components 包收敛（两步走）

**第一步（本仓内，可与 P1 一并做，约 0.5h）**：

1. `packages/ginkgo-components/README.md` 首屏加分层声明：
   - `./`（根入口）= `"use client"` 渲染面；
   - `./server` = isomorphic zod/lang-core 文档与 DSL 面（RSC 安全）；
   - 服务端代码（看板刷新/模板重绑定/应用 prompt 装配）必须经 `./server` 导入，
     禁止经根入口（根入口在 RSC 上下文退化为客户端引用）。
2. 新增守卫测试：带 `"use client"` 指令的模块**不得** import `./server` 出口内的任何标识
   （防止分层倒灌）。

**第二步（触发条件：出现第二个重型消费方，或外仓应用反馈包体积问题）**：

- `charts/` + `dashboard/` + `spec/` 渲染 kit 拆为 `@ginkgolab/ui-spec`，components 保留
  UI 原语（`ui/*`）与 layout/primitives；
- **注意**：此步改变外仓 `ginkgo-apps` 的依赖面，必须配合一次外仓发版，单仓不可独立完成；
- `serverLibrary` **留在 components**（组件文档与组件同包原则），ui-spec 经
  `@ginkgolab/components/server` 反向消费文档或经参数注入，实施时再定细节。

### P3-⑤ datasources 子域隔离（子出口已有，收敛消费 + 拆包等触发）

**第一步（本仓内，低风险，约 1h）**：

1. 核查本仓经根入口 import `certified` / `crossSource` 符号的消费方
   （已知候选：`src/components/chat/datasources/useDatasources.ts`、`src/lib/datasources.ts`），
   迁移至 `@ginkgolab/datasources/crossSource` / `/certified` 子入口；
2. 数据面类型（`DataSourceDescriptor` / `HealthResult` / `FileSourceManifest` 等）继续走根
   入口，**不**借机大迁移——根入口对数据面类型的收敛不属于本项范围。

**第二步（触发条件：出现只要求数据访问面、不需要方法论/跨源机制的第二个应用）**：

- `certified` 先拆（对本包依赖最浅，且本仓已零消费）→ 独立包或平台级包；
- `crossSource` 视届时消费方决定：留在 datasources（若仅数据场景使用）或升为平台包
  （若出现跨能力包联动）；
- 根入口对两个子域的 `export *` re-export 移除**必须与外仓发版协同**
  （外仓 app-analytics 产物可能仍从根入口导入），参照 P1-① 的过渡行格式在
  index.ts 注释中登记移除条件。

### P3-⑥ 宿主 canonical 单例收敛（双装配路径）

**方向已定**（宿主不注入、应用自持；共享面收敛至 `storagePaths.ts`），本项只做追踪登记：

1. `src/lib/datasources.ts` 的 `__ginkgo_datasources__` 注释升级为与 contractAllowlist
   同格式的过渡追踪项：注明依赖方（外仓 app-analytics 已发布产物）、移除条件
   （外仓内联装配并发版）、验收命令（`pnpm verify` + `pnpm cli:smoke`——隔离 HOME 启动
   能暴露对宿主单例的残留依赖）；
2. 移除时同步删除 `src/lib/datasourcesHttp.ts` 中对该单例的转发（若届时仍存在）。

### M3 触发条件核查与执行 runbook（2026-12-18 增补）

**核查工具**：`pnpm m3:check`（`scripts/m3-trigger-check.mjs`）——扫描 seeds tarball 与
已安装 plugins 产物，实测输出各过渡行「可否移除」判定。判定纪律：
**本地未装外仓 analytics 产物时，「未扫到」不等于「不存在」**，ai 行与 datasources
根出口行的判定会显式标 ⚠️ 无法判定。2026-12-18 基线实测：app-general 0.4.3 tarball
仍外部依赖 ajv/ajv-formats（×10 处 import）→ ajv 行未满足；analytics 产物本地不存在
→ ai 行/根出口行无法判定。

每项移除的精确操作序列（前置 → 动作 → 验收 → 回滚）：

| 项 | 前置（触发条件） | 动作 | 验收 | 回滚 |
|---|---|---|---|---|
| M3-A：`contractAllowlist["ai"]` | 外仓 app-analytics 发版内联 ai，且本机装有该版本 | `pnpm m3:check` 判 ✅ → 删该行 | `pnpm verify` + `pnpm cli:smoke`（隔离 HOME 装该 app 冒烟） | 恢复该行 |
| M3-B：`ajv`/`ajv-formats` 两行 | seeds tarball 重建为内联版并随 CLI 发版 | `pnpm m3:check` 判 ✅ → 删两行 | 同上 | 恢复两行 |
| M3-C：datasources 根出口 re-export | `pnpm m3:check` 判 ✅（analytics 产物全部走子入口） | 删 `index.ts` 的 certified 三行 + crossSource 一行 re-export（`./certified`/`./crossSource` 子出口保留） | `pnpm verify` + `cli:smoke` + 装有 analytics 的环境实测 | 恢复 re-export |
| M3-D：certified 物理拆包 | 触发条件：出现只要数据访问面的第二个应用 | 按 P3-⑤ 第二步（先拆 certified，crossSource 视消费方） | `pnpm verify` + `pkg:smoke` | 删新包恢复子域 |
| M3-E：宿主单例移除（P3-⑥） | 外仓 release note 确认「内联装配」 | 删 `src/lib/datasources.ts` → 核查 `datasourcesHttp.ts` 转发链 | `pnpm verify` + `cli:smoke` + 装有 analytics 环境实测「设置改完应用侧读到新值」 | 恢复单例文件 |

执行纪律不变：**任一前置不满足即不动手**；批量移除时按 A→B→C→E 顺序逐项提交，
每项独立可回滚。

---

## 执行顺序与里程碑

| 顺序 | 任务 | 工作量 | 依赖 | 提交方式 |
|---|---|---|---|---|
| M1 ✅（2026-12-18 已完成，四道门禁全绿） | P1-① 残留清理 + 文档回潮守卫 | ~1h | 无 | 独立 commit |
| M1 ✅ | P1-② app-sdk 拆文件（contracts/ 六域，49 导出与基线一致） | ~1.5h | 无 | 独立 commit |
| M1 ✅ | P1-③ 内核判据文档 | ~0.5h | 无 | 独立 commit（可并入①） |
| M1 ✅ | P3-④ 第一步（README 分层声明 + layering-guard 测试） | ~0.5h | 无 | 独立 commit |
| M2 ✅（2026-12-18 已完成，llm 包 222 用例全过） | P2-⑦ handler 拆薄（迁出 providerMessages / platformInfra / modelChainRuntime / contextProjection / runtimeExports 五模块；流式主体因跨作用域 mutable 状态耦合按「行为零变更」红线保持内联） | ~2h | 触发式 | 随功能 PR |
| M3（协同外仓） | P3-⑤ 第一步 ✅（核查：仓内零根入口消费，移除条件已登记）/ P3-⑥ ✅（单例追踪项已登记）/ 第二步与移除待外仓内联发版 | — | 外仓内联发版 | 移除条件见各节 |

> M1 各项互相独立，合计约 3.5h，可在一个工作日内分四个 commit 完成；每项提交前
> 单独跑 `pnpm verify`。

## 统一验收门禁

- 每项完成后：`pnpm verify`（lint → typecheck → test → build）；
- 涉及 seeds / CLI 的项（P3-⑥ 移除时）：追加 `pnpm cli:smoke`；
- 全部守卫类新增测试必须附带至少一个反向用例（违规形态能被测出失败）。

## 红线与回滚

- 全程不执行 `git commit` / `git push`，各 commit 由维护者确认后自行落库；
- P1 三项均为纯物理归位/文档/脚本清理，出问题直接 revert 单个 commit 即可；
- P3 各项动手前必须先在外仓 issue / 本文档勾选触发条件成立，禁止「顺手提前做」。
