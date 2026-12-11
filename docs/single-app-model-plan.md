# 单一应用模型迁移实施方案

> **状态**：✅ 已落地（2026-12，Phase 0–5 全部完成并验收）｜ **类型**：架构决策记录（ADR）+ 分阶段实施计划
> **提出**：2026-12-10，基于应用分发管线审查（diagram 载入故障 + cross-spawn 崩溃 + 快照漂移三起关联事故的架构性复盘）
> **实施**：Phase 1–5 依次落地（install 入口自包含 → 跨源下沉 + HTTP 工厂 → CLI 种子预装 + 宿主切换 → httpHandlers 接缝化 + dev 源码通道），验收门禁（lint/typecheck/test/build + pkg:verify/pkg:smoke + cli:smoke 双场景）全绿；实施期排坑与**四处有意实现差异**记录在案：①种子信任通道由预装器承载、②`/api/usage` 保留宿主薄壳、③Tier 2 内联范围扩到全部 workspace 包（§3.1）、④dev 通道用静态映射而非 Next alias（§3.5）
> **关联**：[应用接入规范](./app-integration-guide.md) §4.10/§4.11 · [平台生态路线图](./platform-ecosystem-roadmap.md)「预打包发布」里程碑 · [包发布手册](./package-publishing.md) §5.6 · 设计模式 §4.2

---

## 0. 一句话

**所有应用（含首带五应用）统一为 npm 安装形态，经同一条「plugins 快照 + resolveInstalledPackage」链路载入；CLI 预装首带应用作为开箱种子；宿主组合根的 appId 特判全部消亡。**

---

## 1. 背景与问题

### 1.1 现状：三种服务端注入方式并存

`runtimeServers.ts` 存在三段 appId 分支，每类应用的服务端注入语义不同：

| 应用类 | server 来源 | 注入语义 |
|---|---|---|
| analytics | **组合根注入**（analyticsServer 单例：数据源管理器/产物服务工厂） | 需要宿主持有的运行时状态 |
| general / design | 静态契约 + **组合根补运行时实现**（getTools/dispatchAction/healthCheck/listArtifacts 从 `./server` 入口「补」回） | 实现在包内，装配在宿主 |
| ppt / video | **安装包自带**（install.js 随定义分发，工具装配随定义自带） | 完全自包含 |

### 1.2 结构性缺陷（已发生的实证）

1. **组合根 appId 分支增殖**：每接入一个应用需修改宿主组合根——「语义声明化」原则被例外侵蚀。第三方应用虽无分支，但首带应用的分支数量随应用数线性增长。
2. **快照漂移无自愈**：plugins 树是 npm 安装快照。实证：app-ppt 的 install.js external 依赖 `@ginkgolab/diagram`，本地快照缺失该包 → 宿主每次启动载入失败，直到手工修复。
3. **内联 CJS 链崩溃**：修复尝试（内联 harness-core/sandbox）触发其 CJS 传递依赖（cross-spawn）的 Dynamic require 报错——暴露「内联策略缺乏 CJS 互操作方案」。
4. **发布冒烟盲区**：库包冒烟不覆盖「tarball 装入 plugins 目录后裸包名可加载」的宿主语境——diagram 类断裂发布前不可见。
5. **dev 刷新机制失效**：`dev-install-apps.mjs` 的 `pnpm pack --json` 解析按 pnpm 9 单行 JSON 编写，pnpm 10 多行 pretty JSON + 绝对路径 filename 双重不兼容 → dev 快照冻结，放大上述所有问题（已修复，见 §8 Phase 0）。

### 1.3 根源归纳

**一个应用存在四份表示**（工作区源码 / 构建产物 / npm tarball / plugins 快照），靠手工同步维持一致：无单一晋升命令、无一致性校验、无新鲜度保证；解析契约隐式依赖「宿主在哪跑」——同一产物三种解析结局。缺陷不是孤立的，是表示同步缺失的必然产物。

