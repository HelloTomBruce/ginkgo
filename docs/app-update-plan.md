# 应用更新（Update）能力开发计划

> 读者：本仓库开发者。状态：设计定稿（v2），待实施。
> 关联：[app-integration-guide.md](app-integration-guide.md)（生命周期契约）、
> [platform-ecosystem-roadmap.md](platform-ecosystem-roadmap.md)（生态路线）。

## 1. 背景与现状

平台已有应用的**安装**（`POST /api/apps/install` → `AppPackageManager.installPackage`）
与**卸载**（`DELETE /api/apps/[appId]` → `uninstallPackage`），缺少**更新**能力。

现状里的三条「更新暗线」，均未闭环：

1. **SDK 契约已声明 `lifecycle.onUpdate(ctx, fromVersion, toVersion)`**
   （`packages/ginkgo-app-sdk/src/contracts/manifest.ts`），宿主无任何调用点。
2. **种子应用的更新通道已存在**：CLI 升级 → 新种子 tarball → 首启幂等预装
   （`seedInstaller.isSeedCurrent` 按 `seedVersion` + 兼容形态判定新鲜度）。
   但同样不调 `onUpdate`。
3. **物理层「重装 = 更新」大体可行**：`placePackageInto` 是原子换入
   （staging → 旧目录挪 `.bak` → rename），`installPackage` 对同 id 有
   `existingIndex` 覆盖分支。但走 `onInstall` 语义、不比较版本、覆盖权限留痕，
   且存在回滚缺口（见 §2 问题 3）。

## 2. 关键问题（设计评审结论）

| # | 问题 | 严重度 | 说明 |
|---|------|--------|------|
| 1 | 「落地后握手」在更新场景是权限绕过洞 | **高** | 安装流「物理落地 → 409 权限握手」对首装安全（config 无条目，孤儿包永不被载入）；但更新时 config 条目已存在，409 未确认的新代码在**下次重启后被 bootstrap 自动载入**，两段握手被击穿 |
| 2 | 进程内 re-register 是假的 | **高** | `createRequire`/`import()` 按路径共享模块缓存，同路径换文件后拿到的仍是旧模块。更新后「re-register 新定义」只是把旧定义放回去，制造已生效假象 |
| 3 | 回滚缺口 | 中 | `placePackageInto` 换入成功即删 `.bak`；后续依赖供给失败会 `fs.rm(targetDir)`——对新装是清理，对更新是**把旧版本也删掉** |
| 4 | 信任边界软肋（既有） | 中 | 安装流在权限确认前经 `resolveInstalledPackage` **执行**包代码（模块顶层副作用）。正确范式种子预装器已立：读 `dist/manifestMeta.js` 纯数据，不求值服务端闭包 |
| 5 | 客户端/服务端混合窗口 | 中 | `client-entry` 从盘上读 IIFE，物理换入后立即是新客户端 + 旧服务端 |

## 3. 设计原则

1. **一条物理路径**：更新复用与安装同一套物理原语（pluginTree 是插件树唯一
   所有者），不发明第二套写入路径。
2. **两阶段编排（stage / commit）**：所有校验与握手发生在 commit 之前；
   409 时盘上零变化。
3. **握手前不执行包代码**：stage 阶段从 `dist/manifestMeta.js` 读纯数据
   manifest（构建期契约保证零依赖、零副作用）。
4. **重启生效**：不做进程内热替换（模块缓存下不成立）；与种子更新同一生效
   语义，状态可见（`pendingRestart` 派生徽标）。
5. **零新增持久化状态**：版本从盘上 package.json 读；`pendingRestart` 由
   「盘上版本 ≠ 内存版本」派生。config 不加 `installedVersion` 字段。
6. **无自动更新**：检查可自动（只读），更新动作永远用户发起——与安装安全
   模型（三重闸门 + 显式同意）一致。
7. **失败回到旧版本**：commit 期失败 rename 回滚；`onUpdate` 要求幂等
   （数据迁移不可回滚，契约声明）。

## 4. 核心设计

### 4.1 installAppPackage 两阶段拆分

