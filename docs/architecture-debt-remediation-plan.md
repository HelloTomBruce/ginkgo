# 架构债务整改设计方案（投影建模 · 状态分离 · 边界机械化）

> 定位：架构评审（2026-12-21）认定的结构性债务的整改设计——**D 系列工作项的详细设计**；调度与合并排期（含应用支持面 S 系列）见 [iteration-plan-v0.5.md](iteration-plan-v0.5.md)。
> **状态（2026-12-21）**：D1–D5 已随 v0.5 迭代 W1–W3 落地（W4 收官中）。执行偏差备查：①D1 步骤 3 的宿主 clientProjection **保留**处置表（实勘确认其 satisfies 穷举 + derived/drop 语义比 pickClientData 更丰富），去重收益由应用侧双面同源断言兑现；②K2 能力白名单按实测修正为 {app-sdk, models, chart-spec, harness-core}（sandbox/web/diagram 合法消费 harness-core 基建）；③env 双词族等 YAGNI 项见 §10。
> 上游文档：仓库根 `AGENTS.md`（五条底座原则，不在文档站内）、[architecture-map.md](architecture-map.md)（导航图）、[package-structure-remediation-plan.md](package-structure-remediation-plan.md)（包结构治理——本方案是其 P1-②/③ 的续篇）。
>
> 读者是本仓库开发者，中文单份，不建 en 镜像。

## 0. 评审结论摘要

| # | 债务 | 定性 | 方案 | 档位 |
|---|---|---|---|---|
| D1 | 客户端契约未区分「可序列化数据面 / 组件运行时面」，各应用手工 Pick 切片，宿主四件套补丁 | **结构**（协议缺陷） | app-sdk 类型级分面 + `pickClientData` 单点切片 | P0 |
| D2 | `config/apps.json` 声明配置与运行态混居（seedVersion 随启动推进、envCheckSnapshot 留痕），被迫发明黑名单投影剥离 | **结构**（状态/配置混居） | 拆出 `data/apps-state.json`，seeds 投影改白名单 | P1 |
| D3 | llm↔harness-core 及能力包互斥边界只有 README 判据，无机械化强制 | **结构**（守卫哲学未贯穿内核） | eslint overrides 方向规则 + 元守卫 + 状态归属守卫 | P1 |
| D4 | 守卫面无清单、文档回潮守卫只护根三文件、契约校验碎片化（三处各自为政） | 体系性 | 守卫 manifest + 元守卫；文档守卫扩面；`validateAppDefinition` 三档单验证器 | P2 |
| D5 | 路由横向 import（usage/metrics 抓 analyze POST 函数对象上的运行时挂载）；registry 过时注释；app-general IIFE 导出面缺 toolRenderers | 局部 | 速修包 | P3 |

四层补丁的因果链：**D1 是因**——协议没建模投影，于是 `clientProjection` / 手写 Pick 双面文件 / manifestMeta / dev 同键集守卫都是它的果；D2 是同构的第二个实例（状态混居 → 投影剥离补丁）。先修 D1/D2，宿主的守卫与模块才能做减法。

---

## 0.1 现状核实记录（2026-12-21 实测，避免方案建立在错误假设上）

