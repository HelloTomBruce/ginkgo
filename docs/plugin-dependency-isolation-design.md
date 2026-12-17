# 插件依赖隔离设计：per-app 依赖树与契约白名单闭包

> **状态**：设计定稿（待实现评审）；**步骤 1（审计 + `bundledDeps` 契约 + 构建期断言）+ 阶段 2（白名单收敛）+ 阶段 3a（per-app 私有树）+ 阶段 3b（存量迁移 + 应急开关）+ 评审修正（2026-12-17，见 §8）已落地**——见 `docs/plugin-dependency-audit.md` §4/§5/§6/§7/§8
> **目标**：消除 `plugins/node_modules` 单扁平层承载双生命周期（闭包投影 + 应用安装层）带来的整类事故——ENOTDIR 冲突、所有权缺失误删、跨应用版本阴影、phantom dependency。
> **范围**：落地 `docs/plugin-dependency-isolation-plan.md` 的阶段 2（闭包收敛）与阶段 3（per-app 私有依赖树）。阶段 4（随包分发）不在本文档范围内，目标态为其预留通道。
> **兼容性红线**：已发布应用的产物形态（IIFE + server/install 自包含 bundle）**零改动**；Node 经典解析语义下新布局对应用代码**透明**。

---

## 1. 现状与问题（判定回顾，证据链）

### 1.1 两种生命周期共用一个扁平层

`plugins/node_modules` 下同时存在两种物理形态、两个版本轴、两个管理主体：

| | 闭包投影 | 应用安装层 |
| --- | --- | --- |
| 物理形态 | symlink → `runtime/node_modules`（少数 bin 包 materialize） | 真实目录（npm pack 解包 / registry 下载） |
| 版本轴 | 平台版本（随 CLI 升级换代） | 各应用各自声明 |
| 写入方 | `provisionDependencyClosure`（种子预装） | `installPackageDirectory` / `installAppPackage` |
| 生命周期 | 平台升级时整体换代 | 每次应用安装/升级变化 |

### 1.2 由此产生的四组失效模式（实证）

1. **ENOTDIR 冲突**：旧闭包 symlink 占据应用本体要 rename 落位的路径。已由 rename-to-bak 止血（阶段 1），属物理冲突缓解，非根治；
2. **所有权缺失误删**：`plugins/package.json` 的 dependencies 是多应用合并的扁平并集；`removeAppPackage` 的注释自认"多应用共享无法按包精确归属"，`.resolved` 索引按"盘上是否存在"自愈——是所有权缺失的直接代偿。卸载/安装动作必然可复发误删；
3. **跨应用版本阴影**：任一应用安装 leaf dep（如 video 声明 `ajv@^6`）以真实目录落进扁平层，劫持其他应用经提升层对同名包的解析（app-general 预期 ajv@8）。跨应用版本耦合纯属结构强加；
4. **phantom dependency**：闭包 BFS（`readDeps`）无条件跟随传递依赖——`@modelcontextprotocol/sdk`（harness-core 声明）的 ajv 经链接进扁平层，链上无任何一环声明"我依赖扁平层的 ajv"。事实 API 是"扁平层里恰好躺着什么"，随闭包升级静默漂移。

### 1.3 已有但被高估的机制

`.resolved` 索引 / `versionDrift` / `GINKGO_APP_INSTALL_FROZEN` 冻结安装 = **有检测、无归属、无协商**。drift 只对直接声明告警（代码自注"间接依赖噪音大于信号"），对跨应用劫持无防护。

---

## 2. 设计目标与非目标

### 2.1 目标

- **T1**：跨应用依赖**版本天然共存**——video 装 ajv@6 永不影响 app-general（T1 是最高优先级目标，消除事故 3 的整类问题）；
- **T2**：每棵依赖树**所有权清晰**——卸载/升级一个应用只触碰自己的树，不存在"按磁盘事实猜归属"（消除事故 2）；
- **T3**：闭包收敛到**契约白名单**——leaf deps 不再经闭包投影 phantom 供给（消除事故 4）；
- **T4**：已发布应用零改动兼容；存量安装可迁移、可回退；
- **T5**：离线语义不退化——runtime 闭包仍是离线供给来源，仅供给**方式**从"全局扁平链接"改为"per-app 链接"。

### 2.2 非目标