现状 `installAppPackage`（pluginTree）一条流水线：取物 → 解析 → 解包 →
原子换入 → 闭包供给 → 声明 → 写解析索引。拆分为：

```
stageAppPackage(spec)
  → npm pack 取物（SRI 校验）
  → resolveDependencyTree 解析（npm --package-lock-only）
  → 解包到 staging（tarball 成员路径穿越校验）
  → 身份校验（pack 输出 vs package.json）
  → 从 staging 的 dist/manifestMeta.js 读纯数据 manifest
     （含 bundledDeps / engines / clientAbi / permissions / version）
  返回: StagedApp { stagingDir, packed, tree, manifest, bundledSet }

commitStagedPackage(staged, { transaction? })
  → 原子换入（placePackageInto）
  → 闭包供给（bundled 零安装 / runtime 白名单 / registry 取物 + integrity）
  → declareAppDependencies + writeResolvedIndex
```

- install 与 update 共用 `stage → 校验/握手 → commit` 编排，**409 路径
  盘上零写入**（顺带修复安装流的孤儿包残留）。
- commit 失败：install → `removeAppPackage` 清理；update → 事务回滚（§4.2）。
- 架构守卫：stage/commit 之外不得出现第二条插件树写入路径。

### 4.2 更新事务（rename 备份，不用 cp）

per-app 树内含 runtime 供给的**符号链接**，`fs.cp` 默认解引用会实体化链接
内容、改变树的物理形态与版本钉死语义。机制所有权归 pluginTree：

```
beginAppTreeTransaction(packageName)
  → rename plugins/apps/<enc>/ → plugins/apps/.update-backup-<enc>-<ts>/
  → 返回 { commit(), rollback() }
commit()   → rm 备份目录
rollback() → rm 新树（如已生成）→ rename 备份回原位
```

同卷 rename 原子、零拷贝、字节级保真。配套**启动期清扫**：孤儿
`.update-backup-*` / `.install-staging-*` 目录（崩溃窗口闭环；有 config
条目但目录缺失时由 D1 自愈兜底）。

### 4.3 AppPackageManager.updatePackage

```
updatePackage(appId, { version?, packageSpec?, force?,
                       acknowledgedPermissions?, acknowledgedFullAccess? })
│
├─ 1. 前置校验
│    ├─ config 条目存在；非 seeded（种子走 CLI 升级，拒绝）
│    ├─ 非 dev-link 覆盖中（409，同 install 路由防护）
│    └─ installSource === "registry" → spec = pkg[@version|@latest]
│       installSource === "tarball"  → 必须显式给 packageSpec
│
├─ 2. stage（§4.1 第一阶段；含锁：withInstallLock + withPluginsDirLock）
│
├─ 3. 版本闸（semver 比较，含 prerelease）：
│    target < current → 拒绝（force 放行，显式降级）
│    target = current → already_current（修复损坏快照走 D1 自愈，不开放 force 重装）
│
├─ 4. 兼容校验：checkAppCompatibility(staged.manifest, currentHostRuntime())
│    → 不兼容 409 incompatible_app（盘上零变化）
│
├─ 5. 握手（盘上零变化）：
│    ├─ 新版删除权限声明（v1 有 perms、v2 无）→ full_access_required 409
│    └─ delta = diffUnacknowledgedPermissions(新perms, entry.permissions)
│       delta > 0 → permissions_required 409（带 delta 清单 + envCheck）
│       确认后带「旧集合 ∪ delta」重试，幂等重放 stage
│
├─ 6. envCheck：runEnvironmentCheck（非阻断；注意此处才载入模块执行探测——
│    在全部握手通过之后）
│
├─ 7. 事务开始（§4.2）→ commitStagedPackage
│    └─ 失败 → rollback，install_failed
│
├─ 8. onUpdate(ctx, fromVersion, toVersion)（替代 onInstall；要求幂等）
│    └─ 失败 → rollback 代码树，install_failed
│    （数据迁移半成功不可回滚 → SDK 契约声明幂等义务）
│
├─ 9. mutateAppsConfig：保留 enabled；permissions 留痕 = 旧集合 ∪ 新确认；
│    installSource / envCheckSnapshot 刷新
│
└─ 10. 返回 { success, fromVersion, toVersion, pendingRestart: true }
     （**不动注册表**；进程内旧定义继续服务至重启）
```