1. **dev 双面通道是真实约束，不是过度设计**：`workspaceAppsClientDev.ts`（client 面，静态映射 → index 出口，含组件、Turbopack HMR）与 `workspaceAppsInstallDev.ts`（server 面 → install 出口，全量 server 契约）物理分离，原因是 install 的 import 链会拖 pg/duckdb 进浏览器 bundle（文件头注释记载了实测事故）。bootstrap 合并时 `clientEntry` 在 dev 被剥离（`bootstrap.ts` L62–77）。**同键集守卫**（architecture-guards L376）用正则比对两文件映射键——机械化程度低的补丁。
2. **app-general 已经在「按约定」分面，但协议不背书**：`clientContract.ts` 手写 `Pick<AppClientContract, 12 个字段>`（`generalClientData`）；`manifest.ts` 是完整组件面；`install.ts` 用 `client: generalClientData`。切片靠人肉维护。
3. **手工切片已经产生过一次静默缺口**：`clientRuntime.ts`（IIFE，全局名 `__GINKGO_PLUGIN__`）的注释声明 toolRenderers「必须随客户端 bundle 送达」，但导出面只有 `WorkspaceComponent` 一条——安装/种子形态下 diff/terminal/diagram 自定义渲染器静默降级为宿主内置渲染器（体验债，非安全问题）。**同一文件里注释与实现已经漂移**，这正是「无类型约束的人肉分面」的必然产物。
4. **审批规则没有丢**：`approvalRules`（含可序列化 `argsMatch`）已被 general 划入数据面（`clientContract.ts` L24/L72），安装态生效 ✅。但注意：`AppClientRuntimeExports`（app-sdk `Pick` 9 键）把 `approvalRules` 也划在运行时面——**同一个字段两个面都出现，面与面的边界按「恰好住哪」而非语义划分**，是 D1 的直接实证。
5. **合并层质量是好的**：`clientRuntimeMerge.ts` 用 `ExhaustiveRuntimeFields` 映射类型穷举 9 键（漏键编译期报错），按业务键合并、runtime 覆盖 base，合并后重算 `hasWorkspace`/`hasInputAccessory` 派生标志。本方案不动它的运行时机制。
6. **桥接层**：`window.__GINKGO_RUNTIME__`（宿主 shim：React/jsxRuntime 同实例 + `abiVersion` getter）；`CLIENT_RUNTIME_ABI_VERSION = 1`，只增不减；`checkAppCompatibility` 纯函数三态判定（未声明 → 放行 + unverified，计划 0.4 收紧为拒绝）。
7. **种子回写字段全集**（`seedInstaller.ts` L423–446）：`{ id, name, package, enabled, seeded, seedVersion, envCheckSnapshot? }` + 删 legacy `builtin`。`seedVersion` 是幂等游标，随种子版本推进——**纯运行态住在声明配置里**。
8. **配置服务**（`appConfigServer.ts`）：磁盘唯一事实来源；损坏 → 内容哈希备份 + 抛错（绝不静默回落）；只读 fallback 仅展示路径。质量好，本方案不触及。
9. **seeds 投影是黑名单剥离**：`scripts/seed-projection.mjs` 的 `RUNTIME_ONLY_FIELDS = {seedVersion, envCheckSnapshot}`，`assemble-cli` 与 `packaging-guards` 两侧必须同规则——黑名单的天然缺陷：新增运行时字段若忘登记，会静默烘进发布包。
10. **路由横 import 的原因**：`attachRuntimeExports`（ginkgo-llm `runtimeExports.ts`）把 `streamHub/costLedger/isSessionRunning/abortSession` 挂在 POST handler 函数对象上；`usage/route.ts` 取 `analyzePOST.costLedger`、`metrics/route.ts` 取 `analyzePOST.streamHub.runningCount()`——运行时状态寄生在路由模块的函数对象上，兄弟路由横向 import。
11. **工具链**：devDependencies 无 dependency-cruiser / eslint-plugin-boundaries / madge；eslint ^9 flat config 在用（`no-restricted-syntax` 已承担主题守卫）。app-sdk `contracts/` 按域拆分（原 P1-②）与两 README「代码放置判据」（原 P1-③）均已完成。

---

## 1. 范围与非目标

**范围内**：D1–D5 五项，全部可在本仓完成（D1 的外仓跟进部分给出窗口与触发条件，不阻塞本仓落地）。

**明确不做**（理由见 §10）：ABI 2 运行时面 reshaping、四套能力词汇统一、UiSpec 侧信道化、spec 校验双轨合并、水平扩展接缝、引入 dependency-cruiser。

---

## 2. 方案一（P0）：客户端契约「数据面 / 运行时面」一等公民化

### 2.1 债务定位

`AppClientContract` 把 `welcomeMessage`（纯数据）与 `WorkspaceComponent`（React 组件）放进同一个接口，导致同一个应用必须存在两种「客户端契约形态」：

| 形态 | 谁消费 | 组件从哪来 |
|---|---|---|
| 数据形态（可 JSON 投影） | `/api/apps` 目录投影、服务端 | 无组件（组件缺失） |
| 完整形态（含组件） | dev 浏览器（index 定义）、合并层 | 直接组件引用 |

今天的对齐机制全部是**约定**：手写 `Pick` 切片、`ExhaustiveRuntimeFields` 编译期穷举、正则同键集守卫。约定会漂移（核实记录 #3 就是实例），类型不会。