- 不改变应用产物的构建形态（IIFE / server install bundle / Tier 2 noExternal 规则不动）；
- 不引入新的包管理器语义（npm 仍只做 `npm pack`，不 reify、不写 lock、不跑脚本——`pluginTree.ts` 文件头的既有前提不变）；
- 不实现阶段 4（随包分发）——但目标态解析入口收敛为单点，为其预留无缝切换通道；
- 不改动 dev-link 通道（`devAppLoader` 走源码直读，不经 plugins 树）。

---

## 3. 目标态架构

### 3.1 分层与解析边界

```
plugins/
├── apps/                              # 应用私有层（本设计的核心新增）
│   └── <appId>/                       # 每应用一个目录，所有权=该应用
│       ├── package.json               # 声明：本应用依赖 + 版本（per-app，替代全局并集）
│       ├── .resolved.json             # per-app 解析索引（替代全局 .resolved.json）
│       └── node_modules/              # 规模最小化：多数应用只剩契约链接 + 少数重依赖（§3.2）
│           ├── @ginkgolab/app-<name>/  → 应用本体（真实目录，npm pack 解包）
│           ├── @ginkgolab/app-sdk      → symlink: <runtime>/node_modules/@ginkgolab/app-sdk
│           ├── react                   → symlink: <runtime>/node_modules/react
│           ├── dsh-browser-view        → symlink: <runtime>/...（重依赖：不内联的归这里）
│           └── ...                     # 其余依赖同规则（见 §3.2 供给策略）
└── shared/                            # 宿主私有层（契约闭包，收敛白名单）
    └── node_modules/
        ├── @ginkgolab/app-sdk         → symlink: <runtime>/...
        ├── @ginkgolab/components      → symlink: <runtime>/...
        ├── react / react-dom / @openuidev/react-lang
        └── @ginkgolab/{datasources,harness-core,sandbox,llm}   # RUNTIME_SUPPLIED_L2
```

**供给哲学（设计评审修正，2026-12-17）：内联是默认，symlink 只留给两类例外——"不能内联"（契约单实例）与"不该内联"（重依赖/资产/bin）。** 产物自包含的依赖零安装（产物即供给）；per-app 树只承载例外项，规模随之最小化——迁移、所有权、版本共存的复杂度同步缩减。阶段 4（随包分发）由此从"远期终态"变为**渐进收敛方向**：每次应用发版扩大 noExternal 面，per-app 树自然萎缩，最终只剩契约层，无需第二次大迁移。

**解析机制**（Node 经典向上解析，无需任何 require hook）：

- 应用本体经 `createRequire(plugins/apps/<appId>/package.json)` 载入（改造 `resolveInstalledPackage`，唯一解析入口）；
- 应用代码 `import "react"` → `apps/<appId>/node_modules/react`（symlink）→ realpath 进 runtime → 与宿主同一实例 ✅（T-React 单实例约束保留）；
- 应用代码 `import "ajv"`（leaf dep）→ **产物内联优先**（零解析面）；产物未覆盖时降级 `apps/<appId>/node_modules/ajv`（真实目录，应用自己装的版本）→ **不再提升到宿主层** ✅（T1 达成）；
- 宿主装载应用的 `definition`/`server` 入口 → 经 `plugins/shared/node_modules` 白名单闭包解析 `@ginkgolab/*` 契约包 ✅（T3 达成）。

### 3.2 依赖供给策略（四分支决策树，内联优先）

对应用 `dependencies` 里每个条目按序判定：

```
1. 命中 CONTRACT_ALLOWLIST（§4.3）——不能内联（单实例约束）
   → symlink → runtime/node_modules/<name>           （离线、单实例、零磁盘）
2. 产物已自包含（server install bundle 的 noExternal 面覆盖，§6.1 审计结果）
   → 不装任何东西——产物即供给，零安装零解析面         （内联优先分支）
3. 不该内联的重依赖/资产/bin 包（dsh-browser-view、playwright-core、diagram 资产等）
   且 runtime/node_modules 有该包且版本满足应用声明 semver
   → symlink → runtime/node_modules/<name>           （磁盘与离线语义保住——symlink 的正当领地）
4. 其余（轻量纯 JS leaf deps，产物未覆盖；或 runtime 版本不满足的重依赖）
   → registry 下载（npm pack）→ 真实目录             （版本轴=应用，独立解析）
   带 bin 的包（needsRealFiles 判定，既有函数复用）→ materialize 到应用私有树（.bin 可达）
```

