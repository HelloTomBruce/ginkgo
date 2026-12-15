# 单一应用模型 · 后续三项设计（Phase 6 方案）

> **状态**：Draft（待评审，未实施）｜ **类型**：设计文档（不是 ADR 结论，也还没写代码）
> **基线**：Phase 1–5 已落地并通过全部门禁（见 [single-app-model-plan.md](./single-app-model-plan.md)）
> **范围**：A. REST 接缝的档位与权限门禁 · B. 安装产物瘦身评估 · C. 应用清单单一事实来源
> **关联**：[app-integration-guide.md](./app-integration-guide.md) §4.13 · [platform-ecosystem-roadmap.md](./platform-ecosystem-roadmap.md) 预打包发布 · [package-publishing.md](./package-publishing.md)

---

## 0. 摘要与建议

| 项 | 结论 | 建议工作量 |
|---|---|---|
| **A · REST 档位与权限门禁** | 采纳「效果分类（`access`）+ 权限档（`manifest.permissions`）+ 可收窄的轮次档（`scope`）」三层判定；新增权限词汇 `app.rest.write`；**客户端只能收窄、不能放宽** | ≈ 2 天（含测试与标注 10 个首带 handler） |
| **B · 安装产物瘦身** | 实测后**不建议做全量 external 化**：净体积收益约 −0.2~−0.4 MB（gzip 口径），却把"零运行期依赖"换回"runtime 必须携带 L2"；建议保持 B1，改做 B4（bundle 归因后定向瘦身） | 评估已含在本文件；B4 ≈ 1 天 |
| **C · 应用清单单一事实来源** | 采纳：一份 `apps.catalog.json` + 生成器 + `apps:check` 门禁，消灭 4 处手工清单与已发生的漂移 | ≈ 1.5 天 |

**三项都**不改变既有分层与五条底座原则；A 是补完契约（`scope` 目前是预留位），B 是**否决项评估**，C 是消除重复。

---

## 1. 背景与基线（现状证据）

Phase 5 之后，应用 REST 面的唯一入口是宿主单文件 catch-all：

