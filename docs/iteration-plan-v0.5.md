# 下期迭代计划（v0.5）：架构债务清偿 + 应用支持面补全

> **定位**：本文是下期迭代的**调度层**——范围、优先级、排期、验收、回滚。D 系列工作项的详细设计在 [architecture-debt-remediation-plan.md](architecture-debt-remediation-plan.md)（不复制，防两份事实来源）；S 系列（应用支持面）是新增设计，详设即本文 §4。
>
> 版本说明：v0.5 是下个 minor 周期的**代称**，实际版本号以发布节奏为准（`pnpm pkg:bump`，tag 驱动）。读者是本仓库开发者，中文单份。

## 0. 迭代目标

一句话：**把「隐性的平台能力」契约化，把「该有的服务句柄」补齐**——结构债清偿（投影/状态/边界）与应用支持面（工具装配/存储/可观测/客户端调用）合并为一个迭代，全部走「契约先行」通道落地。

可量化验收（迭代完成的定义）：

1. `pnpm verify` 全绿 + 本计划 §7 各项验收点全过；
2. app-sdk 新增契约面（`AppClientData`/`pickClientData`/`./storage`/`./testing`）随包发布，`app-general` 与外仓三应用在 ABI 不变前提下全部可用；
3. 新权限词汇进入能力目录（一源三投影：app-sdk → CLI `capabilities` → 文档）；
4. 守卫体系净增 7 条且全部登记 guards-manifest（K1–K4、dev 双面同源断言、文档路径断言、guards-manifest 元守卫自身）。

## 1. 范围总览

| 项 | 名称 | 来源 | 档位 | 硬依赖 | 预估 |
|---|---|---|---|---|---|
| D1 | 客户端契约数据面/运行时面建模 | remediation §2 | P0 | 无 | 2–3d |
| D2 | 应用配置/运行态分离（apps-state.json） | remediation §3 | P1 | 无 | 1–2d |
| D3 | 内核与能力边界机械化（K1–K4） | remediation §4 | P1 | 无 | 1d |
| D4 | 守卫清单 + 文档守卫扩面 + 校验三档收敛 | remediation §5 | P2 | 无 | 1–1.5d |
| D5 | 速修包（analyzeRuntime / 注释 / IIFE 导出面） | remediation §6 | P3 | 无 | 0.5d |
| **S1** | **能力工具组合器（@ginkgolab/app-kit）** | 本文件 §4.1 | P0' | K2 白名单预留 | 2d |
| **S2** | **应用私有存储（./storage + ctx.storage）** | 本文件 §4.2 | P1' | 新权限词汇 | 2d |
| **S3** | **客户端 shim api（__GINKGO_RUNTIME__.api）** | 本文件 §4.3 | P1' | D1 步骤 1 | 1d |
| **S4** | **ctx.logger / createAppLogger** | 本文件 §4.4 | P2' | 无 | 1d |
| **S5** | **MCP 只读句柄（ctx.mcp.listTools）** | 本文件 §4.5 | P2' | mcp.access 词汇 | 0.5–1d |
| **S6** | **测试套件 + locale 指令助手** | 本文件 §4.6 | P3' | 无 | 0.5d |

缺口映射（上轮应用支持面分析 → S 项）：缺口 1→S2、缺口 2→S1、缺口 3→S5、缺口 4→S4、缺口 5→S3、缺口 6/7→S6。

## 2. 轨道一：架构债务清偿（D 系列）

执行范围与设计全文见 remediation-plan 对应章节，此处只登记**本迭代的执行边界**：

| 项 | 本迭代做什么 | 明确推迟 |
|---|---|---|
| D1 | 步骤 1–3：app-sdk 类型层 → app-general 试点（含 toolRenderers 缺口修复）→ 宿主简化 | 步骤 4（外仓三应用跟进）绑定下个 npm 发版窗口，不阻塞本迭代收口 |
| D2 | 全部：状态分离 + 投影白名单化 + 一个版本兼容读窗口 | — |
| D3 | 全部：K1–K4 落地（**K2 白名单须预留 S1 的 app-kit 聚合位**，见 §4.1） | 规则 warn→error 转正按一个 minor 过渡，可跨迭代 |
| D4 | guards-manifest + 文档路径断言 + `validateAppDefinition` 三档 | import 形态守卫批量迁移 eslint 仅做 K1/K2 覆盖的增量部分 |
| D5 | 全部（analyzeRuntime 抽取、registry 注释、IIFE 导出面若 D1 未先行） | — |