**分支 2/3 的判定依据来源**：分支 2 的"产物自包含面"= 应用 tsup.config 的 noExternal 清单（§6.1 审计产出，装进应用 manifest 的 `bundledDeps` 字段，installer 直接消费——避免宿主反向解析 bundle 内容）；分支 3 的"重依赖清单"= 白名单常量 `HEAVY_DEP_ALLOWLIST`（与 CONTRACT_ALLOWLIST 同文件维护，新增需评审——见 §4.3）。

**关键变化 vs 现状**：symlink 供给从"无条件跟随传递依赖"改为"仅对**应用显式声明**的依赖生效"——传递依赖不再经闭包 BFS 自动进树（消除 phantom）。传递依赖的处理：

- 内联供给（分支 2）：bundle 自带，零解析面；
- 真实目录供给（分支 4 下载物）：自带 node_modules，Node 经典解析在包内解决，无需扁平层；
- symlink 供给（分支 1/3）：realpath 在 runtime 内，其传递依赖在 runtime 树内解析（§3.3 realpath 论证），无需投影。

### 3.3 单实例约束的保持（为什么 symlink 方案不动摇）

React hooks 要求宿主与插件同一 React 实例（`app-build/index.mjs` shim 注释）。目标态下 React 仍是**唯一一份**（runtime 内），应用经 per-app 树的 symlink 解析到同一 realpath——实例单例性由"symlink 指向同一物理路径"保证，与扁平层无关。**同理 `@ginkgolab/app-sdk` 等契约包**：宿主 import 的是宿主自己依赖树里的那份，应用经 symlink 解析到 runtime 里的同一份——两者 realpath 相同（runtime 即宿主依赖树的 hoisted 投影，assemble-cli 保证），单实例成立。

### 3.4 与阶段 4（随包分发）的关系

目标态把解析入口收敛为单点 `createRequire(plugins/apps/<appId>/package.json)`，同时把供给策略定义为**内联优先**（§3.1 供给哲学）——阶段 4 由此从"远期终态"变为**渐进收敛方向**：每次应用发版扩大 noExternal 面（分支 2 覆盖面扩大），per-app 树的 `node_modules` 逐步缩减到只剩契约白名单与重依赖链接——**解析路径不变，仅供给内容变化**，宿主代码零改动。最终态（产物全自包含）到达时，per-app 树仅剩契约层，shared/ 与 per-app 契约链接可由宿主直读 runtime 替代，完成无迁移切换。

---

## 4. 模块级改造详设

### 4.1 `pluginTree.ts`（plugins 树所有者，改造最大）

| 函数 | 现状 | 改造 |
| --- | --- | --- |
| `provisionDependencyClosure` | BFS 全量跟随传递依赖，落全局扁平层 | **已改**（阶段 2）：更名 `provisionContractClosure`——入口闸只收「应用直接声明 ∩ 白名单」，删传递依赖 BFS（仅 materialize 子树例外）；落位仍在扁平层（shared/ 目录随 3a per-app 树一起落，见 §8 注记）；保留 `needsRealFiles`/`provisionDependency` 复用 |
| `installAppPackage` | 落全局扁平层 + 全局并集声明 + 全局 .resolved | 目标路径改 `plugins/apps/<appId>/`；声明写 per-app package.json；`.resolved` 写 per-app 文件；依赖供给走 §3.2 决策树 |
| `installPackageDirectory` | rename-to-bak 到全局 target | 参数化 target 根（默认 per-app），逻辑不变（原子换入语义保留） |
| `removeAppPackage` | 删全局目录 + 全局并集摘除 + 索引自愈 | 删 `apps/<appId>/` 整目录（所有权清晰，无需并集摘除与磁盘自愈——**两个代偿机制随之删除**） |
| `RUNTIME_SUPPLIED_L2` | 4 包集合 | 并入 `CONTRACT_ALLOWLIST`（§4.3），语义不变 |
| `.resolved` 索引 | 全局单文件 + 盘上自愈 | per-app `apps/<appId>/.resolved.json`，无自愈逻辑（目录即归属） |

### 4.2 `closureProvision.ts`（物理供给策略，轻改）

- `provisionDependency` / `needsRealFiles` / `materializeTree` / `resolveRuntimePackageSource`：**全部复用，零改动**（供给策略与落位目标解耦本就良好）；
- `upgradeClosureLinks`（存量链接升级）：目标根从全局扁平层改为 shared/，逻辑不变；
- **新增**：`materializeSharedClosure(pluginsDir, runtimeNm)`——一次性建立 shared/ 白名单闭包（阶段 2 落地的物理操作）。