### 4.4 pendingRestart 派生与混合窗口消除

- ~~`GET /api/apps` 对每个已注册应用比较「内存 manifest.version」与
  「盘上 package.json version」→ 不一致即 `pendingRestart: true`~~
  **演进（0.4.5 后实测修订）**：版本比对在 dev-install / 构建滞后形态下
  **恒误报**（注册表版本来自构建产物 `dist/manifestMeta.js`、盘上版本来自
  pack 实时 `package.json`，来源不同构）——改为**动作驱动进程内集合**：
  更新 commit 成功才标记、卸载/重装清除、进程重启（内存清空）自然消失。
  UI 显示「x.y.z · 待重启」徽标。实现见 appUpdater 头注。
- **client-entry 进程内钉住**：bootstrap 首次读取后按 appId 缓存 IIFE 内容，
  重启前一直服务旧版客户端——杀掉「新客户端 + 旧服务端」混合窗口。

### 4.5 检查更新（只读）

```
GET  /api/apps/[appId]/update     # 单应用：npm view <pkg> version
POST /api/apps/updates/check      # 批量：installSource==="registry" 条目并发查 latest
```

- 走用户 npmrc（私有 registry 天然支持）；`latest` tag 为建议值，实际更新
  重新解析。
- 并发上限 + TTL 缓存 + 离线降级 `unknown`（不阻断列表渲染）。
- tarball 安装的应用不支持检查，仅支持显式 `packageSpec` 更新。

## 5. API 与 UI

### 5.1 路由（API 薄壳）

| 路由 | 方法 | 说明 |
|------|------|------|
| `/api/apps/[appId]/update` | POST | 执行更新。body: `{ version?, packageSpec?, force?, acknowledgedPermissions?, acknowledgedFullAccess? }` |
| `/api/apps/[appId]/update` | GET | 单应用检查更新 |
| `/api/apps/updates/check` | POST | 批量检查更新 |

**闸门**：`GINKGO_ALLOW_APP_INSTALL=1` + `x-ginkgo-install-token`
（与 install 同源三重闸门）。架构守卫第 4 条扩展为「安装与更新均保留开关
与独立令牌」。

状态码映射：400 invalid_spec / 404 应用不存在 / 409 permissions_required ·
full_access_required · incompatible_app · already_current · dev_link_conflict /
500 install_failed。

### 5.2 UI（AppStoreModal）

- 卡片显示当前版本 + 「可升级 x.y.z」徽标（打开弹窗时批量 check，仅 registry 源）；
- 「更新」按钮 → 确认 → 差量权限面板（复用现有权限确认 UI 与全权警告面板）
  → 进度 → 成功提示「已更新到 x.y.z，重启后生效」；
- tarball 应用：「用新包更新…」（显式选 tarball）；
- seeded 应用：不显示更新按钮（文案：随 CLI 版本升级）；
- `pendingRestart` 徽标（GET /api/apps 派生）。

## 6. SDK 契约修订（app-sdk）

1. `onUpdate` 文档补充：**幂等义务**（数据迁移不可回滚，必须可重入）；
   执行时机（commit 后、注册表切换前；种子通道在预装期）。
2. `EnvCheckReport` 注释已是「安装/升级期」双场景措辞，无需改。
3. 构建侧（app-build）：`manifestMeta.js` 纯数据契约已有（bundledDeps），
   本计划依赖它承载 permissions/engines/clientAbi 的 stage 期读取——
   确认这些字段均在 manifestMeta 输出面内，缺失则补。

## 7. 种子通道补 onUpdate

`seedInstaller` 重装路径（`isSeedCurrent` 判定为陈旧 → 重装）补调
`onUpdate(ctx, fromVersion=config.seedVersion, toVersion=seed.version)`：
失败不阻断预装（留痕），与动态更新共享同一契约语义。CLI 升级场景由此闭环。

