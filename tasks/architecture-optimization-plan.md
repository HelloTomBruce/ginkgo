# Ginkgo 架构与业务流程优化方案（v3 恢复版）

> 状态：已定稿并获用户五项决策确认；任务卡 TASK-096–131 已建齐，实施进行中。
> 研究基线：当前 Ginkgo 仓库源码、`AGENTS.md`、`docs/architecture-map.md`、各能力包 README；目标边界按用户确认的「单用户、本地存储」处理。
> 范围：针对前序架构评审中提出的设计摩擦，建立证据、决策、目标形态、迁移顺序、风险和验收标准。不是重写架构，不含多人身份/共享存储目标。
> 版本说明：本文档曾于 2026-12-25 子代理并行期间从磁盘丢失，v3 为 lead 依据定稿内容恢复的重写版；内容与 v2 决策一致，阶段 0 产出已吸收（见 §18）。

## 1. 执行摘要

Ginkgo 的总分层方向合理，不建议合并 LLM 编排与 Harness、不建议把领域 REST 拉回宿主，也不建议削弱架构守卫。本方案的核心判断是：**主要扩展成本来自部分跨层契约只传递声明、未统一执行；同一业务能力存在多个执行路径；副作用治理仅覆盖了部分入口；关键收尾失败没有形成可观察状态。**

### 用户已确认的实施边界（本版生效，不再作为待决项）

1. 部署定位保持**单用户、本地存储**；远程暴露不扩展为本项目默认多用户目标，另按部署安全处理。
2. **未声明权限的第三方旧应用直接 default-deny**：不设 trusted-legacy 运行时豁免，也不做"先告警但继续放行"。工具及受保护能力缺少必需权限声明/授权时拒绝装配或执行。
3. **Plan 模式对 action 与 HTTP 直接收紧**：只允许显式声明且验证为只读/Plan-safe 的入口；未声明、未知或策略解析失败均拒绝。
4. 远端数据库的 Schema Card 默认采用**有界采样画像**；深度/精确画像须显式触发并展示成本。文件源/DuckDB 可采用更积极策略，但仍有资源上限。
5. datasource adapter **独立于通用 app-kit**；app-kit 继续只组合 sandbox/browser/web/diagram，不静态依赖 datasources。

### 推荐能力模块及优先级

1. **跨入口副作用治理（P0）**：先冻结统一策略契约及默认拒绝语义，再完成旧应用/外仓 route/action 清单，按用户决定收紧所有入口。
2. **统一 SQL executor 与 QueryPolicy（P0）**：让 manager、QueryGateway、Schema Card、distinct/sample 走同一受控执行器。
3. **独立 datasource adapter 与会话选择闭环（P1）**：在 datasources L2 提供 adapter；迁移实际数据型应用和测试消费者。
4. **权限声明/授权迁移到 strict default-deny（P1）**：新旧第三方包统一要求显式权限；缺少声明不能在工具面或通道面获得隐式信任。
5. **应用上下文、应用私有会话状态及异步收尾治理（P2）**：逐步命名空间化、版本化，并对关键 hook 失败可见。
6. **Schema profiling 与插件扩展 conformance（P2）**：远端有界画像和可取消 job；补齐应用脚手架与源码/安装双形态验证。

前两项定义公共执行合同；第三、四项消费这些合同；第五项依赖 SDK 接口稳定；第六项使用稳定后的 executor、policy 和 conformance 测试。

## 2. 范围、目标与非目标

> 决策状态：§1 所列五项为用户已确认约束，本文件其他章节不得重新作为开放问题；Phase 0 只验证执行细节与影响清单，不重新裁决方向。

### 2.1 目标

- 单用户、本地存储、单进程是默认支持目标；保留通过显式配置暴露服务的能力，但不为本轮扩展成多租户产品。
- 让「声明的功能」和「运行时实际可见/可执行的能力」一致。
- 同一类 SQL 查询不因调用入口不同而获得不同的默认保护与资源上限。
- 让应用工具、动作 RPC、应用 REST 的副作用策略有明确且可测试的共同模型。
- 新能力能遵循单向依赖、协议先行、宿主薄壳原则，降低接入成本而不破坏插件分发形态。
- 关键异步状态更新失败能够诊断；尽量不让非关键收尾故障拖住流响应。

### 2.2 非目标

- 不迁移到数据库、账号系统、云端服务或多人权限模型。
- 不要求 Session JSON、Workspace Store 支持共享卷/多副本并发写。
- 不重写 `ginkgo-llm` / `harness-core` 边界，不引入通用 Agent workflow engine。
- 不把所有业务接口收回宿主，也不让能力包互相 import。
- 不把所有应用私有状态强行标准化；仅规定命名空间、大小、生命周期、迁移和所有权的最低规则。