---

## 2. 目标与非目标

### 2.1 目标不变量（迁移完成后必须成立）

1. **宿主零 appId 分支**：`runtimeServers.ts` 坍缩为注册表透传；组合根不认识任何具体应用
2. **单一载入路径**：全部应用（含首带）经 `plugins 快照 + resolveInstalledPackage` 载入；`builtin` 概念消亡，代之以 `seeded`（CLI 种子预装）
3. **统一能力面**：四接缝 + HTTP 路由接缝（新增）+ client-runtime IIFE——三种应用形态走同一组接缝
4. **信任分级保留**：seeded 首带应用预装跳过交互式权限握手（平台信任自有应用，envCheck 快照照记）；第三方应用维持两段握手
5. **安装产物自包含**：install/server 产物对 workspace 代码自包含（Tier 2 内联规则，见 §3.2）；对已发布三方库保持 external

### 2.2 非目标

- 不改 L1 编排协议与四接缝本身的语义（只增 `httpHandlers` 接缝）
- 不做多租户插件市场、计费、签名分发（超出本期）
- 不做 L2 包的 ESM-clean 依赖卫生改造（cross-spawn 替换等）——以 createRequire banner 作为本期解锁手段，卫生改造列为长期项（§9）
- `design/theme-directions.html` 归档页不双语化（评审存档，非现行规范）

---

## 3. 目标架构

### 3.1 三层依赖面（每层一个供给机制）

| 层 | 内容 | 供给机制 | 判定规则（程序化，非人工） |
|---|---|---|---|
| **Tier 1** | 平台契约：app-sdk、（未来的）harness-core/llm 面 | **宿主注入**（peer 语义）：加载器改写解析到宿主持有的实例 | L0 契约 = 兼容边界（与 VS Code 的 `vscode` 模块同模式）；P1 期先以内联 + createRequire banner 过渡，P3 切换注入 |
| **Tier 2** | 应用领域代码 + **全部 `@ginkgolab/*` workspace 包**（含已发布的 L2） | **内联进产物** | 程序化规则 `noExternal: [/^@ginkgolab\//]`——workspace 包一律内联，唯一例外是带资产的 `@ginkgolab/diagram`（见下方说明）。**实施差异**：本计划原先规定"仅未发布包内联（从清单推导）"，落地时改为"全部内联"——出发点是 plugins 快照的零漂移（历史事故 §1.2-2 正是快照缺包），代价是 install 产物 1.2–1.9MB/包。若将来要求瘦身，需改为从 `published-packages.mjs` 清单推导并把已发布 L2 声明进 `dependencies`（同时重跑 `pkg:smoke` 全链路） |
| **Tier 3** | 已发布三方库 | **npm external**（声明在 dependencies，消费方安装） | CJS 传递依赖链的包禁止入此层（进 Tier 2），白名单维护于各 tsup 配置 |

> Tier 1 的注入本期以内联过渡（见 §7 Phase 1），P3 才切换为真注入——但解析策略、shim 机制、esbuild 插件三件基础设施本期全部就位，P3 只需把 shim 的取值源从「内联副本」换成「宿主实例」。

### 3.2 载入与解析契约

```
宿主启动
  → bootstrap：内置表（空）→ 全部走 registerInstalledApps
  → resolveInstalledPackage：createRequire(plugins/package.json).resolve(裸包名)
  → loadModuleFromFile 双通道（createRequire require + Function import）
  → 载入失败 → D1 自愈（定向 npm install 重建依赖树，一次）→ 重试 → 仍失败进 failures
  → 载入成功 → manifest.dependencies 完整性自检（缺失项进报告 + 给出精确修复命令）
```

### 3.3 HTTP 路由接缝（app-sdk 新增）

