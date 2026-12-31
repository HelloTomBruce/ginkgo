# 平台生态路线图：能力包扩展与第三方应用分发

> 定位：本仓库从「自带两个应用的产品」演进为「Ginkgo 智能体应用平台 + 应用生态」的架构路线。
> 上游文档：[应用接入规范](app-integration-guide.md)（单个应用如何接入）；本文回答**平台侧**
> 要长出哪些能力包、第三方应用如何分发安装。
> 状态：设计定稿（2026-11）；各阶段标注优先级与前置依赖，实施前逐阶段出实施方案。

## 0. 现状基线

平台化收敛已完成（commit `61803cd`）：

- 编排层 `@ginkgolab/llm` 领域中立，四接缝（`resolveAppPrompt` /
  `resolveAppTools` / `deliverable` / `onTaskFinish`）是应用领域逻辑的唯一注入口；
- `@ginkgolab/app-sdk` 承载插槽协议（manifest / 客户端插槽 / 服务端契约 /
  产物协议 / 交付物契约 / `defineApp`）；
- 平台服务六件套：编排、数据语义（datasources）、渲染（components）、方法论、
  工作区沙箱、产物协议；
- 应用注册：`src/lib/apps/registry.ts` **编译期静态 import**——这是分发演进的起点约束。

生态化的前提项（按优先级）：

1. **能力协商闭环（✅ 2026-12 以证据化健康闭环落地）**：`capabilityNegotiator` 已从静态
   平台词表升级为「能力探测注册表」（`src/lib/apps/platformCapabilityProbes.ts`）——
   平台自供能力逐项取证（沙箱族校验存储根可用性，其余随宿主发布自证），注册表外能力
   （外部 CLI 类）维持委托应用 `server.healthCheck` 的红线；缺失项带证据进
   `missingCapabilities`，经 GET /api/apps 下发。注册时硬降级（应用可见但不可用）仍不做，
   触发条件：真实误用事故或多副本部署。
2. **per-app 工具门禁（近期）**：本地单机形态下第三方代码将直接进进程，鉴权缺席时
   它是唯一的补偿性安全边界（详见 §2 P1 权限模型）。
3. **鉴权多租户（WS-10 收口，优先级已降低→部署化前置项）**：`authenticate` 仍是
   匿名桩，sessions/dashboards/schema-cards 存储无租户维度。本地单机/可信环境
   形态下暂缓；当平台要部署到共享环境（多人使用、面向公网）时必须先行落地，
   届时 GET 探针与 `/api/usage` 需同步传入租户（handler 注释已标注）。

---

## 1. 能力包扩展路线

原则（全部沿用已验证的注入模式）：**协议在 app-sdk、实现在独立包、实例由宿主组合根
经 `createXxx(deps)` 工厂注入**；能力包不感知具体应用；应用声明
`requiredCapabilities`，宿主按可用性协商降级。

| # | 能力包 | 解决什么 | 优先级 | 现有锚点 |
| --- | --- | --- | --- | --- |
| ① | **ginkgo-memory** 记忆/知识 | 跨会话记忆、用户偏好、轻量知识库（RAG）——general/客服/研究类应用共同刚需 | ★★★ | `sessions` 通道（pendingPlan 同模式扩展）；harness tokenizer 做记忆预算 |
| ② | **文档交付物**（components 扩展 + document-spec） | 看板 DSL 目前是看板中心；补文档原语（章节/表格/导出）解锁第二类应用（app-sdk 注释已预留「文档写作包提供 DocumentEditor」） | ★★★ | `CATALOG_GROUPS` 单一注册源 + `serverLibrary` 同构扩展；产物协议 `type:"document"` 已预留 |
| ③ | **ginkgo-scheduler** 定时任务/订阅 | 看板定时刷新、日报周报订阅推送；产物协议的放大器 | ★★ | `refreshArtifact` 已 compute-only 化，调度层只需定时调它；harness 遥测观测 |
| ④ | **ginkgo-executor** 沙箱执行 | 受限代码执行（资源限额/超时/网络策略），devops/模拟器/数据科学类刚需 | ★★ | **基础层已落地**：`ginkgo-sandbox` 能力包（默认五件套 read/edit/write/bash/list_dir + full/readonly 权限档 + env 白名单，general/ppt/design 已消费）；本条目剩余演进 = worker/vm 隔离 + 声明式权限 + 审批边缘 |
| ⑤ | **文件理解**（ginkgo-ingest 扩展） | PDF/Word/JSON 等非结构化入库 | ★★ | `fileStore.ingestFiles` 的 staging→原子替换管线直接复用 |
| ⑥ | **ginkgo-share** 分享/导出 | 分享链接、PDF/图片导出、iframe embed——产物传播闭环 | ★ | `.ginkgo.json` 快照已有；DashboardPreviewModal 只读渲染可复用 |
| ⑦ | **应用级配额**（harness-core 扩展） | appId 维度的计量/限额/计费——第三方上架后的商业化基础 | ★（随分发做） | `CostLedger.record` 增加 appId 字段，向下兼容 |