## 3. 研究方法与证据等级

- **源码事实**：由当前仓库路径/代码确认。
- **风险推断**：从多段代码组合推断，需集成测试确认实际运行行为。
- **决策项**：用户已确认的写在 §12；其余为推荐默认。

文档是导航，不取代源码。以下提案先解释可观察摩擦，不把所有摩擦都定性为缺陷。

## 4. 当前结构与职责

| 责任面 | 当前主实现 | 观察到的边界 |
|---|---|---|
| 宿主组合根/UI/API | `src/components/ChatDashboard.tsx`、`src/lib/chat/analyzeRuntime.ts`、`src/app/api/**`、`src/lib/apps/*` | 组合应用注册、服务器端契约、会话/工作区与薄 API |
| 应用协议 | `packages/ginkgo-app-sdk/src/contracts/*` | `AppServerContext` 承载 mode、enabledSources、sessions 等 |
| 应用包 | `packages/apps/*` / 外仓 ginkgo-apps 五应用 | 拥有领域 prompt、应用工具、应用 UI 和业务 API |
| 通用工具装配 | `packages/ginkgo-app-kit/src/index.ts` | 聚合 sandbox/browser/web/diagram，刻意不含 datasources |
| 单请求 LLM 编排 | `packages/ginkgo-llm/src/*` | 准入、模型/工具/prompt、上下文投影、流循环、终态收尾 |
| 跨请求执行底座 | `packages/ginkgo-harness-core/src/*` | 流任务生命周期、共享任务存储、工具切面、预算、MCP、成本台账 |
| 数据源 | `packages/ginkgo-datasources/src/*` | 配置/连接/工具绑定/SQL 保护/缓存/Schema Card/API |
| 本地数据 | `src/lib/{storagePaths,sessionStore,workspaceStore}` + 各包目录 | 统一根、每会话 JSON、本机工作区、插件树和 secrets 分开 |

## 5. 问题目录与目标决策

### O1. `enabledSources` 只被透传，过滤责任落在每个应用

**源码证据**

- UI 持久化当前会话的数据源选择，并把 `sources` 送到 analyze：`src/components/ChatDashboard.tsx`。
- `turnAssembly` 将 `clientSources` 原样写进 `AppResolutionContext.enabledSources`：`packages/ginkgo-llm/src/turnAssembly.ts`。
- `AppServerContext.enabledNodes` 注释说明给 requiresDataTools 应用使用：`packages/ginkgo-app-sdk/src/contracts/server.ts`。
- `DatasourceManager.resolveActive(ids)` 可以筛选已启用源：`packages/ginkgo-datasources/src/manager.ts`。
- `app-kit` 明确 v1 不含 datasources。
- **阶段 0 已核实**：外仓 analytics 消费语义正确（`buildTools.ts:22-23` 三态、`buildSystemPrompt.ts:79-82` prompt 同源）；`insightRoutes.ts:54` 直连 `resolveActive(undefined)` 是筛选边界外的已知例外；其余应用未消费数据源（general 无数据源装配）。

**已确认目标决策：datasource adapter 独立于 app-kit。**

- app-sdk 新增可选 datasource capability contract / `ctx.datasources`，只定义协议，不引入 manager 运行时实现。
- adapter 归属 `@ginkgolab/datasources`，优先作为该包子出口实现；仅在依赖闭包、发布体积或 server/client 分面证明子出口不合适时，才另拆 `datasource-kit` 包。无论哪种，`app-kit` 不加 datasource peer/import/聚合职责，禁止 app-kit↔datasources 依赖环。
- 在 datasources 提供唯一 `resolveSessionSources(selection)` 语义：`undefined`=遵循应用默认（首版全部已启用源）；`[]`=用户明确无源；非空=仅返回已配置、enabled、被选中的源；未知/停用 ID 产生诊断。
- 提供 `composeDatasourceTools({manager, selection, queryPolicy, appId, sessionId})` 应用适配函数（含 diagnostics）；**不泄露 raw manager 形状**；`activeSources` 与 `enabledSources` 同源且与 MCP 分型；datasources L2 不依赖宿主实现。
- 单进程 manager 所有权：宿主 canonical singleton 与应用自建 manager 的关系已核实（阶段 0 结论见阶段 0 报告），如双实例并存需共享运行时 provider 接线。
- 应用保留领域 prompt/schema semantics；必须依据实际 adapter 返回的可用工具和已筛选源生成 prompt。

**验收**：默认/空/单源/多个源/未知/停用源单测；代表性数据型应用 E2E；package dependency graph 验证 app-kit 无 datasources import、无循环；源码和安装态包消费测试都通过。