### 4.3 新增 `contractAllowlist.ts`（白名单双集合，单一事实来源）

```ts
/** 宿主私有层（shared/）允许投影的契约包——除此白名单外，任何包不得经闭包供给 */
export const CONTRACT_ALLOWLIST: ReadonlySet<string> = new Set([
  // 运行时契约（单实例约束：react hooks / SDK 类型同一性）
  "react", "react-dom", "@openuidev/react-lang", "@openuidev/lang-core",
  "@ginkgolab/app-sdk", "@ginkgolab/components",
  // L2 能力包（server install bundle 已内联的消费方除外，见 §6.1 审计）
  "@ginkgolab/datasources", "@ginkgolab/harness-core",
  "@ginkgolab/sandbox", "@ginkgolab/llm",
  // 经审计实测补充（docs/plugin-dependency-audit.md M1）：app-general 服务端入口
  // 外部 import @ginkgolab/diagram 与 @ginkgolab/sandbox，app-analytics 外部
  // import @openuidev/lang-core——三者在初版白名单遗漏，审计后补入
  "@ginkgolab/diagram",
]);

/**
 * 重依赖白名单（§3.2 分支 3）：不内联（体积/资产/bin 约束）、允许经 runtime
 * symlink 供给的包。新增条目必须在 PR 中说明"为什么不内联"（体积数字/资产
 * 路径/bin 需求），评审签字——防止此清单沦为第二个 phantom 垃圾场。
 */
export const HEAVY_DEP_ALLOWLIST: ReadonlySet<string> = new Set([
  "dsh-browser-view",     // Playwright 内核，体积与 bin 约束
  "playwright-core",      // 浏览器二进制伴随资产
  // diagram 资产目录走 resolveRuntimePackageSource 既有特例分支，不进本表
]);
```

**过渡期条款（审计实测，M2）**：白名单收敛的判定以**全部已发布产物的审计结果为准，不以 Tier 2 规则文本为准**。实测 app-analytics 已发布产物（外仓 dist）服务端外部 import `ai` 未内联——在 `ai` 从闭包移除**之前**，必须先由外仓发版把 `ai` 内联进产物（或确认其 `bundledDeps` 覆盖）；在那之前 `ai` 保留 runtime 供给（临时过渡条目，附注释标注到期条件）。同理 `ajv`/`ajv-formats`：app-general 先发版内联（noExternal + bundledDeps）后，才从闭包移除。

**守卫**（已落地，放 `src/lib/apps/contractAllowlist.test.ts` + `pluginTree.test.ts`）：① `RUNTIME_SUPPLIED_L2 ⊆ CONTRACT_ALLOWLIST`、两白名单不相交、审计补充条目在册；② `provisionContractClosure` 供给面 = 直接声明 ∩ 白名单（非白名单不供、symlink 传递依赖不投影、materialize 子树例外）；③ per-app 树的 symlink 供给 ⊆（CONTRACT ∪ HEAVY）——`installAppPackage` 的白名单闸门 + 主版本 semver 前置判定 + 守卫测试（评审修正 2026-12-17 落地，见 §8）。

### 4.4 `appSpec.ts`（解析入口，单点改造）

```ts
// 唯一改动：解析根从全局 plugins/ 改为 per-app
export async function resolveInstalledPackage(
  packageName: string,
  appId: string                          // 新增参数（调用方 packageManager 已知）
): Promise<AppPackageDefinition> {
  const appDir = path.join(await ensurePluginsDir(), "apps", appId);
  const requireFromApp = createRequire(path.join(appDir, "package.json"));
  // ...其余不变（createRequire 经典解析自动走 apps/<appId>/node_modules）
}
```

**调用面共 3 处**（已核全）：
- `packageManager.ts` 内部 2 处（L343 兼容性检查 / L469 装载）——静态方法签名扩展 appId 透传；
- `seedInstaller.ts` L309（envCheck 快照载入）——种子预装流程内 appId 由种子 manifest 提供，同步透传。

**应用包身份与 appId 的关系**：现状 `resolveInstalledPackage(packageName)` 以 npm 包名定位；目标态目录归属以 **appId**（apps.json 的逻辑 id）组织。两者的映射由 `config/apps.json` 条目（`package` 字段）提供——packageManager/seedInstaller 调用点本就持有该映射，无新增解析层。包名含版本号逃逸（`@scope/name@1.2.3`）的防护（createRequire 而非 path.join）在新布局下**保留且仍然必要**。

### 4.5 `seedInstaller.ts`（种子预装，跟随改造）