### 2.2 目标契约形态

app-sdk `contracts/client.ts` 重构为「两原语一组合」：

```ts
/** 可序列化数据面：每个字段必须能 JSON round-trip（守卫断言 + 评审纪律） */
export interface AppClientData {
  welcomeMessage: string;              // 唯一必填项从 AppClientContract 移入
  presetQueries?: AppPresetQuery[];
  messages?: Record<string, AppClientMessages>;
  defaultSessionTitle?: string;
  defaultInteractionMode?: "plan" | "build";
  streamingHint?: string;
  hasWorkspace?: boolean;
  hasInputAccessory?: boolean;
  workspaceView?: "canvas" | "files";
  workspaceMount?: boolean;
  workspaceTitle?: string;
  sidebarTabs?: AppSidebarTabDataSpec[];      // 数据 spec（见 2.3 裁决表）
  sidebarQuickActions?: AppSidebarQuickActionDataSpec[];
  settingsSections?: AppSettingsSectionDataSpec[];
  toolRenderers?: AppToolRendererDataSpec[];  // 只含内置渲染器（builtin 字面量）
  approvalRules?: AppApprovalRule[];          // 从运行时面语义收编（本来就是数据）
  dashboardToolbar?: AppDashboardToolbarSpec;
  dashboardLibrary?: ...;                     // 若为纯数据配置则归数据面（实现期裁决）
}

/** 组件运行时面：形状与今 AppClientRuntimeExports 完全一致（abi 1 兼容，零破坏） */
export interface AppClientRuntime {
  WorkspaceComponent?: ComponentType<AppWorkspaceProps>;
  InputAccessoryComponent?: ComponentType<AppInputAccessoryProps>;
  sidebarTabs?: AppSidebarTabSpec[];          // 完整 spec（含可选 Component）
  sidebarQuickActions?: AppSidebarQuickActionSpec[];
  settingsSections?: AppSettingsSectionSpec[];
  toolRenderers?: AppToolRendererSpec[];      // 完整 spec（builtin | Component 联合）
  approvalRules?: AppApprovalRule[];          // abi 兼容保留；权威面是数据面
  dashboardLibrary?: ...;
  resolvePresetQueries?: AppPresetQueryResolver;
}

/** 组合：对外类型名不变，所有现有 import 零改动 */
export type AppClientContract = AppClientData & AppClientRuntime;

/** 唯一切片出口：替代每个应用手写的 Pick */
export function pickClientData(contract: AppClientContract): AppClientData;
```

`pickClientData` 用**字段表白名单**实现（不是 `Omit<ComponentKey>` 黑名单）：

```ts
const CLIENT_DATA_KEYS = { welcomeMessage: true, presetQueries: true, /* ... */ } satisfies
  Record<keyof AppClientData, true>;   // AppClientData 新增字段漏登记 → 编译期红
```

黑名单切片会把「新增数据字段忘了挑」变成静默投影缺失（`toolRenderers` 缺口的同款事故面）；白名单把漂移变成编译错误。

### 2.3 字段裁决表

| 今字段 | 权威面 | 理由 |
|---|---|---|
| `welcomeMessage` / `presetQueries` / `messages` / `defaultSessionTitle` / `defaultInteractionMode` / `streamingHint` | 数据 | 本就纯数据 |
| `hasWorkspace` / `hasInputAccessory` / `workspaceView` / `workspaceMount` / `workspaceTitle` | 数据 | 标志位；合并后重算派生（机制不变） |
| `dashboardToolbar` | 数据 | 枚举数组 |
| `approvalRules` | **数据**（运行时面保留键做 abi 兼容） | 本就可序列化——今天它双面出现恰证明面是按居住地划分的 |
| `sidebarTabs` / `sidebarQuickActions` / `settingsSections` | 数据放 spec 的非组件字段；组件在运行时面按 `key` 对齐 | 合并层已按 key 合并，契约只是把这一事实类型化 |
| `toolRenderers` | 数据放 builtin 渲染器条目；组件渲染器在运行时面按 `toolName` 对齐 | 同上；安装态至少保住 builtin 与 riskLevel 元数据 |
| `WorkspaceComponent` / `InputAccessoryComponent` / `dashboardLibrary` / `resolvePresetQueries` | 运行时 | 组件/函数 |