### O2. SQL 执行策略分散在管线、工具绑定、Gateway、方言和 Schema Card

**源码证据**（阶段 0 矩阵已确认）

- manager 工具绑定与 QueryGateway 均先走 `executeSqlWithGuards`（词法→缓存→EXPLAIN→执行→回写），随后经 `conn.callTool("execute_sql")` 落到 `dbTools` 的 `dialect.readOnlyQuery`——两段式链，非绕过。
- **schema card probe 与 distinctValues 绕过共享管线**，仅靠方言层 guard + 引擎只读（无缓存/无 EXPLAIN）——阶段 0 矩阵确认。
- 行控三层语义各异：LIMIT 200 追加式（已有大 LIMIT 不收紧）、显式 LIMIT（样本 3/distinct 201）、ai.ts 32KB 信封（模型上下文保护）。
- EXPLAIN 降级 fail-open；方言只读五套机制（pg/mysql/sqlite/clickhouse/duckdb）；超时/取消全景缺失（无用户可发起 cancel；sqlite 无超时；MariaDB 变量失配）。

**推荐决策（v2：吸收独立评审后细化）**

- 定义 L2 单一执行接口 `ReadOnlyQueryExecutor.execute({sourceId, sql, params, purpose, policy, signal})`；任何入口不得直接 `conn.callTool("execute_sql")`。
- 定义 `purpose` 枚举（agent-query / gateway-query / schema-profile / sample / distinct）与 `QueryPolicy`（read-only、statement timeout、EXPLAIN policy、maxRows、result bytes、cancel、缓存语义）。
- **双层职责 exactly-once**：executor 负责公共编排一次；方言执行器负责 SQL 归一/只读事务/DB 超时/driver 取消；契约 RFC 用 sequence diagram 写明五条调用链边界。
- **rows 上限语义**显式定性（追加式 vs 强制式，强制式需按方言处理包裹合法性）。
- **缓存进 executor 契约**：复用 manager 同一 cache 实例、policy revision 进 key、skipCache/TTL 属 server-side policy、字节维度预算、失效时机与配置单 owner。
- **取消与事务清理一等语义**：per-dialect `supportsAbort` 登记、取消后连接处置、迟到查询处理、EXPLAIN 受 deadline。
- **结果字节预算分层命名**：driverFetchLimit / maxSerializedResultBytes / AI adapter 32KB 三层分开。
- **调用者能力分级**：模型 args 白名单仅 sql/params；trusted policy override 用 typed 对象；bypassExplain 等按 purpose 授权留遥测。
- **EXPLAIN 是估算预算不是硬扫描保证**：按方言登记 precision/support；fail-open 带 degraded 标记。

**验收**：每方言对写入拒绝、行数收紧、超时、取消、字节上限、EXPLAIN 降级统一 conformance；五条调用链同一执行器验证；SQLite/DuckDB CI 自动跑，MySQL/PG/CH 容器或发布前矩阵。

### O3. 权限/模式/审批只在部分执行通道生效

**源码证据**（阶段 0 矩阵已确认）

- `filterToolsByPermission` 对未声明 `manifest.permissions` 的应用整体放行（`app-sdk/src/permissions.ts:53-56`）；现网全部应用（含 app-general）未声明——default-deny 机械对现网是 no-op。
- Plan 模式第二道防线靠名字启发式兜底（`toolCapability.ts:32-44,62-65`）；MCP 工具几乎无 mutating 声明。
- action RPC ctx 不含 mode（`action/route.ts:95-100`，基线测试锁定）；catch-all scope 是死预留位（契约注释自证，基线测试锁定）。
- artifact refresh 入口不存在（契约声明但全仓零调用点——接线时可直接带 O3 语义出生）。
- 审批是渲染层提示非服务端闸（`ToolInvocationCard.tsx:163-202`）；condition 函数安装/投影形态丢失。
- 四通道信任梯度：dev workspace > dev-link（无握手仅告警，**实现允许覆盖种子 id，与头注释自相矛盾——G10 须先定案**）> npm 安装（三重门+五段握手）> seed（sha256+跳过握手）。

**已确认目标决策**

- 对所有第三方应用（含旧版未声明 `manifest.permissions` 的已安装包）直接 default-deny；不得按包版本或字段缺省自动赋予 trusted-legacy。
- 平台种子/dev workspace/dev-link 凭平台信任来源豁免（显式 trust class，不由字段缺省推断）。
- Plan 下 action/HTTP 直接收紧：只允许显式声明且验证只读/Plan-safe 的入口；未声明/未知/解析失败一律拒绝，无兼容放行期。
- Build 仍须遵循权限与审批；`confirm:true` 是交互语义不是授权凭据，需批准的操作用宿主可验证的一次性会话绑定 approval grant。