## 3. 轨道二：应用支持面（S 系列）设计原则

四条判据（裁决 S 系列一切新接缝）：

1. **领域中立**：服务描述不出现任何应用语义；语义仍由应用经四接缝注回。
2. **一份实现**：两个应用各自实现必漂移的东西（存储布局、日志格式、React 实例）只写一份。
3. **默认安全**：触碰用户数据/平台磁盘区的句柄必须过 `manifest.permissions` 词汇，未声明 = 通道缺席（default deny 与 toolPermissions 同哲学）。
4. **子出口先行**：node-only 能力走 app-sdk 子出口（`./secrets` 先例：主入口保持 client-safe），客户端能力走 shim 增量字段。

兼容纪律：S 系列全部为**增量契约**——新通道一律 optional，旧应用零改动零回归；`AppClientContract` 与 `__GINKGO_RUNTIME__` 只增不破，ABI 保持 1。

---

## 4. S 系列详细设计

### 4.1 S1：能力工具组合器 `@ginkgolab/app-kit`

**动机**：app-general 的 `getGeneralTools` 手工装配 sandbox + browser + diagram + web（会话作用域、权限裁剪、prompt 段聚合），每个应用都会重做一遍且必然漂移。**工具装配是「机制」不是「语义」，应一份实现。**

**包定位**：新 L2 聚合包（第 13 个 workspace 包），**唯一允许 import 全部能力包的聚合位**——K2（能力互斥）规则落地时须把 app-kit 写进白名单：`能力包互不 import；app-kit 单向聚合能力包`。发布登记三件套同步（package.json exports / tsup entry / `published-packages.mjs`，包数 12→13）；闭包供给登记 `RUNTIME_SUPPLIED_L2`（npm 安装态由运行时闭包供给）。

**契约形态**（app-sdk 只放 spec 类型，零依赖反向）：

```ts
// @ginkgolab/app-sdk（spec 类型，isomorphic）
export interface CapabilityToolsetSpec {
  sandbox?: "full" | "readonly" | false;
  browser?: "core" | "all" | "readonly" | false;
  web?: boolean;
  diagram?: boolean;
  /** v1 不含 datasources：requiresDataTools 类应用的深域装配继续应用自持 */
}

// @ginkgolab/app-kit（实现）
export async function composeCapabilityTools(
  ctx: AppServerContext,
  spec: CapabilityToolsetSpec
): Promise<ComposedToolset>;

export interface ComposedToolset {
  tools: Record<string, unknown>;
  /** 聚合后的 prompt 段（sandbox/browser/web/diagram 各包 prompt 出口同源拼接） */
  promptSection: string;
  /** 建议的 toolPermissions 映射（应用合并进自己的 server 契约） */
  toolPermissions: Record<string, AppPermission>;
}
```

**预接线职责**（这是 kit 的价值所在）：sandboxDir 取 `ctx.workspace.sandboxDir`（spec 要求 sandbox 而 `needsWorkspace` 未声明 → 构装期抛错，spec/声明失配早暴露）；browser 会话作用域按 `ctx.sessionId` 隔离；readonly 档在装配层裁剪（与现权限档同语义）；prompt 段与工具集**同源派生**（杜绝两处手写漂移）。

**应用侧消费形态**：

```ts
// app 的 server/index.ts
const kit = await composeCapabilityTools(ctx, { sandbox: "full", browser: "core", web: true, diagram: true });
// getTools 返回 kit.tools；buildSystemPrompt 追加 kit.promptSection；toolPermissions 合并 kit.toolPermissions
```

**验收**：app-general 改用 kit 后 `pnpm verify` + dev/install 双形态冒烟；kit 单测覆盖 spec 失配抛错与 readonly 裁剪；`ginkgo capabilities` 目录出现 app-kit 条目。