```ts
// AppServerContract 增补
interface AppHttpHandler {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** 相对于挂载命名空间 /api/apps/<appId>/ 的路径（含 :param 段） */
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<AppHttpResponse>;
  /** 可用模式；缺省全部模式。plan 模式自动收敛只读语义由 handler 自担 */
  scope?: "direct" | "plan" | "execute";
}
// AppServerContract 增:
httpHandlers?: AppHttpHandler[];
```

宿主侧**单文件 catch-all 挂载**：`/api/apps/[appId]/[...path]/route.ts`——

- 门禁三重：应用已注册 / 已启用 / ctx.mode 收敛（scope 过滤）
- 路由匹配：宿主按注册表取出该应用 `httpHandlers` 做 method+pattern 匹配
- 权限：沿用 `permissionGate`（manifest.permissions × server.toolPermissions default deny）

价值：第三方应用获得自定义 API 面的能力；analytics 的领域 REST 面获得插件化载体（§6 S5）。

### 3.4 客户端面统一（IIFE + 运行时桥）

全部应用统一走 ppt 已验证的模式：

```
宿主页面 → clientRuntimeBridge 写入 window.__GINKGO_RUNTIME__
        （React / jsxRuntime / createLibrary / defineComponent / useTriggerAction 宿主单例）
GET /api/apps/<appId>/client-entry（三重门禁）→ 下发 dist/client-runtime.global.js
插件 IIFE 读取 __GINKGO_RUNTIME__ → 挂载 __GINKGO_PLUGIN__（dashboardLibrary 等）
宿主 clientRuntimeMerge：运行期导出与纯数据契约按 key 合并（runtime 覆盖 base）
```

analytics 的 dashboardLibrary 从「宿主注册表直连注册」迁移到该通道——ppt 已完整验证（含 `@openuidev/react-lang` shim）。

### 3.5 dev 源码通道（**实施差异：静态通道映射，而非 Next alias**）

```
开发模式（NODE_ENV !== "production"）：
  bootstrap（服务端）→ workspaceAppsInstallDev：5 个 install 定义的静态映射
                     → 注册表内每个应用自带全量 server 契约
  useClientAppCatalog（客户端）→ workspaceAppsClientDev：5 个 index 定义的静态映射
                     → 客户端插槽组件走 workspace 源码（Turbopack 编译 + HMR）
生产 / CLI：
  两条通道都短路 → plugins 快照 dist 解析（安装形态语义）
```

**实施差异说明**：本计划原先设计为 `next.config` 的 resolve alias（"机制级统一、无 per-app 特判"），落地时改为**两份显式静态映射**。原因：registry 同时被 RSC 服务端链与客户端组件链 import，alias 会把 install 定义（含 pg/duckdb）拖进浏览器 bundle（实测 `next build` 直接失败）；只能用"客户端面只引 index 定义、服务端面只引 install 定义"的文件级隔离。代价是新增应用要同步改 2 份映射（`workspaceAppsClientDev` / `workspaceAppsInstallDev`）+ `defaultAppsConfig`，因此用**守卫测试**固定两份映射的键集相等（architecture-guards「dev 通道双面映射必须同键集」）。dev-install-apps.mjs 保留（生产模拟、预装演练、无 workspace 场景）。

### 3.6 种子预装机制（CLI）

```
cli:assemble 第 6 步（新增）：
  对 apps.json 中 seeded 应用逐个 pnpm pack --json
  → tarball 物理放进 packages/ginkgo-cli/seeds/apps/
  → 清单写入 seeds/apps/manifest.json（name + version + sha256）

ginkgo 首启（storage root 初始化后，幂等）：
  seeds/apps/*.tgz 物理解包安装到 plugins/node_modules（tar 解包零剪枝，
  复用 dev-install-apps 同款机制）→ apps.json 写入 seeded 条目
  → seeded 应用跳过权限交互握手（平台信任自有应用），envCheck 快照照记
```

种子 tarball 随 CLI 分发，**不依赖 npm registry**——general 的 `private: true` 问题自然消解；断网环境亦可完成预装。