### 2.4 四个补丁模块的归宿

| 模块 | 处置 |
|---|---|
| `clientContract.ts` / `manifestMeta.ts` 式手写切片（各应用） | **删除**，改 `pickClientData()` 单点切片 |
| `clientProjection.ts`（宿主） | 简化为 `pickClientData + localizeClient`（localize 保留）；投影逻辑不再是宿主知识 |
| `clientRuntimeMerge.ts` / `clientRuntimeBridge.ts` | **保留**（abi 1 运行时机制不动）；`ExhaustiveRuntimeFields` 继续穷举 |
| `workspaceAppsClientDev/InstallDev` 双面文件 | **保留**（RSC 真约束）；但两面的 `AppClientData` 改为**共享同一常量源**，同键集正则守卫升级为「双面数据面同源断言」（比较对象身份而非键集正则） |

### 2.5 迁移步骤（每步独立可提交、可回滚）

1. **app-sdk 类型层**（零运行时变更）：新增 `AppClientData`/`AppClientRuntime` 接口，`AppClientContract` 改为交叉组合（字段集合不变，纯类型重排），加 `pickClientData` + 字段表。`pnpm verify` 全绿即安全。
2. **app-general 试点**：`clientContract.ts` 删除手写 Pick，改 `pickClientData(manifest)` 或直接声明 `AppClientData` 类型；`manifestMeta.ts` 若仅为规避组件 import 则删除；**顺手修 toolRenderers 导出缺口**（`clientRuntime.ts` 导出面补 3 个渲染器——`ExhaustiveRuntimeFields` 会逼出漏项）。
3. **宿主简化**：`clientProjection.ts` 收敛；`/api/apps` 投影改走 `pickClientData`；同键集守卫升级。
4. **外仓跟进**（不阻塞本仓）：ginkgo-apps 三应用在下一个 npm 发版窗口采用 `AppClientData` 类型；兼容性零风险——`AppClientContract` 名字与形状未变，旧写法（手写 Pick）继续合法。

### 2.6 ABI 策略

**全程不 bump `CLIENT_RUNTIME_ABI_VERSION`**：运行时面接口形状未变，IIFE 合同不变，外仓已发布产物零感知。运行时面 reshaping（组件字段 → keyed map，消掉数据/运行时双列表）留作「下次必须 bump ABI 时捆绑执行」的候选（§10）。

### 2.7 风险与回滚

- 风险：交叉组合后 `AppClientContract` 允许数据/运行时键重叠（如 `approvalRules`），消费方读到歧义来源。缓解：裁决表标注权威面 + `pickClientData` 是投影唯一出口 + 合并层语义不变（runtime 覆盖 base）。
- 回滚：每步独立提交；类型重排一步可整体 revert（无持久化格式变化）。

---

## 3. 方案二（P1）：应用配置与运行态分离

### 3.1 目标形态

```text
<存储根>/config/apps.json     ← 纯声明：{ id, name?, package?, enabled?, seeded? }
<存储根>/data/apps-state.json ← 纯状态：{ apps: { [id]: { seedVersion?, envCheckSnapshot?,
                                                   installSource?, permissions?, updatedAt? } } }
```

- `storagePaths.ts` 新增 `getAppsStateFile()`（StorageCategory `data` 已存在，无新分类）。
- `seedInstaller.ts`：幂等游标 `isSeedCurrent` 改读 state；`mutateAppsConfig` 事务拆为「config 只读意图 + state 写游标」两段（各自原子写）；envCheckSnapshot 落 state。
- `packageManager.ts`：`installSource` / `permissions` 审计字段落 state。
- `appConfigServer.ts`：载入时执行一次性迁移（读到旧字段 → 搬 state → 从 config 删除，幂等）；**一个版本窗口内兼容读**（旧字段仍被认，避免降级安装丢审计）。
- `migrateLegacyAppsConfig` 的 `builtin` 剥离逻辑并入同一迁移。

### 3.2 seeds 投影：黑名单剥离 → 白名单投影

config 纯净化后，`RUNTIME_ONLY_FIELDS` 黑名单没有存在意义。`seed-projection.mjs` 语义反转为**白名单投影**：