- 种子应用本体 → `installPackageDirectory` 落 `apps/<appId>/`（同动态安装路径）；
- 种子闭包 → `provisionContractClosure`（白名单子集，不再全量 BFS）；3a 前落位仍是 `plugins/node_modules`（shared/ 随 3a 落）；
- envCheck 快照载入（L309 `resolveInstalledPackage`）→ 透传种子 appId（§4.4 调用面之一）；
- `declarePluginDependencies`（写全局并集）→ **废除**，改写 per-app package.json（§5.1）；
- `stashSeedTarball`（私有种子 tarball 归档，离线重装通道）→ 归档目标改 per-app 目录，登记的 `file:` 规格同步改为 per-app 相对路径；
- `dropLegacyNpmArtifacts` 保留（清理 npm 时代遗留物的职责不变）；
- **新增**：首启时执行存量迁移（§5.2）。

### 4.6 `packageManager.ts`（编排层，适配）

- `installAppPackage` / `removeAppPackage` 调用点传 appId；
- 安装锁（`INSTALL_LOCK`）粒度：现状是全局锁——目标态可降为 per-app 锁（`apps/<appId>/.install.lock`），**但首版保守保留全局锁**（跨应用共享 runtime 链接的供给仍有并发面），仅注释标记后续优化点；
- 卸载返回值语义不变（`boolean` = 目录是否存在过）。

---

## 5. 数据结构与迁移

### 5.1 数据结构契约

**`plugins/apps/<appId>/package.json`**（per-app 声明，替代全局并集）：

```json
{
  "name": "ginkgo-app-<appId>",
  "private": true,
  "dependencies": {
    "@ginkgolab/app-analytics": "0.4.2",
    "ajv": "6.15.0"
  }
}
```

语义：键 = 本应用依赖，值 = **已解析的精确版本**（复用既有 `recordedSpecFor` 规则——registry 规格记精确版，本地 tarball 记 spec）。

**`plugins/apps/<appId>/.resolved.json`**（per-app 解析索引）：结构与既有 `ResolvedIndexEntry` 相同（`{ version, integrity?, source }`），仅作用域从全局缩到单应用。冻结安装（`GINKGO_APP_INSTALL_FROZEN`）语义不变，按应用独立判定。

**`plugins/package.json`**：保留文件（`ensurePluginsDir` 兼容），dependencies 恒为空对象——**全局并集声明正式废除**（它曾是所有权缺失的载体）。文件头注释标注"历史兼容，勿再写入依赖"。

### 5.2 存量迁移（首启一次性，幂等）

`seedInstaller` 首启时检测旧布局（`plugins/node_modules` 存在且 `plugins/apps/` 不存在）→ 执行迁移：

1. 读取 `config/apps.json`，按已启用应用逐一：
   - 应用本体目录从 `plugins/node_modules/<pkg>` 移动（rename，同卷原子）到 `plugins/apps/<appId>/node_modules/<pkg>`；
   - 从旧 `plugins/package.json` 并集中提取该应用的直接依赖声明（按应用 package.json 的 dependencies 键过滤），写入 per-app package.json；
2. 白名单条目（CONTRACT_ALLOWLIST ∩ 现有链接）移动到 `plugins/shared/node_modules/`；
3. 重建 per-app 依赖供给（走 §3.2 决策树；runtime 可满足的复用链接，不可满足的标记缺失由下次安装补齐——**迁移不触发网络**）；
4. 旧 `plugins/node_modules` 清空后删除（保留 `.npm-cache` 等无关目录）；
5. 写迁移标记 `plugins/.migrated-v2`，重复启动跳过。

**回退**：迁移前快照 `plugins/node_modules` 清单（仅路径列表，非内容）到 `plugins/.migration-backup.json`；失败时按清单反向 rename 恢复。**不快照内容**（磁盘代价不可接受）——迁移失败的最坏情况是重新安装应用，数据面（config/data）不受影响。

### 5.3 灰度与开关

- 环境变量 `GINKGO_PLUGINS_LAYOUT=flat` 强制旧行为（应急回退通道，随阶段 4 移除）；
- 默认 `v2`（per-app）。`cli:smoke` 冒烟同时覆盖两种布局的启动断言（防回归）。

---

## 6. 测试与验收

### 6.1 前置审计（阶段 2 落地的硬前提，独立任务）

逐应用核对已发布 server/install 产物的 noExternal 面，产出两张表：