---

## 4. HTTP 面二分：能力面 vs 领域面

当前宿主 `/api/*` 路由按归属一分为二：

### 4.1 数据源能力面（→ 迁入 `@ginkgolab/datasources`）

`/api/datasources/*`（CRUD / schema-card / file / distinct）——服务宿主「设置中心」与任何 `requiresDataTools` 应用，语义归属是**数据源能力**而非 analytics 领域。

- 迁移形态：ginkgo-datasources 新增 `createDatasourceHttpHandlers(deps)` 工厂，宿主 `/api/datasources/*` 路由坍缩为一行挂载
- **顺手修掉一处反向污染**：现路由 import 了 `resolveCrossSourcePairs`（`@ginkgolab/app-analytics/server`）——L2 能力面依赖 L3 领域逻辑。跨源映射注册表（`crossSource.ts`，读 `config/cross-source-map.json` + 源激活状态）语义归属本就是数据源层 → **下沉 ginkgo-datasources**，app-analytics 改从 L2 引（L3→L2 合法）；resolver 经 deps 注入 datasources HTTP 工厂，避免反向依赖

### 4.2 analytics 领域面（→ 随 analytics 插件化迁入其包内）

`/api/dashboards/*`（CRUD/收藏/物化/重放/模板）、`/api/methodology`、`/api/usage`——看板/方法卡/用量是 analytics 产物域，走 §3.3 的 `httpHandlers` 接缝迁入 analytics 包。

---

## 5. 各应用迁移明细

### 5.1 analytics（工作量最大，分两段）

| 项 | 内容 |
| --- | --- |
| 新增构建入口 | install（install 定义 + server 全量）/ client-runtime（IIFE：dashboardLibrary 经 `__GINKGO_RUNTIME__` 桥交付，`@openuidev/react-lang` shim——ppt 已验证模式） |
| server 面内移 | datasources 管理器实例化从宿主组合根迁入应用包（工厂绑定 `ctx.configDir`，配置同源）；跨源注册表下沉 datasources（§4.1）后经包内直接引用 |
| HTTP 面 | 能力面（datasources）已在 datasources 包（§4.1）；领域面（dashboards/methodology/usage）经 `httpHandlers` 接缝随包交付（§6 S5） |
| 客户端面 | DatasourceSettings 等设置中心 UI 属宿主不动；看板工作台 WorkspaceComponent 走 IIFE 通道 |
| 风险 | 工作量最大（REST 面 + IIFE 迁移）；分段交付（S1 出 install 产物，S5 收尾 REST 面），两段间「analytics 部分插件化」为显式中间态 |

### 5.2 general（最小改动）

| 项 | 内容 |
| --- | --- |
| 新增构建入口 | install（`./server` 已自足：getGeneralTools/dispatchGeneralAction/onSessionEnd/checkGeneralHealth 即运行时全量）|
| 内联清单 | `@ginkgolab/*`（app-sdk/components/diagram/web/sandbox）+ zod + 传递链（banner 解锁）|
| 分发 | CLI 种子预装（`private: true` 不走 npm——决策 1 的直接受益者）|
| 风险 | browser/web 能力的运行时依赖（Playwright 等）为外部 CLI 依赖，由 healthCheck 自治探测（既有契约），不进 bundle |

### 5.3 design（最小改动）

同 general：install 入口 + DesignService 内移（`listArtifacts` 补丁从宿主收回包内）+ CLI 种子预装。

### 5.4 ppt（已完成 ✓）

2026-12 已落地：server/install 入口 `/^@ginkgolab\//` 内联 + createRequire banner + `components/server`/chart-spec 内联；plugins 快照修复验证 LOAD OK + dev 5/5 注册。

### 5.5 video（已完成 ✓）

同款加固：install/definition 入口 `@ginkgolab/*` 内联 + banner；外部引用收敛到纯 node 内建；plugins 语境 LOAD OK。