```js
export function projectSeedsAppsConfig(config) {
  return { apps: (config.apps ?? [])
    .filter((e) => e.seeded === true || e.builtin === true)          // 只带种子条目
    .map(({ id, name, package: pkg, enabled, seeded }) => ({ id, name, package: pkg, enabled, seeded })) };
}
```

收益：新增任何运行时字段不再可能静默烘进发布包（白名单的失败模式是「少带」——测试立刻红，而黑名单的失败模式是「多带」——静默泄漏）。`packaging-guards` 双侧比对改为「同一投影函数输出 deep-equal」，规则天然同源，`stripRuntimeFields` 删除。

### 3.3 验收与风险

- 验收：`pnpm cli:assemble` 后 seeds/apps.json 与本地 config 的投影 deep-equal；`packaging-guards` 全绿；降级场景（旧 config 带运行时字段）迁移测试覆盖。
- 风险：两文件写入非单事务（config 迁移写 + state 写）。缓解：迁移幂等 + state 丢失可由 config 重推（seeded 条目重装即重建游标）；备份沿用 `appConfigServer` 的内容哈希模式。

---

## 4. 方案三（P1）：内核与能力包边界机械化

### 4.1 与既有计划的关系

`package-structure-remediation-plan.md` P1-③ 已把 llm↔harness-core 判据**文档化**（两 README「代码放置判据」）。本方案把判据从「文档自觉」升级为「CI 强制」：判据回答「该写在哪」，守卫回答「写错地方会红」。

### 4.2 规则表

| 规则 | 内容 | 实现 |
|---|---|---|
| **K1 内核方向** | `ginkgo-harness-core/**` 禁 import `@ginkgolab/llm`；`ginkgo-llm/**` 禁 import `@ginkgolab/app-*`（非 sdk）、`@/`、全部能力包——llm 白名单仅 `{@ginkgolab/harness-core, @ginkgolab/app-sdk, @ginkgolab/models, ai}` | eslint `no-restricted-imports` overrides（files 精确到包目录） |
| **K2 能力互斥** | `ginkgo-{sandbox,browser,web,datasources,components,chart-spec,diagram}` 互不 import；全体白名单 `{@ginkgolab/app-sdk, @ginkgolab/models}`（协议与契约包人人可用） | 同上 |
| **K3 状态归属** | `ginkgo-llm/src/**`（`testing/` 除外，白名单登记）禁止出现 `globalThis` 任何形态的使用——单请求层不得持有跨请求状态；harness-core 豁免（infra 单例挂载是它的职责） | guard 测试（沿用 architecture-guards 的扫描模式，范围仅 llm） |
| **K4 元守卫** | 新增任何 `ginkgo-*` 包，必须出现在 K1/K2 的 eslint overrides 覆盖表与 K3 扫描范围声明中，否则测试红——防止「新包忘了被边界规则覆盖」 | 新 guard 测试读取 `eslint.config.mjs` + 声明表比对 workspace 实际包集合 |

### 4.3 实现选型：eslint 而非 dependency-cruiser

- `no-restricted-imports` 是 AST 级（import 语句精确匹配），比现有正则行扫描强一档；flat config 的 `files` 分包 overrides 表达 K1/K2 零障碍；**零新依赖**（仓内文化：连 semver 都手写了 60 行）。
- 代价：规则只看 import 语句，不看「re-export 中转」。可接受——K2 的威胁模型是「顺手 import」，不是蓄意绕过；蓄意绕过会被 K4 之外的评审抓住。
- 过渡：K1/K2 新规则先 `warn` 一个 minor 周期（存量违例清零），再转 `error`。

### 4.4 验收

- 负向测试：K1/K2/K3 各写一条「已知违例形状」的守卫自检（守卫自己测试自己失灵）；K4 用临时 fixture 包目录验证元守卫会红。
- `pnpm verify` 中 lint（K1/K2）与 test（K3/K4）自然生效，不改 verify 链。

---

## 5. 方案四（P2）：守卫体系升级

### 5.1 守卫清单 manifest + 元守卫

新建 `src/lib/guards-manifest.ts`：

```ts
export interface GuardEntry { file: string; title: string; protects: string; layer: "L0"|"L1"|"L2"|"L3"|"L4"|"docs"|"pkg" }
export const GUARDS: GuardEntry[] = [ /* architecture-guards 14 条 + theme/ui/i18n/docs/packaging/cli-seeds/cli-template/capability-matrix + components layering-guard + K1..K4 */ ];
```