1. **产物内联覆盖清单**：凡当前依赖扁平层 phantom 解析的传递链（典型：dsh-browser-view → @modelcontextprotocol/sdk → ajv），必须确认已被 Tier 2 内联覆盖，否则移除闭包条目即静默断裂——签字后才动闭包；
2. **`bundledDeps` 清单**：应用 manifest 新增字段，枚举产物自包含的依赖名（= §3.2 分支 2 的判定输入）。审计同时核对「产物实际内联面」与「manifest 声明面」一致——installer 直接消费该字段，不做 bundle 内容反向解析（反向解析 = 把宿主耦合进产物内部格式，违反契约先行原则）。

### 6.2 单元测试（新增/改造）

| 测试 | 内容 |
| --- | --- |
| `pluginTree.test.ts`（改造） | §3.2 决策树四分支全覆盖（含分支 2「产物已内联 → 零安装」）；per-app 落位；卸载不触碰其他应用目录（T2 回归锁定） |
| `contractAllowlist` 守卫（新增，进 architecture-guards） | 闭包供给 ⊆ CONTRACT_ALLOWLIST；per-app symlink 供给 ⊆（CONTRACT ∪ HEAVY_DEP）；phantom 链（@modelcontextprotocol/sdk 等非白名单包）不出现在供给结果 |
| 版本共存用例（新增） | 两个应用分别声明 ajv@6 / ajv@8 → 各自解析到各自版本（T1 核心断言，复用 `resolveInstalledPackage` 测试基建） |
| 迁移测试（新增） | 旧布局 fixture → 迁移后目录结构/声明/索引正确；幂等（二次运行零变更）；失败回退 |

### 6.3 集成与冒烟

- `cli:smoke`：v2 布局下种子应用安装→启用→发消息全链路；
- 手动验收矩阵：离线安装（runtime 复用分支）/ 在线安装（registry 分支）/ **产物自包含应用（分支 2）零下载断言** / 双应用版本冲突场景 / 存量迁移（用 0.4.2 生成的旧 GINKGO_HOME 实测）；
- React 单实例断言：装载应用后 `window.__GINKGO_RUNTIME__` 与应用内 React `===`（复用 dev-link 的既有验证路径）。

### 6.4 性能验收

- per-app symlink 的 realpath 解析开销：装载 4 个种子应用的冷启动耗时 ≤ 现状 +5%（实测基线后记录）；
- 磁盘占用：shared/ 链接零额外占用；**内联优先使 per-app 下载物显著萎缩**（轻 leaf deps 不再下载），重依赖经 symlink 共享 runtime 单份——体积增量预估 ≤ 现状（实测记录，取代原「+15%」悲观估计）。

---

## 7. 风险登记与缓解

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| §6.1 审计遗漏：某应用产物依赖了未内联的传递链，闭包移除后静默断裂 | **高** | 审计清单签字制 + 灰度开关 + 装载失败时明确报错（`resolveInstalledPackage` 现有错误文案已含解析路径，可诊断） |
| **`bundledDeps` 声明与产物实际内联面漂移**（应用发版改了 noExternal 忘同步 manifest）→ 分支 2 误判"已内联"实际未内联，运行时缺包 | **高** | 打包期断言（已落地：`@ginkgolab/app-build/bundledDeps.mjs` `assertBundledDeps`）：构建后扫描 dist 外部 import 计算实际内联面，与 manifest.bundledDeps 逐项比对，不一致即构建失败（把漂移拦在产物发布前，而非运行时发现）；同时拦 phantom（外部 import 未声明的包） |
| **应用 A 声明的依赖恰是契约包但版本诉求不同**（A 要 app-sdk@0.5，runtime 是 0.4）——版本轴冲突在 per-app 内仍存在 | 中 | §3.2 决策树分支 1 前置 semver 判定：不满足即落 registry 真实目录（per-app 内版本独立）；契约包自身版本漂移属平台升级语义，由 envCheck 的兼容性检查（`checkAppCompatibility`）前置拦截 |
| 存量迁移 rename 中断留下半迁移态 | 中 | 迁移幂等（按 .migrated-v2 + 目录存在性判定续跑）+ 路径清单回退 |
| **内联扩大 bundle 体积**（分支 2 覆盖面扩大 → 单应用 npm 包变大） | 低 | app-build 产物体积预算断言（单 bundle 上限 + 总量上限，超预算构建失败）；重依赖白名单（HEAVY_DEP_ALLOWLIST）天然兜底大头 |
| `GINKGO_PLUGINS_LAYOUT=flat` 旧通道腐化 | 低 | 冒烟双布局覆盖；随阶段 4 移除并公告 |
| dev-link 通道与新布局交互 | 低 | dev-link 不经 plugins 树（`devAppLoader` 源码直读），设计上无交集；补一条回归测试锁定 |
| **`@ginkgolab/diagram` 资产目录特例**（resolveRuntimePackageSource 的专门分支：解析到 runtime 外的 packages/ginkgo-diagram） | 低 | 目标态保留该特例分支不动（资产路径解析与依赖树无关）；纳入守卫测试防回归 |