**推荐实现形态**

- JSON 纯数据 `ExecutionPolicy`（requiredPermissions/modeScopes/sideEffect/approvalRuleId/资源约束），优先级 deny > missing/invalid > explicit > platform trust default。
- app-sdk 为 tool/action/http/artifact 统一提供执行面描述；L0 只定义类型与纯规则，L4 宿主解析授权状态并执行统一 evaluator。
- `AppHttpHandler.scope` 落为有效字段；action 定义 actionName→policy；Action context 增加服务端解析的 mode/principal/授权结果。
- 安装/升级 handshake：未声明权限的旧包按空权限处理；展示缺失权限与受影响能力；拒绝自动全权授权。grants 状态模型：apps-state 显式 `grantedPermissions`（运行时权威，与 audit-only `permissions` 快照分离）；更新握手覆盖增/删/移除声明/旧状态缺失四情形；按应用回滚=包版本+grants snapshot 成对恢复。
- approval DSL 纯 JSON 三形态一致；无效 pattern 安装期拒绝不降级。
- Phase 0 剥离面清单为迁移基线（已产出，见 `tasks/phase0/T0.5-*`）。

**验收**：未声明权限第三方包在三形态全剥离；Plan 下 action/HTTP 默认拒绝、显式只读放行；Build 按 grants 与审批放行；拒绝带结构化 reason 审计；源码/安装态策略一致。

### O4. 应用接入契约较宽泛，服务端请求/能力上下文有字段冗余

**推荐决策**：拆 typed sub-context（request/capabilities/conversation/observability）而非继续平铺；请求字段与平台权威状态区分（selection=偏好，active=服务端验证后）；每契约字段加机器可读 metadata；生命周期契约按扩展面拆子接口。

### O5. 应用状态、会话状态和宿主上下文的所有权不够清楚

**推荐决策**：Session record 分 `context.host` 与 `context.apps[appId]`；SDK 提供类型化通道 + schemaVersion + 迁移 hook；任务收尾拆 `beforeTerminal`/`afterTerminal` result contract，默认不阻塞流但失败可观测。

### O6. 流程时序、准入、LLM 工具循环和 Harness 状态机概念并列

**推荐决策**：写清唯一 Task lifecycle 时序契约与配置来源表；抽象共同 `TaskBudgetPolicy` 与终态事件 schema；区分 task token ceiling / tenant rolling quota（软上限）/ concurrency admission。

### O7. Schema Card 画像可能随源规模快速放大

**推荐决策（统计语义先行）**

- 三档：metadata-only 默认 / bounded profile 可选 / deep profile 显式触发；**限制取回行数 ≠ 限制扫描**（COUNT(*)/COUNT(DISTINCT)/GROUP BY 可能全表扫描）。
- 逐字段 exact/estimated/unknown 口径 + 采样算法声明；样本推断不得进 prompt 当全量事实。
- `SchemaProbe` 随 executor 演进带 purpose/policy/AbortSignal；扫描侧上限（wall-clock/表数/列数/查询数/并发）。
- 刷新 job：同源串行单飞+取代 pending；源变更旧 job 作废；不跨重启恢复；`profileMode/sampledRows/limits/generatedAt/sourceFingerprint/stale` 元数据；schemaVersion 兼容旧卡；allTables 目录保全；per-table failure/coverage 保留。
- 本地 DuckDB 小文件保留快速画像默认，远端/本地按 datasource kind 与连接配置判定。

### O8. 插件安装事务可靠，但扩展发布/运行形态复杂

**推荐决策**：`ginkgo create` 双面模板；`ginkgo app verify` conformance（源码/build/IIFE/契约/permissions 纯数据/tarball 临时安装/端到端）；capability negotiation 替代散落版本字符串；高频不变量写进 contract test。

### O9. 权限声明缺省与"受信"含义耦合

已由 O3 strict default-deny 决策覆盖：信任豁免只来自平台种子清单/dev 通道等可证明来源；安装期完整访问确认只产生显式 grants snapshot。

### O10. 没有单一可机器消费的"当前能力有效状态"模型

**建议**：只读 `ResolvedAppCapabilities` 投影（declared/granted/available/tools/degraded 分字段命名），由应用加载/工具装配得出；与 O1/O3/O4 有依赖，作为收口能力。

## 6. 目标架构建议（小步演进）