### 4.2 S2：应用私有存储 `./storage` + ctx.storage

**动机**：跨会话的应用状态（收藏库、模板、偏好）无契约声明位，analytics 只能手搓存储；放任下去应用会把文件写进 plugins 树或宿主 data 区，破坏存储纪律（守卫「源码不得 import 运行期目录」管不到运行期写入）。

**契约形态**（完全复刻 `./secrets` 先例：node-only 子出口、主入口 client-safe、磁盘布局单实现）：

```ts
// @ginkgolab/app-sdk/storage（子出口，import node:fs）
export function createAppStorage(opts: { appId: string }): AppStorageChannel;

export interface AppStorageChannel {
  /** 单文档 JSON collection，原子写（同 jsonCollectionStore 模式） */
  collection<T>(name: string): {
    get(): Promise<T | undefined>;
    set(value: T): Promise<void>;
    update(fn: (prev: T | undefined) => T): Promise<T>;
  };
}
```

- **路径监狱**：`<GINKGO_HOME>/data/apps/<appId>/<collection>.json`；collection 名校验同 secrets `GROUP_PATTERN`；appId 由 `package-resolution` 校验，拒绝路径符。
- **权限词汇**：新增 `AppPermission` 枚举 `app.storage` + `KNOWN_APP_CAPABILITIES` 同步扩充；**未声明权限 → ctx.storage 缺席、createAppStorage 抛错**。
- **注入路径**：与 `sessions` 通道同款——`AppServerContext` / `AppActionContext` 增 optional `storage?`，宿主装配时注入；httpHandlers 是静态数组拿不到 ctx，应用在模块顶用 `createAppStorage` 自建（同一实现，闭包供给已含 app-sdk）。
- **卸载策略（v1）**：卸载应用**保留** `data/apps/<appId>/`（用户数据），`app-integration-guide` 写明手动清理路径；自动 wipe 留给 uninstall 选项迭代。

**验收**：路径逃逸负测（`collection("../x")` / 恶意 appId）；未声明权限抛错；原子写并发测试；capabilityCatalog 三投影同步守卫绿。

### 4.3 S3：客户端 shim api `__GINKGO_RUNTIME__.api`

**动机**：宿主→应用有签发 `request`；应用→宿主却是各 IIFE 手写 dispatchAction 的 URL/头/错误处理。

**契约形态**：

```ts
// app-sdk contracts/client.ts 的 GinkgoClientRuntime 增量字段（只增，不 bump ABI）
interface GinkgoClientRuntime {
  // ...现有字段不动
  /** 绑定应用后返回类型化宿主调用客户端（loader 注册插件时调用） */
  api(appId: string): {
    action(name: string, payload?: Record<string, unknown>): Promise<unknown>;
    refreshArtifact(artifactId: string): Promise<AppArtifactRefreshVerdict>;
    listArtifacts(): Promise<AppArtifactItem[]>;
  };
}
```

- 绑定式设计：loader 在加载某应用 client-entry 时持 appId，`api(appId)` 返回闭包客户端；错误形状归一（网络/404/500 → 统一 `{ ok:false, code, message }`）。
- 增量兼容策略：插件侧使用前 `typeof __GINKGO_RUNTIME__.api === "function"` 探测（旧宿主 + 新插件 = 优雅降级为自带 fetch）。**shim 演进纪律固化**：只增字段 = 兼容不 bump；改形状/删字段 = bump ABI。
- 依赖：D1 步骤 1 的类型层先行（api 的返回类型引用 artifacts 契约）。

**验收**：app-general ArtifactViewer 内一个真实调用改走 `api()`；旧宿主 + 新插件降级路径单测。

### 4.4 S4：`ctx.logger` / `createAppLogger`

```ts
// @ginkgolab/app-sdk/logger（node-only 子出口）
export function createAppLogger(opts: { appId: string }): AppLogger;
interface AppLogger { info/warn/error(msg: string, data?: unknown): void; }  // NDJSON
```