---

## 8. 实施顺序（任务拆分）

1. **审计**（§6.1）：产物内联覆盖清单 + `bundledDeps` manifest 字段落地（含 app-build 的「bundledDeps ↔ 产物实际内联面」构建期断言）——阶段 2/3 的前置硬门槛；**✅ 已落地**（见 `docs/plugin-dependency-audit.md` §4）
2. **阶段 2**：contractAllowlist（双白名单）+ provisionContractClosure + shared/ 落位 + 守卫测试（独立可发布增量，风险可控）；**✅ 已落地**——`src/lib/apps/contractAllowlist.ts` + `provisionContractClosure`（扁平布局内先收敛供给面：白名单闸门 + 删传递 BFS + materialize 子树例外）+ `contractAllowlist.test.ts` / `pluginTree.test.ts` 守卫；**shared/ 落位并入 3a**（理由见下注记）；M3 同步完成（app-general 内联 ajv/ajv-formats）
3. **阶段 3a**：per-app 目录结构 + installAppPackage/removeAppPackage 改造（§3.2 四分支决策树落地，含分支 2 零安装短路）+ resolveInstalledPackage 单点改造 + 单测；**✅ 已落地**（实现注记见 §8 后注记）
4. **阶段 3b**：存量迁移 + 灰度开关 + 冒烟双布局 + 验收矩阵（含分支 2 零下载断言）；**✅ 已落地**（`pluginsMigration.ts` + `GINKGO_PLUGINS_LAYOUT=flat` 开关；见阶段 3b 注记）
5. **清理**：全局并集声明/磁盘自愈逻辑删除（随 3b 合入）；文档更新（app-integration-guide 双语同步，补 bundledDeps 字段契约）。

> **阶段 2 实施注记（shared/ 落位并入 3a）**：阶段 2 在**现有扁平布局**内完成
> 供给面收敛——扁平布局下 Node 解析只查 `plugins/node_modules`，把链接挪到
> `plugins/shared/node_modules` 会立即断解析。因此阶段 2 只做「闸门 + 删 BFS」，
> 链接仍在原位；`plugins/shared/` 目录与 `materializeSharedClosure` 随 3a 的
> per-app 树（`createRequire(apps/<appId>/package.json)` 新解析根）一起落地。

### 阶段 3a 实施注记（实现偏差，2026-12）

1. **目录键 = 编码包名（不是 appId）**：`plugins/apps/<enc>/`，`enc = packageName.replace(/[@/]/g, "_")`
   （如 `@ginkgolab/app-general` → `_ginkgolab_app-general`）。原因：动态安装时 appId 要装载
   manifest 之后才知道（鸡生蛋），而全部调用面（安装/卸载/解析/路由/种子）都持包名；
   appId ↔ package 映射仍由 config/apps.json 维持。一包一棵树 → 所有权清晰不变。
2. **`shared/` 目录取消**：per-app 的契约链接直接指向 runtime（`apps/<enc>/node_modules/<dep>`
   → `<runtime>/node_modules/<dep>`）。平台闭包的单实例共享本来就由 runtime 单一副本 + symlink
   realpath 保证，`shared/` 只是多余的一层间接。`materializeSharedClosure` 不再需要。
3. **分支 2（产物自包含 → 零安装）的兑现方式**：发布期按产物推导重写 manifest dependencies
   （剥掉构建期内联声明，`publish-packages.mjs` / `verify-pack` 既有机制——M3 后会自动含
   ajv/ajv-formats），因此 installAppPackage 的 resolveTree 里**不会出现内联依赖** → 天然零安装；
   `bundledDeps` 字段的构建期一致断言（步骤 1）是这条契约的规则保证。
4. **解析锚点**：`resolveInstalledPackage(packageName)` 的 createRequire 锚点改为
   `apps/<enc>/package.json`（签名不变，仍按包名解析——调用面零改造）。