```text
客户端
  └─ App UI / Session UX
        │ 明确 selection、mode、typed action
        ▼
宿主 L4
  ├─ 组合根：应用注册、工作区/会话解析、权限/模式/审批策略
  ├─ 薄 API 网关：sessions / workspace / apps / datasources
  └─ 对话运行编排调用
        ▼
L1 ginkgo-llm
  ├─ normalize request → admission/reconnect
  ├─ app context adapter
  ├─ tools + prompt resolve
  ├─ context projection → model/tool loop
  └─ finish result + lifecycle event
        ├─────────────┐
        ▼             ▼
L3 App modules     L2 capabilities
  ├─ domain rules    ├─ app-kit capability composition (generic)
  ├─ tool policy     ├─ datasources unified executor/profiler
  ├─ app state       └─ sandbox/browser/web/diagram
  └─ app APIs
        │
        ▼
L0 app-sdk: typed context, route/tool policy, lifecycle/state contracts
```

设计原则：**不让宿主知道领域、不让应用重复实现平台共性、不让同一执行行为依入口换规则。**

## 7. 分阶段优化路线

### Phase 0：契约与基线（先做，禁止先重构）——已执行中

1. 盘点实际已安装/支持的应用版本，特别确认外仓 analytics 的 enabledSources、datasource executor、approval/action/httpHandlers 实现。
2. 建立当前行为矩阵（machine-readable，四通道分列信任来源）。
3. **Default-deny 迁移预览**：剥离面清单（已产出 `tasks/phase0/T0.5-*`）。
4. characterization tests：锁定当前行为作为对照基线，**不得把旧默认固化为目标期望**。
5. 冻结跨阶段共享契约的最小 RFC：`DatasourceSelection`、`QueryPolicy/ReadOnlyQueryExecutor`、工具 descriptor、`ExecutionPolicy` 骨架。

**Gate 0**：每个优化问题有路径/行为证据、当前消费者、预期行为和回归测试计划；外仓未核实项标为外部依赖；剥离面清单与契约 RFC 就绪。

### Phase 1：统一 datasource selection 与工具装配（依赖接口冻结 RFC）

1. 落实 `DatasourceSelection` 契约。
2. datasources 子出口提供 `resolveSessionSources` / `composeDatasourceTools`。
3. 数据型应用试点迁移 + E2E（外仓 analytics 已确认消费语义正确，工作量降低）。
4. conformance tests + 依赖环守卫。

**Gate 1**：选中/清空源后工具面、prompt 源摘要、UI 一致；无数据源配置对 general 零变化。

### Phase 2：统一数据库查询执行策略（依赖接口冻结 RFC，可与 Phase 1 并行）

1. 落地 `ReadOnlyQueryExecutor` + `QueryPolicy`（内部分层：policy 解析/驱动执行/缓存/结果限额/EXPLAIN 估算）。
2. manager bindings 与 QueryGateway 迁移；contract test 锁定 bypass/skipCache/TTL 不进模型 schema。
3. Schema Card / distinct / sample 迁移并声明 purpose。
4. 方言 conformance matrix；MySQL 真实驱动 connection pinning 验证通过后方可声明方言一致。
5. rows/scan budget/result bytes/timeout/cancel 分离；与 AI adapter 32KB 信封分工。

**Gate 2**：所有 SQL 路径同一 conformance；每入口报告 policy/purpose/degraded；telemetry 统一字段；预算四作用域。

### Phase 3：多入口副作用策略（依赖 Phase 0；破坏性收紧，无兼容放行期）

1. L0 `ExecutionPolicy` 契约冻结（含 server contract 版本与 clientAbi 责任边界）。
2. grants 状态模型迁移（`grantedPermissions` 运行时权威；四情形更新握手；按应用回滚）。
3. trust class 显式化（四通道信任来源与守卫测试；G10 dev-link 覆盖种子矛盾先定案）。
4. tool 门禁切 strict default-deny（T0.5 剥离清单驱动；degraded 原因透出 UI）。
5. Plan action 策略（服务端权威 mode；actionName→policy；结构化 reason + Build 引导）。
6. Plan HTTP scope 执法（缺省=Plan 拒绝；宿主管理面边界写守卫测试）。
7. approval DSL 纯 JSON 三形态一致；服务端闸升格时「异常不拦截」反转为拦截（G6/G7）。
8. 四通道 × 新旧 ABI 端到端矩阵；发布顺序 SDK → app-build/CLI → 应用包 → 宿主。

**Gate 3**：未声明权限第三方包三形态全剥离；Plan 下未声明 route/action 全拒；Build 按 grants 与审批放行；拒绝有审计；回滚演练通过。

### Phase 4：应用上下文、状态和生命周期收口（依赖 Phase 1/3）

1. typed sub-context 拆分 + deprecated adapter。
2. Session `context.host`/`context.apps[appId]` 命名空间（dry-run/原子迁移/双读单写）。
3. hook outcome telemetry + failure status；criticality 清单（T0.4 产出）驱动 durable 决策。
4. SDK capability catalog / consumer conformance。