- 落盘 `<GINKGO_HOME>/logs/apps/<appId>.log`，NDJSON 自动带 `appId/sessionId/ts/level`；10MB × 5 文件轮转。
- **不设权限**（刻意对比 S2）：日志不含用户授权数据、写入量有轮转上界——保持零摩擦；越界（日志里写秘密）属应用自责 + 文档红线。
- ctx 注入同 S2 通道；httpHandlers 场景模块顶自建。

### 4.5 S5：MCP 只读句柄 `ctx.mcp`

```ts
interface AppMcpChannel {
  listTools(sourceId: string): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>>;
}
```

- v1 **只读**：宿主从 harness-core `MCPClientManager` 连接池取元数据注入 ctx（`mcp.access` 权限门控）；应用据此在 prompt 里精确渲染可用 MCP 工具（替代今天的 `activeSources` 字符串摘要——后者保留，ctx.mcp 是升级通道）。
- 句柄级工具合并（应用把 MCP 工具并入自己的 getTools）**不做**（§6 反向清单）。

### 4.6 S6：测试套件 + locale 指令助手

- `@ginkgolab/app-sdk/testing` 子出口：`createMockServerContext(opts)`（可注入临时 workspace 目录/ sessionId/locale）、`createMockActionContext`；app-build 模板附带示例 `*.test.ts`（脚手架创建即可跑）。
- app-sdk 主入口加 `localeDirective(locale?, outputLocale?): string`（纯函数，isomorphic）——把「按语言追加输出指令」从各应用 prompt 里抽出来。

## 5. 里程碑与排期（四周）

| 周 | 内容 | 出口物 |
| --- | --- | --- |
| **W1**（✅ 2026-12-21） | D5 速修包 → D3 边界机械化（K1–K4，K2 含 app-kit 预留位，warn 档）→ D4 guards-manifest + 文档守卫扩面 → S1 app-kit v1 | 第 13 个包落地；app-general 可切 kit（暂不切） |
| **W2**（✅ 2026-12-21） | D2 状态/配置分离 → S2 storage（含权限词汇）→ S4 logger | apps-state.json 上线；投影白名单化；新权限进目录 |
| **W3**（✅ 2026-12-21） | D1 步骤 1–3 投影建模 → S3 shim api → S5 MCP 只读 → validateAppDefinition 三档（D4 后半） | 宿主补丁模块收敛；客户端调用面契约化 |
| **W4**（✅ 2026-12-21，发版动作待指令） | app-general 全面切换（kit + logger 实战验证；storage 权限声明涉工具门禁语义，推迟至独立产品决策）→ S6 测试套件 → 全量回归（`pnpm verify` + `cli:assemble` + `cli:smoke`）→ 文档同步 → `pkg:bump` 0.5.0 → tag 发版 | 0.5.0 发布；外仓跟进窗口开启（D1 步骤 4） |

并行度：W2 与 W1 尾段、W3 内 D1 与 S3/S5 均可两人并行；关键路径是 **W3（D1 阻塞 S3）** 与 **W4 的实战切换**（新契约全部经过一个真实应用闭环验证后才发版）。

## 6. 明确不做（继承 remediation §10 + 支持面反向清单）

| 不做 | 理由 | 重启条件 |
|---|---|---|
| ABI 2 / 运行时面 keyed reshape | 外仓重编译发版成本 > 收益 | 下次必须 bump ABI 时捆绑 |
| 模型直连侧通道（ctx.llm） | 成本逃逸 + 绕开治理 | 永久反向清单，除非出现可信的预算内场景 |
| 跨应用调用 / 服务发现 | 提前锁定错误边界 | 生态阶段立项时 |
| 定时/延迟任务 | 平台自身无调度器 | 出现真实应用需求并评审 |
| MCP 句柄级工具合并 | 只读目录已满足 prompt 渲染 | 应用声明真实需求 |
| datasources 进 kit v1 | requiresDataTools 应用装配是深域逻辑 | 第二个数据类应用出现且装配形状收敛 |
| planConfirm 结构化标记协议（语言无关 marker，patterns 回落） | prose 子串匹配天然随输出语言漂移；已修渲染期无响应式（usePlanConfirmPatterns 订阅），但「发送后切语言」的请求时/渲染时轴错位仍固有——过渡可选消息级轴值（请求时 outputLocale 随消息落盘），根治靠 marker | messageExtensions 消费方 ≥2 或跨语言确认失效事故时 |
| storage 配额/加密 | v1 路径监狱 + 轮转已控风险 | 多租户硬需求出现 |
| 水平扩展接缝 / dependency-cruiser / pluginTree lockfile | 继承 remediation §10（同理由） | 同 remediation |
| env 双词族（`HARNESS_*`/`LLM_*`）收敛 | `LLM_*` 是兼容承诺，envLoader 单点清单已控漂移 | 1.0 大版本窗口退役别名 |
| UiSpec 方言版本字段 / httpHandlers scope 过滤 / 存量守卫全面 AST 化 | 继承 remediation §10（本轮补录的三个 YAGNI 项） | 同 remediation |
| 裸 fs / 裸网络、会话历史写权、跨应用会话上下文 | **永久反向清单**（§3 判据 3「默认安全」承载，不是延期项） | 无 |