5. **旧扁平层仍在兜底**：Node 的向上查找会从 `apps/<enc>/node_modules` 走到 `plugins/node_modules`
   ——所以存量旧平铺树在 3b 迁移前**仍可能被解析到**（迁移必须清空它才彻底隔离）。
   **3b（存量迁移 + 清空旧扁平树）是隔离闭环的最后一段。**

### 阶段 3b 实施注记（2026-12）

1. **迁移实现**：`src/lib/apps/pluginsMigration.ts` 的 `migrateLegacyPluginTree()`——首启
   在 seedInstaller 的插件目录锁内调用。流程：快照旧 `node_modules` 条目清单到
   `.migration-backup.json` → 逐应用把本体 rename 进 `apps/<enc>/node_modules/<pkg>`
   → 从旧 `plugins/package.json` 并集按应用 dependencies 过滤提取 per-app 声明 →
   `provisionContractClosure` 按白名单重建契约链接（runtime 供给、不触网）→ 清空
   旧 `plugins/node_modules` + 删旧 `.resolved.json` → 落 `.migrated-v2` 标记。
2. **幂等/续跑/回退**：标记存在即跳（`already-migrated`）；无旧树 → `no-legacy-tree`；
   迁移中失败 → 已挪走的包目录 best-effort 挪回原位并抛错（seedInstaller 捕获后
   不阻断预装，下次启动重试）。
3. **应急开关 `GINKGO_PLUGINS_LAYOUT=flat`**：路径助手（appRootDir/appNodeModulesDir/
   appPackageDir）退回旧扁平布局，`migrateLegacyPluginTree` 直接跳过（`layout=flat`）
   ——升级后若迁移出问题可临时回到旧行为（随阶段 4 移除）。
4. **`shared/` 无迁移目标**：迁移不建 shared/（3a 已取消该层），契约链接直接重建在
   每个应用自己的 node_modules 里。
5. **未执行项**：`cli:smoke` 双布局冒烟需完整 `pnpm build` + `pnpm cli:assemble`
   产物，本轮未跑（单测已覆盖迁移/layout 开关；建议发版流程里跑一次）。

### 评审修正注记（2026-12-17，全量代码评审后的六处修正）

| # | 修正 | 实现 |
| --- | --- | --- |
| F1 | 迁移曾**静默丢弃**存量第三方应用的非白名单依赖（真实目录与 runtime symlink 双形态），装完即断且 D1 自愈不触发 | `pluginsMigration.ts`：非白名单依赖物理搬迁进 per-app 树（cp + rename 到 staging，源保留到清旧树——旧扁平层一份目录可能被多应用共享）；声明了但旧树里不存在的记入 `missing`（seedInstaller 显式告警，下次安装补齐） |
| F2 | `installAppPackage` 的 runtime symlink 分支无白名单闸门、无 semver 判定（§3.2 分支 1/3 与守卫③ 原承诺未兑现） | 白名单闸门（`isRuntimeSuppliedAllowed`）+ 主版本 semver 前置判定（主版本不符 → registry 真实目录，per-app 版本独立）；冻结漂移预检口径与供给循环对齐；守卫③ 测试落地 |
| F3 | `bundledDeps` 契约「声明→消费」未闭合（安装器零消费方） | `installAppPackage` 解包期读取 `dist/manifestMeta.js` 的 `bundledDeps`（与 app-build 解析同形，构建期断言保证一致）——命中即零安装（分支 2：不下载不 symlink、仅登记声明、不落解析索引）；`InstalledAppPackage.bundled` 上报 |
| F4 | `upgradeClosureLinks` 在 v2 布局下成为永久 no-op（只扫已清空的旧扁平根） | 签名改为多根扫描（`nodeModulesDirs[]`）；seedInstaller 按布局给根（per-app = 各应用 `apps/<enc>/node_modules`；flat = `plugins/node_modules`），私有树陈旧链接漂移恢复自愈 |
| F5 | `smoke-cli.mjs` / `dev-install-apps.mjs` 硬编码 v2 路径，不感知 `GINKGO_PLUGINS_LAYOUT=flat`（§5.3 双布局冒烟承诺无法兑现） | 两脚本按 `GINKGO_PLUGINS_LAYOUT` 切换解析锚点/落位根 |
| F6 | flat 模式下 `declareAppDependencies` 会把全局并集文件改名 `ginkgo-app-<enc>` | flat 回退通道保持历史名 `ginkgo-plugins`（仅 v2 私有树按应用命名） |