各能力包交付物统一为：包（协议类型 + 工厂 + 默认实现）+ app-sdk 契约扩展 +
factory 级测试 + 接入规范增量章节。

**与债务清偿的合并**：「能力协商闭环」已于 2026-12 以证据化健康闭环清掉 `requiredCapabilities`
声明无校验的旧债（见 §0）；④ 实施时顺带收敛 general `run_command` 的黑名单模型为声明式权限。

---

## 2. 第三方应用分发（三段演进 + 轻应用通道）

### P1 · 动态注册 + 配置驱动（✅ 已落地 · 2026-11）

**目标**：安装一个应用 = 「装包 + 配置一行」，宿主代码零改动。

> **实施状态**：启动引导（`src/instrumentation.ts` → `src/lib/apps/bootstrap.ts`）按磁盘
> `config/apps.json` 注册内置与第三方应用；能力协商闭环落地为
> `PLATFORM_PROVIDED_CAPABILITIES` + 应用自治 `server.healthCheck`（宿主零领域语义）；
> 权限模型 v1 落地为 `manifest.permissions` + `server.toolPermissions` + default-deny
> 工具门禁（`src/lib/apps/permissionGate.ts`）；
> **权限判定 v2 已落地（TASK-116，RFC-2 F4.1/F6.1）**：判定源从 manifest 声明翻转为
> 用户授权 grants（apps-state 权威字段 + 安装/更新握手物化）+ trustClass 通道豁免 +
> strict default-deny fail-closed——注意与本文件 §P2 的「权限模型 v2」（数据面粒度
> 源级/字段级脱敏）是两层不同演进，数据面粒度仍未落地。
> **装配配置驱动（2026-12 已决策豁免）**：`runtimeServers` 的工厂装配保持 appId 分支——
> 经对抗评审论证（19 条发现全带代码锚点），配置驱动装配的收益（配置加能力）与成本
> （间接层排查、options 类型安全降级、prompt 宣称一致性、permissionGate 交互重构）不成比例。
> 定性为**双形态设计决策**：内置应用静态装配（组合根职责）+ 第三方应用自带装配（app-ppt
> 已验证可行）。重评触发条件：多租户/商业化（应用级配额 ⑦）出现，或 devops 类「纯配置
> 接入」应用真实落地时。
> **2026-12 进展**：`@ginkgolab/app-ppt`（演示工坊）成为**首个 npm 安装的第三方应用**——
> 内置注册已撤离、以 `builtin:false` 经 plugins 目录 + `config/apps.json` 安装；其客户端
> 组件经 `manifest.clientEntry` 机制由宿主下发加载（见接入规范 §4.11 例外节），证明
> "工具装配随定义自带"的第三方形态可行，且**无需** runtimeServers 分支；工厂装配的
> 配置驱动收敛（本段剩余事项）仍待更多纯配置应用出现后统一处理。
>
> 同期补齐了第三方应用**自持 UiSpec 组件库**的通道：`dashboardLibrary`（v0.5 起更名 **`uiSpecLibrary`**，语义不变）是运行时对象
> （含函数），无法经 `GET /api/apps` 的 JSON 投影下发，故改为随 `clientEntry` 的 IIFE
> 导出、宿主经 `useAppClientEntry` 取回（宿主只搬运、不解释，零领域语义）。为避免插件
> 重复内联 UI 运行时，`@openuidev/react-lang` 的 `createLibrary`/`defineComponent` 也经
> `window.__GINKGO_RUNTIME__` 由宿主提供——顺带保证了解析器与渲染器同源（两份实现会
> 导致 schema 校验行为漂移）。至此"内置应用声明 `client.dashboardLibrary` / 第三方应用
> 随 bundle 导出"两条路径闭环，规范见 [ui-spec-rendering-spec.md](./ui-spec-rendering-spec.md)，
> 接入摘要见 [app-integration-guide.md](./app-integration-guide.md) §3.1。