**Gate 4**：旧/新上下文映射行为一致；迁移与失败诊断可测。

### Phase 5：Schema Card 与应用者体验（依赖 Phase 2/3）

1. 三档画像 + 统计口径元数据。
2. 可取消 refresh job 状态协议（单用例，不建通用任务平台）。
3. 脚手架双形态示例。
4. `ginkgo app verify` 双形态校验。

**Gate 5**：scaffold→tarball smoke 一次通过；无默认无界画像。

## 8. 依赖关系图

```text
Phase 0 行为基线 + 剥离面清单 + 共享契约冻结 RFC
   ├── Phase 1 datasource selection/adapter（消费冻结契约）────────┐
   ├── Phase 2 SQL executor/policy（冻结契约，可并行）─────────────┤
   └── Phase 3 ExecutionPolicy / grants / 入口收紧（依赖剥离清单）──┤
                                                                  ▼
                                                   Phase 4 context/state/lifecycle
                                                                  ▼
                                                   Phase 5 schema profiling + DX
```

Phase 1、2 在接口冻结 RFC 通过后可并行实现；实际执行器迁移不得先于契约冻结。Phase 3 契约项在 Phase 0 末期先行冻结；Phase 5 依赖 Phase 2 executor 与 Phase 3 evaluator 稳定。

## 9. 关键架构决策（用户已确认方向，实施时按此记录 ADR）

1. **保留 L3/L2/L1/L0 分层**。
2. **datasource adapter 独立于通用 app-kit**（优先 datasources 子出口；禁依赖环）。
3. **权限为 strict default-deny**（第三方含旧包未声明=空 grants；信任豁免只来自可证明的平台信任来源；安装期完整访问确认≠运行时授权）。
4. **执行入口统一策略**（tool/action/http/artifact 均声明 ExecutionPolicy；Plan 未声明拒绝 fail-closed；执法边界限应用域入口）。
5. **SQL 只保留一个真实执行器**。
6. **context 与 app state 按所有权命名空间化**（先兼容迁移再弃用旧键）。
7. **关键 async hook 可观测但不默认阻塞流**（outcome 先落遥测；critical 语义确认后再考虑最小本地可恢复机制）。

## 10. 风险、影响面与回滚

### 10.1 影响面矩阵

| 变更面 | 直接影响模块 | 兼容面 | 主要风险 | 验证/回滚锚点 |
|---|---|---|---|---|
| Session source selection + datasource adapter | app-sdk、ginkgo-llm、datasources、外仓数据型应用、UI | SDK public contract、外仓双形态、enabledSources 历史语义 | UI 显示筛选但工具未过滤；老应用未消费 | contract tests + 双通道 E2E；回退旧 adapter 不回退决策 |
| Query executor / policy | manager bindings、QueryGateway、dbTools、dialects、Schema Card、AI adapter | 查询结果 shape、错误码、五方言驱动行为 | 双重事务/缓存；LIMIT 与扫描混淆；池串线；超时不取消 | conformance matrix + 真实驱动验证；旧入口 facade 调新 executor，禁 raw fallback |
| 权限 default-deny 迁移 | permissions.ts、handshake、appStateStore、packageManager/Updater/seedInstaller、gateAppTools、appContextChannels、应用 manifests | 全部第三方包、apps.json/apps-state、授权记录、seeds、安装 UI | 工具突剥离；完整访问确认误当 grants；升级状态错配 | 迁移审计→确认影响→原子备份→切 gate；affected tools preview；回滚=package+manifest+grant snapshot 一致恢复 |
| Plan action/HTTP 收紧 | AppHttpHandler SDK、catch-all、action route、应用 handlers、UI 调用点 | 第三方路由、双通道、Plan 流程 | 未声明 GET/POST 被拒；mode 可伪造；UI Plan 失效 | 全量清单；服务端权威 mode；入口矩阵 E2E；fail-closed；按包/route 版本回滚 |
| 双通道与 ABI | clientDev/installDev、clientProjection、clientRuntimeMerge、clientEntry IIFE、app-build | clientAbi、platform semver、旧 tarball | UI 展示与 server 决策漂移；旧 ABI | server contract 与 client ABI 分记；四象限验证；旧 ABI 明确拒绝 |
| Session app state / hooks | sessionStore、SDK channel、onTaskFinish、plan/HITL 消费者 | 历史 context keys、会话 JSON | 迁移丢失/碰撞；hook 失败状态落后 | dry-run+备份；双读单写窗口；critical hook 有状态 |
| Schema Card profiling | card builder/store、refresh API/UI | 旧卡内容与缓存 | 采样误当精确；旧卡陈旧；取消竞态 | profile metadata；pending/partial/error；旧 generation 不覆盖 |
| Plugin conformance | create 模板、app-build、pkg smoke、app verify | 第三方 CI、bundledDeps、seeds | 模板与 loader 漂移 | 临时 GINKGO_HOME + tarball 测试；现存插件回归矩阵 |