## 8. 边界与已知限制（文档化）

| 场景 | 行为 |
|------|------|
| `GINKGO_APP_INSTALL_FROZEN=1` | 更新必然命中 treeDrift 被拒；报错文案需感知更新场景（现为安装措辞） |
| D1 自愈 | 永远装 `latest`；用户钉旧版时快照损坏触发的自愈会静默升级（损坏才触发，可接受，文档化） |
| `onUpdate` 迁移半成功 | 代码树回滚、数据不回滚；SDK 契约声明幂等义务 |
| 崩溃窗口 | commit 中途崩溃 → 启动期清扫孤儿备份/暂存目录；config 条目在而目录缺失 → D1 自愈 |
| 并发 | 更新与安装/卸载/种子预装共享 withInstallLock + withPluginsDirLock |
| 自动更新 | **不做**（与显式同意安全模型矛盾）；检查更新为唯一自动化面（只读） |

## 9. 架构守卫与测试

**守卫断言（architecture-guards.test.ts 扩展）：**

1. 更新路由保留 `GINKGO_ALLOW_APP_INSTALL` 开关与独立令牌门禁；
2. stage/commit 之外不得出现第二条插件树写入路径（installAppPackage 为唯一入口）；
3. `runtimeServers.ts` 零 appId 字面量等既有断言不受影响（本计划零 appId 语义）。

**测试矩阵（packageManager / pluginTree / 路由层）：**

- stage/commit：409 路径盘上零变化；commit 失败回滚（install 清理 / update 还原）；
- 版本闸：降级拒绝、force 放行、同版本 already_current、prerelease 比较；
- 权限差量：新增权限 409、旧集合 ∪ delta 重试成功、删除权限声明 → full_access 409；
- 种子拒绝更新、dev-link 409、tarball 必须显式 packageSpec；
- pendingRestart 派生（内存 vs 盘上版本）；
- rename 事务：commit 删备份、rollback 字节级还原、符号链接形态保真；
- 启动期清扫孤儿目录；
- onUpdate 调用（from/to 正确、失败回滚）、种子通道 onUpdate。

## 10. 任务拆解

| 任务 | 内容 | 优先级 | 依赖 |
|------|------|--------|------|
| TASK-1 | installAppPackage 两阶段拆分（stage/commit）+ manifestMeta 纯数据读取 + 安装流改造为「stage→握手→commit」 | P0 | — |
| TASK-2 | rename 事务（beginAppTreeTransaction）+ 启动期孤儿目录清扫 | P0 | — |
| TASK-3 | `AppPackageManager.updatePackage` 领域逻辑（版本闸/差量握手/onUpdate/回滚）+ 单测 | P0 | TASK-1, TASK-2 |
| TASK-4 | 路由：POST/GET `/api/apps/[appId]/update` + 三重闸门 + 架构守卫断言 | P0 | TASK-3 |
| TASK-5 | 检查更新服务（npm view 封装、并发上限/TTL/离线降级）+ POST `/api/apps/updates/check` | P1 | — |
| TASK-6 | pendingRestart 派生（GET /api/apps）+ client-entry 进程内钉住 | P1 | TASK-3 |
| TASK-7 | AppStoreModal UI：版本徽标/更新按钮/差量权限确认/重启提示 | P1 | TASK-4, TASK-5, TASK-6 |
| TASK-8 | seedInstaller 重装路径补调 onUpdate | P2 | TASK-3 |
| TASK-9 | 文档：app-integration-guide §生命周期（onUpdate 幂等义务）+ 本计划回链 | P2 | TASK-3 |

## 11. 已拍板决策

1. **生效语义：重启生效**（不做进程内热替换；pendingRestart 可见）。
2. **tarball 应用：允许显式 packageSpec 走更新通道**（保留数据与启用态）。
3. **种子通道补调 onUpdate**（契约闭环）。
4. **无自动更新**（检查只读、更新用户发起）。
5. **握手前置（stage/commit 两阶段）**，安装流同步改造。
6. **零新增持久化状态**（config 不加 installedVersion）。