- `config/apps.json`：`{apps: [{package: "@ginkgolab/app-devops", enabled: true, runtime?: {...}}]}`
  ——符合仓库「配置零硬编码」原则；
- `appRegistry` 启动时按配置 `await import(pkg)` 动态注册；`src/lib/apps/runtimeServers.ts`
  的工厂装配改为配置驱动（工厂包名 + 依赖映射进 config）；
- **能力协商闭环（✅ 2026-12 已落地为证据化健康闭环）**：探测注册表校验 `requiredCapabilities`
  vs 平台能力，缺失 → 健康矩阵 degraded + 证据提示（应用可见但标记不可用），而非运行时崩溃；
  注册时硬降级不做（触发条件见 §0），运行期误用的底线由 default-deny 工具门禁兜底；
- **权限模型 v1（从 P2 提前）**：鉴权多租户降级后，这是第三方代码进进程的
  补偿性安全边界——manifest 声明 `permissions: ["datasources.read",
  "workspace.write", "mcp:gitlab"]`，宿主在 `resolveAppTools` 分发处执行
  per-app 工具白名单门禁（harness 洋葱切面 `composeToolInterceptors` 是现成挂点）。

### P2 · 应用目录 + 安装管理 + 权限模型（部分落地）

> **已落地**：应用中心 UI（AppStoreModal）+ 安装/启停/卸载 API + 权限两段握手
> （409 → 确认 → 启用）+ 真卸载（npm uninstall + 注册表注销）。
> **安全前置**：安装默认关闭（`GINKGO_ALLOW_APP_INSTALL`）、独立令牌、spec 白名单。
> **未落地**：远程目录服务（manifest 索引 / 截图 / 审核状态）。

- **应用目录服务**：manifest 索引（名称/版本/截图/所需能力/权限声明）+ 目录 API +
  侧栏「应用市场」入口（复用 AppSwitcher 交互位）；
- **安装管理**：UI 触发安装（宿主执行包安装或 git 拉取）→ 启用/禁用/更新/卸载，
  状态落 `config/apps.json`；
- **权限模型 v2**：在 P1 的工具白名单之上补数据面粒度（源级/字段级脱敏）与
  权限审批 UX（安装时展示所需权限清单）；
- 应用级配额（⑦）本阶段落地。

### P2.5 · 预打包发布（✅ 已落地 · 2026-11 · 见 docs/package-publishing.md）

**落地内容**：10 个包（8 平台包 + 2 应用包）已具备 publishConfig / tsup 构建 / engines /
依赖分类，按 DAG 四层发布，并通过真实消费者冒烟（安装 tarball → 全链 import → 服务端入口
可执行 → 根入口被封禁）。scope 统一为 `@ginkgolab/*`（原 `@ginkgo-apps/*` → `@ginkgolab/app-*`；`@ginkgo` 的组织名已被占用，故用 `@ginkgolab`）。

最初判断需要满足的三条，最终落地方式：

1. 构建为 ESM，**每个入口单独一组产物**，客户端入口加 `"use client"` banner、服务端入口不加；
2. 依赖链整体发布，包间用正常 npm 依赖（不再内联），消费方无需 `transpilePackages`；
3. 应用包**不发布根入口**（混合了客户端组件），只给 `./manifest` / `./server` / `./client`；
4. 仓库 CI 仍跑 `next build`（只跑 tsc/vitest 发现不了 RSC 边界问题）。

任何「整包 bundle + 全局 banner」方案都会破坏边界（实测：单包 bundle 时服务端 `manifest` 为 undefined；去掉 banner 则 recharts 进入 RSC 报 106 错）。

**已决策**：`@ginkgolab/datasources` 不再内联（`noExternal` 清空），包间走正常依赖 —— 应用包
产物因此从 956K/1.1M 降到 140K/64K，也顺带消除了「内联 CJS 依赖导致 ESM 产物动态 require
报错」的问题。`publishConfig` 覆盖语义已实测：**`pnpm pack` 生效、`npm pack` 不生效**。