- 门禁只有三重：**已注册 → 已启用 → method+pattern 匹配**（[route.ts:60-81](../src/app/api/apps/[appId]/[...path]/route.ts#L60)）。
- `AppHttpHandler.scope?: "direct" | "plan" | "execute"` 已声明但**宿主不读**（[types.ts:944](../packages/ginkgo-app-sdk/src/types.ts#L944)），注释如实写着"宿主 v1 不做模式过滤"。
- 平台权限模型已存在且只作用于**工具**：[permissions.ts:47](../packages/ginkgo-app-sdk/src/permissions.ts#L47) `filterToolsByPermission`——「未声明 `permissions` = 受信内置应用，不过滤；声明了 = default deny」。REST 面完全没有接这条。
- 轮次档位（plan/build）在客户端已知（`interactionMode`，[useSessionManager.ts:542](../src/hooks/useSessionManager.ts#L542)），沙箱侧有唯一映射 `permissionForMode`（[permission.ts:20](../packages/ginkgo-sandbox/src/permission.ts#L20)）；但 REST 请求**不携带任何档位信息**。
- 鉴权边界：`src/proxy.ts`（Next.js 16 前称 middleware）是**可选**的部署令牌（未配置 `GINKGO_API_AUTH_TOKEN` 时本地全放行）。所以 A 的定位是**应用能力声明**，不是多租户鉴权。

首带 handler 全貌（[httpRoutes.ts:80-192](../packages/apps/app-analytics/src/server/httpRoutes.ts#L80)）：GET ×3（list/detail/methodology）、POST ×6、PUT ×1、DELETE ×1 —— 其中 `POST dashboards/preview-query` 是**只读**的物化计算，若按方法一刀切会被误判为写。

---

## 2. 方案 A：REST 接缝的档位与权限门禁

### 2.1 威胁模型与目标

| 场景 | 现状 | 目标 |
|---|---|---|
| 第三方应用（`manifest.permissions` 已声明并确认）暴露 `DELETE /things/:id` | 任何人可调（只查注册/启用） | 需要被授予 `app.rest.write`，否则 403 |
| 用户在 **plan 档**（只想先看方案）点看板「刷新」 | 会真实落盘改 DSL | 403 `mode_restricted`，前端提示"构建档可用" |
| 首带应用（未声明 permissions = 平台受信） | 全放行 | 行为不变（不引入回归） |
| POST 但只读的端点（`preview-query`） | —— | 显式 `access: "read"`，plan 档可用 |

**非目标**：不做用户级鉴权（那是 proxy/部署令牌的职责）、不做审计日志落库（只发遥测）、不做 CSRF token（同源 + 本地优先部署，记入风险）。

### 2.2 契约变更（app-sdk）

```ts
// AppHttpHandler 增补一个**效果分类**轴（与 scope 正交）
export type AppHttpAccess = "read" | "write";

export interface AppHttpHandler {
  method: AppHttpMethod;
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<Response> | Response;
  /**
   * 效果分类：缺省按 method 推断（GET/HEAD=read，其余=write）。
   * 只读的 POST 端点（如物化预览）必须显式声明 "read"，否则默认视为写。
   */
  access?: AppHttpAccess;
  /** 可用轮次档：direct(缺省)=任意档；plan=仅规划档；execute=仅构建档 */
  scope?: "direct" | "plan" | "execute";
}

// 权限词汇新增一项（十处同源的标签表一并补）
export type AppPermission = ... | "app.rest.write";   // 展示名：「调用应用自定义 REST 写接口」
```

**为什么用两个轴而不是一个**：`scope` 是"什么时候允许"（轮次语义），`access` 是"做了什么"（效果）。混在一个枚举里会让"plan 档 + 只读"这类组合无法表达，而它恰恰是最常见的组合。

### 2.3 判定算法（catch-all 内，顺序固定）

```
gate0  registered?           否 → 404 app_not_found
gate1  enabled?              否 → 403 app_disabled
gate2  handler matched?      否 → 404 route_not_found
gate3  mode = resolveMode(req)                       // header: x-ginkgo-mode ∈ {plan,build}；缺省 build
gate4  scope 过滤:  scope==="plan" 且 mode!=="plan"   → 403 code=mode_restricted
                    scope==="execute" 且 mode==="plan" → 403 code=mode_restricted
gate5  access 生效: access ?? (method==="GET" ? "read" : "write")
gate6  权限判定: 仅当 app.manifest.permissions 已声明（第三方/已确认）且 access==="write"
                 → 需 permissions.includes("app.rest.write") 否则 403 code=permission_denied
gate7  dispatch（现有逻辑）
```

**关键不变量（写进注释与测试）**：

1. **方法即默认写**：省略 `access` 的 POST/PUT/PATCH/DELETE 一律按写处理——第三方无法靠"忘记声明"绕过。
2. **受信内置应用零回归**：`permissions` 未声明时 gate6 恒真（与工具面 `filterToolsByPermission` 同一哲学，避免首带应用行为漂移）。
3. **客户端只能收窄**：`x-ginkgo-mode` 只能把请求变得更严格（plan 档下禁写）；即使被伪造成 `build`，真正的安全边界仍是 gate6 的权限判定。反过来，服务端不得用该 header **放宽**任何限制。
4. **拒绝必须可诊断**：403 响应体带 `{ error, code }`，`code ∈ {app_disabled, mode_restricted, permission_denied, route_not_found}`（前端据此给文案，而不是猜 HTTP 状态）。

### 2.4 协议：档位从哪来

`x-ginkgo-mode: plan | build`（`AppHttpRequest` 增加只读字段 `mode`，供 handler 自用）。

- **前端**：`useDashboards(mode)` 从 `interactionMode` 取值并注入请求头；其余应用自定义请求同理（约定写进 integration guide）。
- **服务端**：只做 gate4/6，不试图"猜"档位；缺失即 `build`（与 `permissionForMode(undefined) === "full"` 一致）。
- **为什么不从 session 推断**：`SessionRecord.planMode` 是"先出思路"的**偏好**，不是某一轮的实际档位；真实档位只存在于 analyze 请求体。用它推断会产生"偏好 plan 的用户整个会话都写不了"的错觉。

### 2.5 首带应用标注（一次性，全部显式）

| handler | access | scope | 备注 |
|---|---|---|---|
| `GET dashboards` / `GET dashboards/:id` / `GET methodology` | read（推断） | direct | |
| `POST dashboards` / `PUT` / `DELETE` / `POST :id/refresh` / `POST :id/save-as-template` / `POST from-template` | write（推断） | direct | 刷新会改 dsl，属写 |
| `POST dashboards/preview-query` | **read**（显式） | direct | 只读物化；plan 档需可用 |

> 这批标注本身就是文档：`access:"read"` 出现在 POST 上时，就是"这里有一个只读写方法"的信号。

### 2.6 观测

新增遥测事件（`TelemetrySink` 既有通道，不新建 sink）：

```json
{ "type": "warn", "code": "APP_HTTP_GATED", "detail": "appId=evil method=DELETE pattern=dashboards/:id code=permission_denied" }
```
只在**拒绝**时发（放行路径保持零日志，避免热路径噪声）。

### 2.7 测试计划（TDD，先写红）

1. catch-all 单测矩阵：`{ 未注册, 停用, 无 handler, 方法不符, plan 档 + write, plan 档 + read, build 档 + write, 第三方缺权限, 第三方有权限 }` × 断言状态码 + `code`。
2. 默认写推断：省略 `access` 的 POST 在第三方缺权限时 403（防"忘记声明"绕过）。
3. 首带不回归：analytics 全部 10 个 handler 在**未声明 permissions** 下 build 档全通、plan 档仅 read 通过（含 `preview-query`）。
4. 标注完整性守卫：扫描 `httpRoutes.getEnabled().server.httpHandlers`，要求"任何非 GET 且未显式 `access` 的 handler 必须属于白名单"（防新写接口漏标注）。
5. 协议测试：带 `x-ginkgo-mode: plan` 的写请求 403；不带 header 的写请求 200。

### 2.8 兼容与迁移

- **纯增量**：`access`/`scope` 都是可选字段；不标注 = 当前行为（除第三方写接口，见下）。
- **唯一的破坏性变化**：已声明 `permissions` 的第三方应用，其写接口在未获 `app.rest.write` 时由"可调"变 403。当前仓内无此类应用（首带五个都未声明 permissions），风险窗口为零；写进 CHANGELOG 与 integration guide。
- 安装握手：`app.rest.write` 进 `APP_PERMISSION_LABELS` 后，安装确认 UI 自动多一项（无需改 UI）。

### 2.9 备选与否决理由

| 备选 | 否决理由 |
|---|---|
| 只用 `scope`（mode）做闸门 | mode 由客户端断言，等于让被保护方自己决定是否受保护 |
| 宿主维护「路径 → 是否只读」的静态表 | 宿主重新获得应用领域语义，违反底座原则 3 |
| 每应用独立的 bearer/会话令牌 | 需要引入身份模型；与 proxy 的可选令牌语义冲突；记为后续（若做多用户） |
| 由 handler 自己声明"我需不需要权限" | 那就是现在 `scope` 预留位的翻版，没有强制力 |

### 2.10 风险

- **漏标注**：靠 2.7-4 的扫描守卫兜底（缺省按 write 是安全侧）。
- **前端漏传 header**：只影响"能否更严格"，不影响安全；但会导致 plan 档下写操作 400/403 的体验问题——加一条客户端测试断言 `useDashboards` 的请求头。
- **误伤**：`app.rest.write` 若未来被用于首带应用，需先在 `config/apps.json` 声明 permissions（当前未声明 = 不过滤），文档要写明升级步骤。

---

## 3. 方案 B：安装产物瘦身评估（含实测）

### 3.1 实测现状（本次真跑，`tsup` 产物，未压缩）

| 应用 | 现 install.js | 若已发布 L2 external | 降幅 |
|---|---|---|---|
| app-analytics | 1.23 MB | 1.08 MB | −12% |
| app-design | 1.37 MB | 0.76 MB | −45% |
| app-general | 1.87 MB | 0.96 MB | −49% |
| app-ppt | 1.87 MB | 0.93 MB | −50% |
| app-video | 1.44 MB | 0.82 MB | −43% |
| **合计** | **7.78 MB** | **4.55 MB** | **−42%（−3.23 MB）** |

配套数据：

- **种子 tarball 实际分发体积**（gzip）：合计 **3.92 MB**（analytics 0.98 / ppt 1.06 / general 0.75 / video 0.63 / design 0.51）。
- **L2 包 dist 体积**（改 external 后必须由 runtime/plugins 树提供，**各一份**）：app-sdk 56K · models 100K · chart-spec 40K · datasources 264K · components 576K · harness-core 808K · sandbox 148K · llm 112K · diagram 532K · web 36K = **2.67 MB**（未压缩）。

> 换算到 gzip 口径：seed tarball 约节省 ~1.2 MB，L2 包补进 runtime 约 +0.8~1.0 MB → **净节省约 0.2~0.4 MB**。

### 3.2 关键约束（设计期实证，必须写进决策）

**CLI runtime 里没有 `@ginkgolab/*`**：

```
packages/ginkgo-cli/runtime/node_modules/@ginkgolab → 不存在
packages/ginkgo-cli/runtime/node_modules/.pnpm    → 无 ginkgolab 条目
可用：runtime/packages/ginkgo-diagram（资产镜像，唯一例外）
```

这解释了为什么"全内联"是当前唯一可行的自包含策略：种子包声明的 `@ginkgolab/*` 依赖**在运行期根本不存在**，靠构建期内联满足。

> **设计期发现的真实缺陷（已修）**：本轮给种子预装加"硬依赖缺失即失败"后，这条规则对 `@ginkgolab/*` 误判——每个种子都会被记成"依赖闭包不完整"，但因为物理安装已成功、bootstrap 仍能从 plugins 树载入（内联产物不需要外部 L2），`/api/apps` 依旧显示 5 个应用，故障被完全掩盖。修法：`linkDependencyClosure` 跳过 `@ginkgolab/*`（Tier 2 内联，运行期不需要），`@ginkgolab/diagram` 例外（走 runtime 资产镜像）；并给 `cli:smoke` 加**计数断言**（`installed=N skipped=0 failures=0`），而不只是"日志出现过"。

### 3.3 三个候选

| 方案 | 内容 | 收益 | 代价 |
|---|---|---|---|
| **B1 维持现状**（推荐） | `noExternal: /^@ginkgolab\//`，全内联 | 零运行期依赖；三起快照漂移事故的根因被结构性消除 | install 产物 7.78 MB；种子 3.92 MB |
| **B2 全量 external** | 已发布 L2 走 external + 声明 dependencies；runtime 必须一并携带 L2 | 去重（5 份 → 1 份）、install 快一半、单例语义更正 | 净体积收益仅 0.2–0.4 MB；**重新引入"runtime/plugins 必须携带正确版本"的耦合**，正是 §1.2 事故的形态 |
| **B3 定向 external** | 只对 `harness-core`/`datasources`/`diagram` 放开 | 保留 UI 内联（tree-shaken 后本就小），去掉三块大头 | 仍需 runtime 携带这 3 个包；diagram 资产特例不消失 |
| **B4 bundle 归因后定向瘦身** | 用 esbuild `metafile` 定位每个 install.js 的体积构成，处理"为一个小功能拖进整包"的入口（如 `@ginkgolab/components/server` 被 analytics 全量引入） | 不减自包含性，只减无用代码 | 需要逐应用分析；收益待测（PPT/general 的内联大头是 diagram+pptxgenjs+组件库，可能只有 10–20%） |

### 3.4 建议与重估触发条件

**建议：维持 B1，先做 B4 的归因测量，不做 B2/B3。**

理由：B 的动因原本是"包太大"，但数据显示①gzip 后净收益 < 10%，②去重的语义收益（单例一致）在"每应用只跑自己那份"的当前部署形态下并不真实存在，③代价是把"零漂移"这一刚刚用事故换来的性质交易掉。

**重估触发条件**（任一成立再回来看 B2/B3）：
- 首带应用数量 ×3（内联总量线性增长，而 L2 只增一次）；
- CLI 安装时长成为用户可感知问题（当前首启 ~秒级）；
- 出现"同一 app 在 npm 消费者与 CLI 两种形态行为不一致"的可归因事故。

### 3.5 若采纳 B2/B3 需要的改动面（预置清单）

1. **tsup**：`noExternal` 从 `/^@ginkgolab\//` 改为"仅未发布包"，并**从 `scripts/published-packages.mjs` 程序化推导**（不再手工），diagram 保留 external。
2. **依赖声明**：确认 5 个 app 的 `package.json` 已声明全部被 external 的 L2（当前已声明，见附录 B）。
3. **CLI 分发**：`assemble-cli` 必须把 L2 包纳入 runtime 的 hoisted `node_modules`（当前被内联剔除），否则种子预装闭包链接会缺包——即把 §3.2 的"实证约束"从"不存在"变成"必须存在且版本一致"。
4. **一致性守卫**：新增"app 声明的 L2 版本 == CLI runtime 携带版本"断言，否则跨版本混用会在运行期才炸。
5. **冒烟**：`pkg:smoke`（npm 消费者）与 `cli:smoke`（种子）双跑；后者需新增"L2 版本一致"断言。
6. **文档**：`docs/single-app-model-plan.md` §3.1 Tier 2 行再次改写（说明"全内联 → 定向 external"的迁移与理由）。

### 3.6 风险

- 最严重的不是体积，而是**回归事故形态**：B2 之后"plugins 树缺一个 L2"就会重现 diagram 类静默故障——而这次我们有 `cli:smoke` 闭包探针与种子计数断言，风险可控但性质变了（从"结构性不可能"变成"靠 CI 拦住"）。
- `diagram` 无论 B1/B2 都保留资产镜像特例，B 不会简化它。

---

## 4. 方案 C：应用清单单一事实来源

### 4.1 现状：同一事实有 4 处表示，且**已经漂移**

| # | 位置 | 内容 | 谁消费 |
|---|---|---|---|
| 1 | [defaultAppsConfig.ts](../src/lib/apps/defaultAppsConfig.ts) | id / name / package / seeded | 首启种子、客户端 dev 通道（[workspaceAppsClientDev.ts:43](../src/lib/apps/workspaceAppsClientDev.ts#L43)）、registry 默认构造 |
| 2 | [workspaceAppsClientDev.ts](../src/lib/apps/workspaceAppsClientDev.ts) / [workspaceAppsInstallDev.ts](../src/lib/apps/workspaceAppsInstallDev.ts) | 包名 → 静态 import（bundler 静态分析必需） | dev 两侧注册 |
| 3 | [seeds/apps.json](../packages/ginkgo-cli/seeds/apps.json) | 种子条目（含 `permissions`） | `assemble-cli` 打包种子 |
| 4 | 各应用 `manifestMeta.ts` | id / name / description / version | 运行期展示与协商 |

**证据（不是假设）**：

- `config/apps.json` 里 `video` 有 `permissions: [workspace.write, shell.execute, network.outbound]`，而 `DEFAULT_APPS_CONFIG` 里**一个 permissions 都没有**（`grep -c permissions defaultAppsConfig.ts` → 0）。⇒ 全新环境（无 config）与升级环境的能力声明不同；前者会让 video 落到"未声明 = 受信不过滤"，与 `toolPermissions` default deny 的意图相反。
- 显示名三处不同步：apps.json/`defaultAppsConfig` 写「智能数据分析」，应用 manifest 写「**智能数据分析师**」。
- 两份 dev 映射的键集靠守卫测试兜（[architecture-guards.test.ts:344](../src/lib/architecture-guards.test.ts#L344)）——守卫能拦住漂移，但拦不住"新增应用要改 3 个文件"的成本。

### 4.2 设计：一份 catalog + 生成物

新增**唯一事实来源**（tracked，且不能放 `config/`——它被 gitignore）：

```jsonc
// packages/apps/apps.catalog.json
{
  "schemaVersion": 1,
  "apps": [
    {
      "id": "video",
      "package": "@ginkgolab/app-video",
      "seeded": true,
      "permissions": ["workspace.write", "shell.execute", "network.outbound"],
      "devChannel": true,          // 参与 dev 源码通道双面映射
      "installEntry": true         // 必须有 dist/install.js（种子/发布前置）
    }
  ]
}
```

**刻意不放进 catalog 的字段**（避免第二份真相）：

- **显示名/描述/图标**：来自应用自身 `manifestMeta`；生成器在构建时读取并**校验**catalog 是否与之一致（不复制）。
- **版本**：来自各 `package.json`。
- **enabled**：运行期用户态，不进 catalog（catalog 只表达"平台预装集合"）。

### 4.3 生成物与命令

```
pnpm apps:sync     # 生成（幂等）
pnpm apps:check    # 校验（CI 门禁；有漂移即非零退出）
```

生成器 `scripts/apps-sync.mjs` 产出三份**已提交**文件（提交是为了让干净 checkout 可直接构建/发布，不依赖"先跑生成器"）：

| 产物 | 内容 |
|---|---|
| `src/lib/apps/generated/appsCatalog.gen.ts` | `DEFAULT_APPS_CONFIG`（含 permissions）；**唯一**定义位置 |
| `src/lib/apps/generated/workspaceApps.gen.ts` | **两份 dev 映射放在同一文件里**：`CLIENT_APPS` / `INSTALL_APPS` 由同一个 catalog 数组驱动 ⇒ 键集相等**由构造保证**，不再需要守卫 |
| `packages/ginkgo-cli/seeds/apps.json` | 种子条目（与 config/apps.json 同构，`assemble-cli` 现有投影逻辑保留） |

`defaultAppsConfig.ts` / 两个 `workspaceApps*.ts` 退化为 re-export 薄壳（保留既有 import 路径，避免大面积改调用点），并在文件头注明"generated，勿手改"。

### 4.4 守卫

1. `apps:check` 进 `pnpm verify`（lint 之前），失败信息直接给出"跑 `pnpm apps:sync`"。
2. 保留并升级现有守卫：`packaging-guards` 的"seeds/apps.json 与 config 一致"改为"与 catalog 投影一致"。
3. 新增：catalog 里每个 `package` 必须能在 workspace 找到目录且 `package.json.name` 匹配；`installEntry: true` 的必须声明 `dist/install.js` 出口。
4. 新增：catalog 的 `permissions` 若存在，必须 ⊆ `AppPermission` 词汇（防拼写漂移导致的静默失效）。

### 4.5 迁移步骤（可回滚，提交保持绿）

1. 写 catalog（内容 = 当前 `config/apps.json` 的种子投影，**含 video permissions**），跑 `apps:sync` 生成三份产物。
2. 把三处手工定义改成 re-export 薄壳；`pnpm verify` 全绿。
3. 修正漂移：`DEFAULT_APPS_CONFIG` 的 analytics 显示名改成 manifest 的「智能数据分析师」——**或**反过来（需要产品确认，见 §7）。
4. 接 `apps:check` 到 verify；补守卫。
5. 回滚：revert 即回（生成物是普通提交文件）。

### 4.6 风险与非目标

- **风险**：生成物被手改（必须有 `apps:check` 才能发现）；`config/apps.json` 的既有用户态（用户禁用某应用）不得被 sync 覆盖——sync **只写 seeds 与代码常量**，绝不触碰运行期 config。
- **非目标**：不做"应用市场远程目录"（那是 roadmap 的事）；不改 `apps.json` 运行时 schema；不把版本号纳入 catalog。

---

## 5. 实施顺序与依赖

```
C（清单）    ── 独立，可与 A 并行（纯代码生成 + 守卫）
A（门禁）    ── 独立；但建议在 C 之后，因为 A 的"标注表"要写进 catalog 之外的 httpHandlers，
                且 C 先落地能让"新增应用"成本最低
B（瘦身）    ── 仅做 B4 归因测量；B2/B3 需 §3.4 的触发条件成立后才立 ADR
```

建议批次：

| 批次 | 内容 | 验收 |
|---|---|---|
| P6-1 | C：catalog + 生成器 + 三产物 + 守卫 + 漂移修正 | `pnpm verify` 全绿；`apps:check` 在 CI 里能拦住手改 |
| P6-2 | A：契约 + catch-all 三层判定 + 10 个 handler 标注 + 前端 header | 单测矩阵 + 首带不回归 + 漏标注守卫 |
| P6-3 | B4：`metafile` 归因报告（只产出数据与结论，不改构建） | 报告落 `docs/`，给出"是否有值得做的定向瘦身"结论 |

---

## 6. 验收门禁（三项通用）

1. `pnpm lint` / `typecheck` / `test` / `build` 全绿（含新增守卫与矩阵测试）。
2. `pnpm pkg:verify`（产物出口、种子 sha256、private 透传）。
3. `pnpm cli:assemble` + `pnpm cli:smoke` 双场景，且**种子计数断言** `installed=5 skipped=0 failures=0`。
4. `pnpm pkg:smoke`（A 改动了安装形态的 client 契约消费方；B 若动构建则必跑）。
5. 文档同步：`app-integration-guide.md` §4.13（写清 `access`/`scope`/`x-ginkgo-mode` 协议）、`single-app-model-plan.md`（C 的清单机制、B 的结论）。

---

## 7. 开放问题（需拍板）

1. **`app.rest.write` 的粒度**：一个笼统的"写 REST"够用，还是要按资源细分（`app.data.write` / `app.config.write`）？建议先用一个，等真实第三方出现再拆。
2. **显示名的权威源**：catalog 里的名字与 manifest 冲突时听谁的？建议 **manifest 为准**（它是应用自述），catalog 不存名字——但那意味着生成 `apps.json` 时要能读到 manifest（需在生成器里解析 `manifestMeta.ts`，代价是生成器要能 import TS）。
3. **plan 档禁写是否要"软提示"而不是 403**：例如 200 + `{ blocked: true, hint }` 让前端弹"切到构建档"？建议 403 + code，前端负责引导（与现有 4xx 语义一致）。
4. **B 是否现在就结案**：建议以本文件 §3 作为决策记录（"评估后维持 B1"），B4 只产出报告不实施。
5. **catalog 是否允许非种子条目**（未来平台预置但非 CLI 分发的应用）？建议 `seeded: false` 合法，但 devChannel/installEntry 需显式。

---

## 附录 A：本次测量的复现方式

```bash
# 现状体积
ls -l packages/apps/*/dist/install.js
# 试验：把已发布 L2 设为 external（只内联 app-*），重建后对比
#   noExternal: [/^@ginkgolab\/app-/, "zod", "ai"]
cd packages/apps/app-general && npx tsup
# 种子分发体积（gzip）
ls -l packages/ginkgo-cli/seeds/apps/*.tgz
# L2 单份 dist
du -sh packages/ginkgo-*/dist
```

## 附录 B：L2 external 化的依赖前提（现状核对）

| 应用 | 已声明的 `@ginkgolab/*` 依赖 | 结论 |
|---|---|---|
| app-general | app-sdk, components, diagram, sandbox, web | 齐全 |
| app-design | app-sdk, harness-core, sandbox | 齐全 |
| app-analytics | app-sdk, chart-spec, components, datasources | 齐全 |
| app-ppt | app-sdk, components, diagram, harness-core, sandbox | 齐全 |
| app-video | app-sdk, harness-core, sandbox | 齐全 |

⇒ B2/B3 的**声明面**已具备，缺的只是 CLI runtime 的物理携带与版本一致性守卫（§3.5-3/4）。

## 附录 C：与既有 ADR 的关系

- 本文件不修改 Phase 1–5 的结论；A 是"§3.3 计划中承诺、当时标为预留位"的那部分的落地设计；B 是对 §3.1 Tier 2 规则的再评估；C 是对"四份表示"问题的收尾（§1.3 提出的根因之一）。
- 若 B 将来被采纳，需要新增一条 ADR（Tier 2 规则变更），而不是只改表格。