## 7. 统一验收门禁

- 全程 `pnpm verify` 唯一合并门禁；每项独立提交。
- 新增守卫 7 条登记 guards-manifest：K1–K4、dev 双面同源断言（D1 步骤 3）、文档路径存在性（D4）、guards-manifest 元守卫自身。
- 守卫自检义务（remediation §4.4 随 D3 执行）：K1/K2/K3 各一条已知违例形状的自检（守卫测自己不失灵）；K4 用临时 fixture 包目录验证元守卫会红。
- D2 附旧 config 降级迁移测试（带运行时字段的旧 apps.json → 搬 state → 兼容读，remediation §3.3）。
- 新权限词汇三投影同步：app-sdk（枚举 + catalog）→ CLI `ginkgo capabilities` → `docs/app-integration-guide.md`（**双语同步义务**）。
- S 系列每项附负向测试（路径逃逸/权限缺席/降级探测）。
- W4 出口加跑：`pnpm pkg:verify` + `pnpm pkg:smoke`（app-kit 新包入列后发布链路必须过）+ seeds 重投（`cli:assemble`，若 D2 已改投影规则）。

## 8. 风险与回滚

| 风险 | 缓解 | 回滚 |
|---|---|---|
| D1 类型重排引发隐性破坏 | 交叉组合字段集合不变，typecheck 是主安全网；每步独立提交 | 单步 revert（无持久化格式变化） |
| apps-state 分离丢审计数据 | 一个版本兼容读窗口；state 丢失可由 config+seeds 重推 | 恢复读合并逻辑 |
| app-kit 聚合包被能力包反向依赖 | K2 白名单只写 app-kit→能力包单向；K4 元守卫盯覆盖 | kit 退化为文档模式（应用回到手工装配） |
| 新权限词汇破坏旧应用安装 | 词汇只增；未声明 = 通道缺席（非拒绝安装） | 词汇保留，通道降级可选 |
| shim api 与旧宿主组合 | 探测式降级（§4.3） | 契约保留，loader 不注册即回归 |
| 外仓窗口错位 | D1 步骤 4 与 S 系列零耦合，0.5.0 照常发版；外仓未跟进期间宿主对旧形态**双读**（remediation 红线 4） | 外仓自行排期 |

## 9. 文档同步义务（发版前 checklist）

- [ ] `AGENTS.md`：五原则示例中的接缝清单（新 ctx 句柄一句话）、守卫清单提及
- [ ] `docs/app-integration-guide.md` + en 镜像：新 ctx 句柄（storage/logger/mcp/api）、app-kit 用法、`app.storage` 权限词汇
- [ ] `docs/architecture-map.md`：§3.2/§5/§7/§10 表更新（新包、新契约、新守卫）
- [ ] `docs/guide/environment-variables.md`：无新增变量则不动（S 系列刻意不引新 env）
- [ ] `docs/architecture-debt-remediation-plan.md`：完成项标记日期
- [ ] `docs/theme-tokens.md`：不受影响，不动

---

*维护约定：本文是 v0.5 迭代唯一调度事实来源；执行中与 remediation-plan 详设冲突时，以详设为准并回改本文排期；里程碑完成后标日期不删条目。*