~~剩余待办：首版发布后引入 changesets 做多包版本协同~~ —— **2026-12 已完成**：接入 Changesets 3.x，按包独立版本、
内部依赖 `workspace:^`（发布为 `^x.y.z`）、包级 tag 判定待发布；version 阶段自动为嵌入容器补 patch changeset，
release workflow 按待发布集合选择性构建/发布。详见 [package-publishing.md](package-publishing.md) 与
[package-independent-versioning-plan.md](package-independent-versioning-plan.md)。

### P2.6 · 单一应用模型（✅ 已落地 · 2026-12）

「预打包发布」里程碑的完成形态——**全部五应用统一为 npm 安装形态**，宿主零 appId
分支：

- **单一载入路径**：全部应用经「plugins 快照 + resolveInstalledPackage」载入；
  `builtin` 概念消亡（legacy 兼容读取一个版本），代之以 `seeded`（CLI 种子预装）；
- **CLI 种子预装**：assemble 把五应用逐个 pnpm pack 进 `seeds/apps/`（manifest 带
  version + sha256），首启幂等物理预装（tar 解包零剪枝 + 依赖闭包离线符号链接供给 +
  envCheck 快照照记），断网环境可完成开箱；
- **统一能力面**：四接缝 + HTTP 路由接缝（`httpHandlers`）+ client-runtime IIFE
  （`__GINKGO_PLUGIN__`）——install/server 产物自包含（Tier 2 内联规则 + createRequire
  banner）；analytics 领域 REST 面（看板/方法卡）经宿主 catch-all
  `/api/apps/[appId]/[...path]` 分发，宿主不再持有 analytics 业务 API 路由；
- **能力面下沉**：跨源注册表与 distinct 读取归位 L2（`@ginkgolab/datasources/crossSource|http`），
  宿主 `/api/datasources/*` 坍缩为工厂挂载；宿主装配链零应用包导入（RSC 双面安全，
  dev 源码通道白名单两文件）；
- **dev 源码通道**：非生产环境按 workspace 包解析（client 用 index 定义、server 用
  install 合并定义），全应用源码级 HMR，不依赖 plugins 快照新鲜度。
- **插件依赖隔离**（✅ 2026-12-17）：
  per-app 私有依赖树（`plugins/apps/<enc>/`，跨应用版本共存、卸载只删自己）；
  闭包供给收敛到契约白名单（CONTRACT ∪ HEAVY）+ 主版本 semver 前置判定；
  `manifest.bundledDeps` 安装态供给契约（产物自包含 → 零安装，构建期断言锁死）；
  存量扁平树首启一次性迁移（`GINKGO_PLUGINS_LAYOUT=flat` 应急回退）。

P3 的「运行时沙箱分发」不变（本阶段维持「安装即信任 + 权限门禁」信任模型）。

### P3 · 运行时沙箱分发（远期 · 应用商店终态 · 前两段验证生态成立后再投入）

- **应用包格式规范**：`ginkgo-app.tgz` = `manifest.json + client.js + server.js`
  （标准 ESM bundle）；
- **server 侧**：worker_threads / `node:vm` 隔离执行，能力以显式句柄注入
  （能力即对象，不给 `require`/`fs`）——Cloudflare Workers 模型；
- **client 侧**：iframe / ShadowRealm 渲染插槽组件，postMessage 桥接；
- **信任链**：包签名校验 + 版本锁定 + 目录审核状态；
- 收益：第三方应用不进宿主进程依赖树，真「下载即用」；代价：沙箱基建与调试体验。

### 超轻应用通道（与 P1 并行即可用）

多数「第三方接入」实际只是**工具接入**——MCP 是事实标准。宿主支持
「安装 MCP server 声明 + 应用皮肤」（manifest 引用 MCP 源 + 纯配置 prompt），
零包分发成本长出轻应用；与 AGENTS 数据源零硬编码原则完全同构。

---

## 3. 落地顺序与验证

```
阶段 4a（约 1 周）  ：动态注册/配置驱动(P1) + 能力协商闭环 + per-app 工具门禁 v1
                     —— 平台从「能跑」到「能装」（无鉴权前置）
阶段 4b（约 1.5 周）：记忆能力包(①) + 文档交付物(②) + 目录/安装管理(P2, 权限模型 v2)
                     —— 第一个真正面向第三方的能力面
阶段 4c（按需）    ：调度/沙箱执行/分享 ③④⑥ + P3 运行时分发
阶段 4d（部署化时）：鉴权多租户（WS-10 收口）——触发条件：多人共享/公网部署诉求出现
```