### 10.2 全局迁移与回滚策略

- **先审计再切换**：阶段 0 machine-readable inventory（已产出 `tasks/phase0/T0.5-*`）。
- **Default-deny 不采用隐式兼容豁免**：第三方未声明=空 grants；完整访问确认只产生显式 grants snapshot；平台种子/dev 通道凭信任来源豁免。
- **恢复路径不是绕过门禁**：升级到声明版本；无法升级则禁用/卸载；无"临时信任旧包"全局开关。
- **升级原子性**：stage → 静态校验 → 计算受影响入口 → 要求授权 → 事务提交（包版本+apps config+grants snapshot+state schema version）；降权/删除采用最小权限，不继承旧 grants。
- **按应用回滚**：包目录+配置+grant snapshot 成对备份恢复；不提供全平台关 gate 总回退；evaluator 缺陷按版本回退解释器但 fail-closed 不放宽。
- **破坏性收紧无灰度**：官方应用先补声明；第三方要求升级包；UI 显示"Plan 拒绝，切换 Build"指引。
- **Session JSON migration**：dry-run、每文件原子写、.bak、失败停在旧版可读形态。

### 10.3 遗留风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 第三方旧包因未声明权限全剥离 | 高 | 剥离清单预览；升级错误可操作；不授隐式 full access |
| Plan 直接拒绝导致旧 UI 报错 | 高 | 全量清点；官方应用同批补 policy；拒绝带结构化 reason；无通用放行开关 |
| SDK contract 双通道影响 | 高 | semver 与 clientAbi 分记；四象限验收 |
| Query executor 双重缓存/事务/限额 | 高 | 单一职责分层；conformance；影子对比 opt-in |
| MySQL 连接行为未证实 | 中高 | 真实 mysql2 集成测试门控验证（TEST_MYSQL_URL） |
| 采样统计口径变化 | 中 | profileMode/sampledRows/limits/generatedAt/sourceFingerprint/stale |
| hook durable 化过度工程 | 中 | 仅 critical 应用最小本地机制 |
| 外仓发布节奏不同步 | 中高 | 最低兼容 app 版本矩阵；版本门拒绝装载+升级指引 |

## 11. 验收基线

- `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build`
- 各能力包 focused tests
- `pnpm pkg:verify`、`pnpm pkg:smoke`（公开契约/出口变更时）
- `pnpm cli:assemble`、`pnpm cli:smoke`（seed/install/runtime 变更时）
- 单用户本地 E2E：选源→提问→工具可见→流式→断线重连→落盘
- App 插件 E2E：dev 源码通道与 tarball 安装通道契约验证

## 12. 决策记录

> D1/D2/D4/D5 已由用户于 2026-12-25 确认；D3 为推荐默认、实施参数待定。

- **D1 已确认**：datasource adapter 独立于 app-kit（优先 datasources 子出口；禁依赖环）。
- **D2 已确认**：Plan 对应用域 action/HTTP 直接收紧；宿主管理面不受会话 Plan 约束。
- **D3 推荐默认**：hook outcome 先可观测，critical 语义按 T0.4 清单确认后再定 durable 范围。
- **D4 已确认**：远端 Schema Card 默认有界采样；COUNT(*)/COUNT(DISTINCT) 归 deep 档。
- **D5 已确认**：单用户本地；远程暴露另案。

## 13. 按阶段的实现任务清单（已建卡：TASK-096–131）

> 本节任务已于 2026-12-25 全部建卡到 workspace task 看板（36 张，runTarget=new，依赖链与编号一一对应：T0.x=096–101、回归 A=102、T1.x=103–106、回归 B1=107、T2.x=108–111、回归 B2=112、T3.x=113–119+120 矩阵、回归 C=121、T4.x=122–125、回归=126、T5.x=127–130、回归 D=131）。实施已启动（多代理并行）。阶段 0 产出：`tasks/phase0/T0.1`（外仓审计）、`T0.2`（SQL 入口矩阵+基线测试+MySQL 门控测试）、`T0.3`（入口矩阵+差距清单+基线测试）、`T0.4`（context/hook 审计）、`T0.5`（剥离面清单 JSON+摘要）。

## 14. 实施纪律