---

## 6. 宿主与 CLI 变更

| 模块 | 变更 |
| --- | --- |
| `runtimeServers.ts` | 坍缩为注册表透传（`appRegistry.getEnabled(appId)?.server`）；守卫断言零 appId 字面量 |
| `registry.ts` | `BUILTIN_APP_PACKAGES` 清空；`builtin` 配置字段废弃（兼容读取：legacy `builtin:true` → `seeded:true`）|
| `bootstrap.ts` | 不变（D1 自愈已接入；S2 后首启预装先于 bootstrap 执行）|
| `apps.json` schema | `builtin` → `seeded`；seeded 条目记录 envCheck 快照 |
| 安装路由 | 新增「种子信任通道」：本地种子 tarball 安装跳过交互握手（记录 + envCheck），仍走物理安装与锁 |
| `assemble-cli.mjs` | 新增第 6 步：seeded 应用 tarball + manifest.json 物理入 CLI 包 |
| `next.config` | dev alias（§3.5） |
| 冒烟 | `cli:smoke` 增加断言：首启后 plugins 含 5 应用、`GET /api/apps` 全量在位 |

---

## 7. 实施阶段

### Phase 0 · 已落地（2026-12，本方案的前置修复）

- ✅ install/server 产物自包含：`/^@ginkgolab\//` 程序化内联 + createRequire banner（ppt/video）
- ✅ D1 bootstrap 自愈 + D4 跨进程安装锁（packageManager）
- ✅ D2 插件语境冒烟进 smoke-published（实跑通过）
- ✅ dev-install-apps pnpm 10 兼容（JSON 解析 + 绝对路径）
- ✅ 发布手册分层图勘误（diagram/web/cli + 12→15）

### Phase 1 · ✅ 已落地（2026-12）· general / design 安装入口

- 两个应用补 install 入口（复用 `./server` 既有装配）+ tsup 自包含策略（ppt 同款 serverEntry 模式）
- `pnpm pkg:verify` / `pkg:smoke` 覆盖新出口
- **验收**：干净目录 tarball 安装 → 裸名 import + getTools 可调
- **回滚点**：入口为新增文件，revert 即回

### Phase 2 · ✅ 已落地（2026-12）· analytics install 产物（含跨源下沉前置）

- install 入口 + client-runtime IIFE + datasources 管理器内移
- 依赖前置：跨源注册表下沉（Phase 3 的 §4.1 部分——analytics 包内改引 datasources）
- **验收**：干净目录安装 → getTools 含数据源工具 + dispatchAction 可调；IIFE 挂载 `__GINKGO_PLUGIN__`
- **风险**：datasources 管理器单例语义（多应用实例化后行为核对）

### Phase 3 · ✅ 已落地（2026-12）· 跨源下沉 + datasources HTTP 面

- `crossSource.ts` 下沉 datasources 包；`resolveCrossSourcePairs` 改由 datasources 导出（app-analytics 改引 L2）
- `createDatasourceHttpHandlers` 工厂 + 宿主 `/api/datasources/*` 坍缩为挂载
- **验收**：现有 datasources 路由单测迁移为包内测试全绿；设置中心功能无回归
- **回滚点**：~~宿主路由保留一份实现切换开关~~ → **实施时改为不保留**：Phase 3 尚未发布，无"已上线的旧实现"可回退；411 行平行实现（仅 GET 有测试、守卫还得为它开白名单）本身比回退价值更危险。回退手段 = `git revert` 整个 Phase 3 提交。

### Phase 4 · ✅ 已落地（2026-12）· CLI 种子预装 + 宿主切换

- assemble 种子 tarball + 首启预装器；apps.json `builtin` → `seeded`；runtimeServers 坍缩；守卫升级
- **验收**：`cli:smoke` 首启后 5 应用在位 + 全功能；`pnpm verify` 全绿；architecture-guards 新断言生效
- **回滚点**：apps.json legacy 兼容读取保留一个版本；runtimeServers 透传前先并行双跑