- 元守卫：manifest 每条 `file` 必须存在且含 `describe(`；反向——`src/lib/**` 与 `packages/*/src/**` 中文件名匹配 `*-guard*` 或 `*-guards*` 的测试文件必须在 manifest 登记。
- 消费：`architecture-map.md` §10 守卫表改为「从 manifest 生成」的维护约定（人肉同步 + 文档守卫抽查 `GUARDS.length` 提及）；新人/agent 一屏看全守卫面。

### 5.2 文档回潮守卫扩面：路径存在性断言

现有守卫只拦根三文件的 `@ginkgolab/*` 引用。新增低误报规则：**`README.md`、`AGENTS.md`、`docs/guide/*.md`、`docs/architecture-map.md` 中出现的任何 `packages/<path>` 或 `src/<path>` 引用，磁盘上必须存在**（已迁出的 `packages/apps/app-ppt` 类残留直接红）。包名引用继续走白名单（`EXTERNAL_APP_PACKAGES`），不加码。README 里的 `methodology` 残留、docs/guide/architecture.md 的 `app-ppt` 行即此规则的第一批修复对象。

### 5.3 契约校验收敛：`validateAppDefinition` 三档单验证器

今天同一份契约三处校验各有缺口（`define.ts` 只查两个字段；CLI `app validate` 静态全量；registry 只 warn 能力词汇）。收敛到 app-sdk `validate.ts`：

| 档 | 消费方 | 覆盖 |
|---|---|---|
| `runtime` | `defineApp` / `registry.register` | 结构必填（id 形态、welcomeMessage）+ 未知能力 warn（现状保留，前向兼容） |
| `install` | `packageManager` / `seedInstaller` | runtime 全量 + `checkAppCompatibility` + `clientEntry` 文件存在性 + permissions 词汇校验 |
| `static` | CLI `app validate` | install 全量 + 字段语义（空 welcomeMessage、`argsMatch` 正则可编译、httpHandlers pattern 语法） |

纪律：三档是**严格度递增的超集**，规则只在一处声明；`defineApp` 校验体内联逻辑删除改调用验证器。dev 源码通道不再可能绕过 runtime 档（它本来就调 `defineApp`）。

---

## 6. 方案五（P3）：速修包

### 6.1 `analyzeRuntime` 抽取（路由横 import 消除）

新建 `src/lib/chat/analyzeRuntime.ts`（宿主组合根胶水，非业务逻辑）：

```ts
export const analyzeMetrics = createMetricsSink();
export const analyzePOST = createAnalyzeHandler({ /* 今 route.ts L47 的装配参数原样迁移 */ });
// streamHub / costLedger / isSessionRunning / abortSession 仍由 attachRuntimeExports 挂在 analyzePOST 上
```

`analyze/metrics/usage` 三个 route 改为 import 此模块（route 只剩 `io()/connection()` 动态守卫 + JSON 包装）。llm 侧零改动；`POST` 函数对象挂载的形态暂时保留（reshaping 属 llm 包 API 变更，另行排期）。

### 6.2 顺手修（半小时级）

- `registry.ts` L218 过时注释「兜底返回默认应用（analytics）」→ 改为 general（实测返回 `DEFAULT_APP_ID`，中性兜底包逻辑在 L224）。
- app-general `clientRuntime.ts` 导出面补 `toolRenderers` 三渲染器（若 M4 未先行；本项也可并入方案一步骤 2）。

---

## 7. 执行顺序与里程碑

| 里程碑 | 内容 | 预估 | 依赖 |
|---|---|---|---|
| **M1** | 速修包（§6 全部）+ 守卫 manifest 骨架（§5.1 前半） | 0.5d | 无 |
| **M2** | 状态/配置分离（§3 全部） | 1–2d | 无（与 M3 并行） |
| **M3** | 边界机械化（§4 全部，先 warn 后 error） | 1d | 无（与 M2 并行） |
| **M4** | 投影建模（§2 步骤 1→2→3；步骤 4 外仓窗口） | 2–3d + 外仓节奏 | 无硬依赖；建议在 M1 后做（toolRenderers 修复归此） |