- 阶段 0 先跑，不以架构猜测替代外仓和生产路径证据。
- 公开契约改动先写 RFC/ADR 和迁移矩阵；区分 **platform/SDK semver** 与 **clientAbi**（仅客户端运行时导出形状版本）：server-only 策略变化不 bump clientAbi；发布顺序 SDK → app-build/CLI → 应用包 → 宿主。
- 任务不超过一个垂直切片；依赖 contract → executor/evaluator → app adoption → UI/E2E。
- 每 2–3 任务设验证 gate；主路径有 E2E。
- 不改强守卫迁就实现；守卫冲突先 ADR 再改守卫与文档。
- 未经用户明确指令不 commit/push、不做破坏性迁移。

## 15. 决策状态

### 已确认约束（2026-12-25 用户确认）

1. 单用户、本地存储（D5）。
2. 第三方未声明权限直接 default-deny，含旧已安装包（D2/Phase 3）。
3. Plan 模式直接收紧 action/HTTP（D2）。
4. 远端 Schema Card 默认有界采样（D4）。
5. datasource adapter 独立于 app-kit（D1）。

### 实施期待定参数

- critical hook 清单与 durable 范围（T0.4 驱动）。
- 采样画像口径细节（行数上限、策略、敏感列、UI 文案）。
- 受影响旧包升级节奏（等发版 vs 版本门拒绝）。
- dev-link 新权限模型下的确认 UX。

## 16. 方案结论

推荐把优化目标概括为：**从"架构结构清晰"走向"能力执行端到端一致"**。五项方向性决策已确认；实施以统一策略与执行器为核心——先冻结共享契约，再打通 datasource selection/SQL executor 与 strict default-deny/Plan 收紧，最后改善状态治理和插件体验。不大规模合并包，不把所有业务抽成万能框架。

## 17. 独立评审吸收记录

本方案经三路独立对抗评审修订并全部吸收：执行路线（default-deny 落运行时语义/Plan 可达路径/迁移盘点/回滚）、权限与双通道迁移（grants 权威分离/四通道信任/ABI 治理/发布顺序）、SQL 执行器与 Schema Card（双层 exactly-once/缓存契约/取消一等语义/字节分层/统计语义先行/刷新生命周期）。跨切面：telemetry schema、预算作用域、per-table coverage、缓存污染 conformance、shadow opt-in。query-review 补交结论已并入 O1/O2/O7 与 Gate 2。

## 18. 阶段 0 产出索引（2026-12-25 实施）

| 产出 | 路径 | 状态 |
|---|---|---|
| T0.1 外仓 analytics 审计 | `tasks/phase0/T0.1-external-analytics-audit.md` | 已结卡（TASK-096） |
| T0.2 SQL 入口矩阵 | `tasks/phase0/T0.2-sql-entry-matrix.md` | 已结卡（TASK-097） |
| T0.2 SQL 行为基线测试 | `packages/ginkgo-datasources/src/characterization/sqlBehavior.baseline.test.ts`（24 用例） | 已入库 |
| T0.2 MySQL pinning 门控测试 | `packages/ginkgo-datasources/src/connectors/db/mysqlPinning.integration.test.ts`（TEST_MYSQL_URL 门控） | 已入库 |
| T0.3 入口/权限/模式/审批矩阵 | `tasks/phase0/T0.3-entry-permission-mode-approval-matrix.md` | 已结卡（TASK-098） |
| T0.3 入口行为基线测试 | `src/lib/apps/characterization.entryGates.baseline.test.ts`（3 用例） | 已入库 |
| T0.4 context/hook 审计 | `tasks/phase0/T0.4-session-context-hook-audit.md` | 执行中（TASK-099） |
| T0.5 剥离面清单 | `tasks/phase0/T0.5-default-deny-strip-inventory.json` + `T0.5-strip-inventory-summary.md` | 交付物已落盘（TASK-100 验收中） |

### 阶段 0 关键事实（矩阵吸收）

- **SQL**：六个入口两种守卫强度（card probe/distinctValues 绕过共享管线）；行控三层语义各异；EXPLAIN fail-open；五方言只读机制差异大；无用户可发起 cancel；缓存契约（共享实例/sourceId 前缀失效/字面量保留归一化）是统一执行器迁移的正确性关键。
- **入口/权限**：default-deny 机械对现网是 no-op（全部应用未声明权限）；Plan 第二道防线靠名字启发式；action/catch-all 双入口模式盲；artifact refresh 是声明态零调用（可带新语义出生）；审批是渲染层提示非服务端闸；四通道信任梯度不传导到 action/catch-all。
- **外仓**：analytics 未声明 permissions/toolPermissions（strict 后全剥离，影响面最重；video 为升级模板）；enabledSources 三态消费正确；15 条 httpHandlers 全未声明 scope。