### Phase 5 · ✅ 已落地（2026-12）· analytics HTTP 面接缝化 + dev 源码通道

- analytics 领域 REST 面（dashboards/methodology/usage）迁 `httpHandlers`；宿主 catch-all 挂载；dev alias
- **验收**：宿主 `/api/dashboards/*` 旧路由删除，新命名空间全功能等价；dev 模式全应用 HMR
- **风险**：最大单点——建议独立 PR 逐路由迁移，每路由可独立回退

**总计约 7–9 人日**（不含评审与灰度观察）。

---

## 8. 守卫与测试升级

| 守卫 | 断言 | 阶段 |
| --- | --- | --- |
| `architecture-guards.test.ts`（扩展） | `runtimeServers.ts` 零 appId 字面量；宿主 `/api/datasources|dashboards|methodology|usage` 路由文件不存在（S5 后） | Phase 3/5 |
| `docs-contract.test.ts`（已有） | 暗色桥接同步 | — |
| `smoke-published.mjs`（扩展） | 插件语境冒烟（已落地）；S4 后追加 httpHandlers 命名空间探测 | Phase 2 |
| `cli:smoke`（扩展） | 首启预装后 plugins 含 5 应用 + `/api/apps` 全量在位 | Phase 4 |
| 包内单测迁移 | datasources HTTP handler 单测从宿主 `route.test.ts` 迁包内 | Phase 3 |

---

## 9. 风险登记册

| 风险 | 概率 | 影响 | 缓解 |
| --- | --- | --- | --- |
| analytics REST 面迁移回归 | 中 | 高 | 逐路由独立 PR + 每路由可回退 + 全量契约测试先行 |
| datasources 管理器多实例化行为差异 | 低 | 中 | 实例无共享状态需求（配置同源）；包内单测覆盖 CRUD 全路径 |
| 内联体积膨胀（harness-core/sandbox/llm 链） | 确定 | 低 | install/server 产物增大数 MB——install 形态一次性成本，可接受；后续以 L2 ESM-clean 改造瘦身 |
| 种子 tarball 与 CLI 版本错配 | 低 | 中 | assemble 时刻同步打包 + manifest.json 带版本与 sha256；首启校验 |
| IIFE 与宿主 React 实例漂移 | 低 | 高 | runtimeShimPlugin 机制已有且 ppt 验证；`clientRuntimeBridge` 求值顺序由加载器 hook 保证 |
| dev alias 编译面增大 | 中 | 低 | alias 收窄到启用的应用集；观察 Turbopack 构建时长 |

---

## 10. 文档联动

| 文档 | 更新 |
| --- | --- |
| `app-integration-guide.md` §4.10/新增章节 | 出口形态统一为 install 自包含；httpHandlers 接缝规范（zh/en 同步） |
| `platform-ecosystem-roadmap.md` | 「预打包发布」里程碑标记本方案为实施载体 |
| `package-publishing.md` | 分层图已勘误（diagram/web/cli）；补种子 tarball 组装说明 |
| `README.md` | 分层图「内置应用」措辞 →「预装应用（种子）」；runtimeServer 特判描述移除 |
| `AGENTS.md` | 组合根唯一原则补「runtimeServers 零 appId 分支」断言引用 |

---

## 11. 明确不做（防过度设计）

- 不引入插件签名/沙箱隔离运行时（V8 isolate/wasm）——信任模型当前为「安装即信任 + 权限门禁」
- 不做多版本插件并存（每应用独立 node_modules）——扁平模型 + 版本锁定的已知取舍保留
- 不为 httpHandlers 建 OpenAPI 全量校验——zod handler 级校验由应用自担，宿主只做门禁与路由
- 不迁移 `design/theme-directions.html`（评审存档）