顺序理由：先做零风险速修建立守卫清单底座 → 两个自包含结构项并行 → 最后动契约类型（影响面最广，但 ABI 不变所以风险可控）。M4 完成后外仓三应用在下一个 minor 发版窗口跟进（触发条件，非阻塞）。

## 8. 统一验收门禁

- 全程 `pnpm verify` 为唯一合并门禁；每步独立提交，`git diff` 无顺手修改。
- 新增守卫（K1–K4、guards-manifest、文档路径断言、投影 deep-equal）全部纳入 `architecture-map.md` §10 守卫表（经 guards-manifest 单源）。
- M2 另需：`pnpm cli:assemble && pnpm pkg:verify` + `pnpm cli:smoke`（seeds 投影链路）。
- M4 另需：app-general dev/install 双形态手动冒烟（插槽渲染、审批规则触发、渲染器降级消除）。

## 9. 红线与回滚

1. **不 bump `CLIENT_RUNTIME_ABI_VERSION`**（M4 全程）；运行时面 reshaping 只能随「本来就需要的 ABI 2」捆绑。
2. **apps.json 兼容读窗口一个 minor**：期间删除迁移逻辑 = 回滚点；窗口结束后删除兼容读。
3. **eslint 边界规则 warn → error 一个 minor 过渡**，转 error 前必须存量清零。
4. 外仓未跟进期间，宿主对旧形态应用保持双读（`pickClientData` 对旧手写 Pick 结果同样正确——它只读字段，不关心切片怎么来的）。
5. 任何一步涉及 `packaging-guards` / `cli:assemble` 行为变化，必须同步重投 seeds 并跑 `cli:smoke`。

## 10. 已拍板决策与 YAGNI（不做的事）

| 不做 | 理由 | 重启条件 |
|---|---|---|
| ABI 2：运行时面组件字段改 keyed map | 需外仓全部应用重编译发版，收益（消双列表重复）不抵协同成本 | 下次必须 bump ABI 的破坏性变更出现时捆绑 |
| 四套能力/权限词汇统一（capabilityCatalog / requiredCapabilities / AppPermission / toolPermissions 映射契约化） | 跨仓契约变更，且需先有真实漂移事故支撑设计 | 出现「声明了权限但工具未挂载」的实际事故 |
| UiSpec 走结构化协议侧信道（替代 markdown 围栏） | 模型友好度与 transcript 可读性是产品价值，解析脆弱已有三道防线兜底 | 围栏解析事故率抬头 |
| spec 校验双轨合并（chart-spec zod vs uiSpecDslValidator） | 两层职责不同（语义 schema vs 渲染容错），合并是伪目标 | UiSpec 下一版一并审视 |
| 水平扩展接缝（registry/metrics/sessionStore 去单进程化） | WS-8 Redis 路径已覆盖现需求 | 多副本 + 动态安装并存的真实部署出现 |
| 引入 dependency-cruiser / madge | eslint overrides + 元守卫已达同等精度，零新依赖 | 规则数量增长到 flat config 难以维护时 |
| pluginTree 引入 lockfile | `.resolved.json` + 冻结开关已满足审计/可复现 | 供应链合规要求升级时 |
| env 双词族收敛（`HARNESS_*` 与 `LLM_*` 别名） | `LLM_*` 别名是对既有部署的兼容承诺；`envLoader.ts` 单点清单已控漂移——清单本身不是债，双词族是 | 1.0 大版本窗口统一退役别名 |
| UiSpec 方言版本声明位 | spec 尚无破坏性演进先例，容错三道防线已覆盖旧规格渲染 | 第一次 spec 破坏性演进时与该演进一并设计 |
| httpHandlers 的 scope 模式过滤 | 契约已预留 `scope` 字段，宿主 v1 **刻意**不做模式过滤（server.ts 注释明示，plan 档只读收敛由 handler 自担） | plan 档安全要求升级时启用宿主侧过滤 |
| 存量文本守卫全面 AST 化（theme/i18n 等） | K1/K2 增量部分随 D3 走 eslint；存量规则稳定、误报率低，全面迁移收益渐进 | 某条文本守卫出现误报/漏报事故时，优先迁那条 |

---

*维护约定：本方案落地后，`architecture-map.md` §5/§7/§10 与 `AGENTS.md` 受影响条目同步更新；已完成的里程碑在本文标记完成日期，不删除条目（保留决策痕迹）。*