**验证策略**（延续本仓库模式）：

- 每个能力包：factory 级单元测试 + 接入规范增量章节；
- 新应用 **devops（研发效能）** 作为第一个「按规范接入的第三方视角应用」贯穿
  4a/4b——它同时消费 ④沙箱执行 与 ⑦配额，是规范与权限模型的实战试金石；
- 分发链路：P1 用本地目录模拟安装源做端到端测试（装→启→用→卸），P2 起补
  权限门禁的拒绝路径测试。

## 4. 与现有文档的关系

- [应用接入规范](app-integration-guide.md)：单个应用视角的协议事实来源；生态能力
  上线后在其 §4/§6 增量更新（新接缝字段 / 新产物类型）；
- [多副本部署指南](llm-harness-multi-instance.md)：WS-8~13 多副本基建的**运维条目**
  事实来源，本路线的 4d（鉴权，部署化触发）即其 WS-10 的最终收口
  （早期 v1/v2 实施方案快照已随实施完成删除，决策留痕见 git 历史）；
- 根 README / AGENTS.md：随阶段实施同步更新平台描述。

## 5. 智能体方法论巡检备案（2026-11，DocMind「agent」知识库对照）

> 对照本地智能体工程知识库（Anthropic 体系：架构/工作流/工具/RAG/缓存/提示词工程
> 六专题）对平台做的全面巡检结论。专题五（提示词工程）、专题四（工具工程）、
> 专题二（缓存与成本）已落地 9 个实施项（v0.1.4 后的 3 个 feat 提交）；专题三、
> 专题一确认为「架构前提不同 / 已达标」，零实施项。以下为巡检产出的远期备案。

### 5.1 知识库检索蓝图（专题三，触发式立项）

**触发条件**：出现文档语料类需求（用户上传分析报告/业务文档供智能体检索引用）时启动。
Ginkgo 当前是实时数据源分析架构，无静态语料库——现在建向量库属于为未来功能预付架构税。

蓝图要点（届时按专题三六模块实施）：Contextual Retrieval 前缀注入 → Contextual
Embeddings + Contextual BM25 双路 → 加权 RRF 融合 → Cross-Encoder 精排（含
Lost-in-the-Middle 重排与零召回熔断）→ CRAG 置信分支 → RAG Triad 评测门禁。
现有 `matchCertifiedQueries` / `scoreTableRelevance` / `layoutRouter` 三个关键词
路由已是该体系的小规模同构形态，规模到位时升级路径：固定权重 → IDF 加权。

### 5.2 黄金评测集（专题一/五共同缺口，清单 #10）

平台架构自查清单 10 项中唯一未达标项。立项时以专题一 08 篇的**两层金字塔**为
设计框架：单步原子评测（路由/工具选择/参数抽取，CI 高频门禁）+ E2E 任务完成率
（30~50 真实场景含边界脏数据）；评测维度并入 RAG Triad（上下文相关度/忠实度/
答案相关度）；失败用例沉淀飞轮（线上 Bad Case 第一动作入评测集而非改 Prompt）；
离线跑批可用 Anthropic Batch API（-50% 成本）。

### 5.3 编排者-工作者模式（专题一，结构性远期项）

单 agent 循环无法承载「多文件/多维度动态拆解」场景时启动（触发条件见 00 篇
场景定级四问 Q4）。当前 analytics/通用场景 plan→execute 两阶段已覆盖，不预建。

### 5.4 MCP 外部工具风险分级（专题四备案，权限模型 v2）

已接入的 MCP 源工具按应用声明过滤，但不区分读写风险等级。接入**写类** MCP 源前，
需在权限模型 v2 补工具级风险等级声明（只读/低危写/敏感写/破坏性四级 + HITL 工单）。

### 5.5 model-pricing.json 计价表（专题二备案）

缓存断点与折价计费通路已打通，但 `config/model-pricing.json` 尚未创建（缺表只记
量不记钱）。补表时注意联动 `pnpm cli:assemble` 同步 seeds（packaging-guards 会拦
截漂移）。
