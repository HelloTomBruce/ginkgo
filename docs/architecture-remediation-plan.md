# 架构整改方案（应用开发 → dev → 组装 → 安装 → 运行）

> 依据：2026-12 全流程观测（依赖 / 能力 / 数据存储 / 信任边界）。逐条给出「现象与证据 → 设计 → 改动面 → 迁移与兼容 → 测试 → 风险与工作量」。
>
> 总原则：
> 1. **不破坏既有安装**：所有改存储/格式的动作都必须"读旧写新 + 幂等 + 可回滚"。
> 2. **单用户本地优先**：不引入服务端部署形态作为前置条件。
> 3. **契约先行**：新能力只加在 `@ginkgolab/app-sdk`（L0），宿主与包只消费。
> 4. **每批可独立发布**：任一批未完成时系统仍可用，不出现"半新半旧"的强制迁移。

---

## 决策记录（2026-12-12，已确认）

| 决策 | 选择 | 影响 |
| --- | --- | --- |
| W3 信任边界 | **只做 L1**（权限清单 + token 不落 localStorage + 来源标注） | L2（iframe）/L3（子进程）写入 roadmap，本期不承诺 |
| W2 能力单例化 | **全量 services + Tier 规则改写** | 五应用构建配置调整 + 有状态 L2 改 external，工期内含安装态回归 |
| 存储根 | **接受破坏性变更**，随 0.3.0 发布 | cwd 回退删除，附 `storage:migrate` 提示与 release note |
| ai/zod peer | **升级到 `ai@5`**（zod 4 原生） | 服务端 42 个文件受影响（见 W8），单独排期 |
| 版本节奏 | **A + B 合并为 0.3.0** | 一次破坏性窗口处理存储根 + 版本契约 |
| W8 排期 | **排在 C+ 之后**（不与之并行） | 两者都要改 `harness-core` 的面，串行避免互相踩 |
| 文档语言 | **计划/规划/开发过程文档只写中文**，不建 en 镜像 | 本文档即 zh-only；产品与接入文档（已有 en 镜像的）维持双语 |

---

## 0. 问题清单与批次映射

| 编号 | 问题 | 级别 | 批次 |
| --- | --- | --- | --- |
| W1 | 平台与应用之间没有版本契约（无 `engines`、`__GINKGO_RUNTIME__` 无 ABI） | High | B |
| W2 | 能力层被内联复制：同进程两份 datasources manager / N 份 harness-core | High | C |
| W3 | 第三方应用无信任边界：服务端同进程全权限、客户端同源可读 localStorage token | Critical | A（L1）→ D（L2/L3，可选） |
| W4 | 密钥明文落盘（config 0755/0644）、两套密钥存储（config vs .env）、无权限位约束 | High | A |
| W5 | 存储治理：cwd 回退成双根、无 schemaVersion/迁移、workspaces 单文件无锁、无 retention | Medium | A（a）+ E（b/c/d） |
| W6 | 依赖模型残留：内联/外置可能并存、`ai@4` peer 违约（zod 4）、传递依赖不可复现、projection 手工白名单 | Medium | A（a/c）+ B（b） |
| W7 | 细节债：`workspaceStore` 写死 `appId: "general"`、客户端入口无版本化 URL、能力探测"自证档" | Low | A |
| W8 | `ai@4`（peer zod ^3）× 平台 zod 4 的违约；`ai` 直接 import 散落 7 个包（无防腐层） | High | F |

---

## W1 平台 / 应用版本契约

### 现象
- `AppManifest` 有 `version`，但没有 `engines`；宿主全仓无版本校验（`grep engines|minPlatform` 为空）。
- `window.__GINKGO_RUNTIME__` 无 `abiVersion`；兼容靠"字段缺失 → 插件自行容错"，不兼容只能运行时 `TypeError`。

### 设计
```ts
// app-sdk（L0）
export interface AppManifest {
  // ...
  /** 应用要求的平台版本范围（semver range，如 ">=0.3 `<0.5`"）；缺省 = 任意（仅告警） */
  engines?: { platform?: string };
  /** 客户端运行期 ABI：应用编译时针对的 __GINKGO_RUNTIME__ 版本（整数，只增） */
  clientAbi?: number;
}

export const PLATFORM_APP_API_VERSION = "0.3.0"; // 随平台发布改
export const CLIENT_RUNTIME_ABI_VERSION = 1;    // 只在破坏性变更时 +1

/** 纯函数：判定兼容性，返回显式原因（宿主/应用两侧共用，可单测） */
export function checkAppCompatibility(
  manifest: AppManifest,
  host: { platformVersion: string; clientAbi: number }
): { ok: true } | { ok: false; reason: "platform" | "abi"; detail: string };
```

- 运行时桥挂 `abiVersion`：`window.__GINKGO_RUNTIME__.abiVersion = 1`（getter 或静态值）。
- 校验点收敛为**一处**：`bootstrap` / `packageManager` / `seedInstaller` 三条装载路径都调用
  `checkAppCompatibility`；不通过 → **不注册**，`loadError` 文案给出「要求 `>=0.3`，当前 `0.2.1`」。
- 安装期（`/api/apps/install`、`AppPackageManager.installPackage`）只做**预检**：不兼容时返回 409 +
  人类可读原因（是否允许"强制安装"由产品决定，默认不允许）。
- dev 源码通道（`workspaceApps*Dev`）不走版本校验——它同仓库同版本。

### 改动面
| 文件 | 改动 |
| --- | --- |
| `packages/ginkgo-app-sdk/src/types.ts` | `engines` / `clientAbi` / 常量 / `checkAppCompatibility` |
| `packages/ginkgo-app-sdk/src/index.ts` | 导出 |
| `src/lib/apps/clientRuntimeBridge.ts` | 挂 `abiVersion` |
| `src/lib/apps/bootstrap.ts`、`packageManager.ts`、`seedInstaller.ts` | 装载前校验 |
| 五个内置应用 `manifest.ts` / `clientContract.ts` | 声明 `engines.platform`、`clientAbi: 1` |
| `docs/app-integration-guide.md` + EN | 新增「兼容性与版本」章节 |

### 迁移与兼容
- 无 `engines` 的应用：**宽容放行 + 控制台/健康页告警**（`unverified:engines`），下个大版本（0.4）收紧为拒绝。
- 迁移用回归用例固化：旧宿主(0.2) × 新应用(要求 ≥0.3) → 拒绝且文案正确；新宿主 × 旧应用 → 放行 + 告警。

### 测试
- 纯函数矩阵（platform 命中/不命中/无声明/非法 range；abi 相等/更小/更大）。
- 三条装载路径各一条集成用例（注入不兼容 manifest → 不注册、错误可见）。
- 客户端：IIFE 读 `abiVersion` 缺失时应降级不抛错（旧宿主）。

### 风险 / 工作量
- 风险：semver range 解析引入依赖（`semver` 已在传递依赖里，可考虑手写最小实现以零新增依赖）。
- 工作量：**1–1.5 天**（含文档与矩阵测试）。

---

## W2 能力单例化（停止内联有状态 L2）

### 现象
- `app-analytics/src/install.ts` 自带 `createDatasourceManager({ configPath: config/datasources.json })`，
  注释假设"安装形态独立进程不与宿主共存"——**实际同进程**；宿主 `/api/datasources` 也有一份 manager。
- 后果：两份配置缓存互不知情（设置里改完，应用侧可能仍用旧值）；`@ginkgolab/*` 每个应用各一份，
  模块级单例（连接缓存、工具注册、遥测）全部不共享。

### 设计（两步走）
**Step 1 — 注入面（不改变 Tier）**
```ts
// app-sdk
export interface AppServerServices {
  datasources: {
    list(): Promise<SourceDescriptor[]>;          // 脱敏
    resolve(id: string): Promise<ResolvedSource>; // 连接信息只在平台内部
    features(): { crossSource: boolean };
  };
  artifacts: {
    store: AnalyticsArtifactServices["dashboards"]; // 应用仍拥有实现，平台提供存储位置
    refresh(id: string): Promise<void>;
  };
  storage: { configDir: string; dataDir: string; filesDir: string }; // 只读路径，写只能是平台代管
  secrets: { get(name: string): Promise<string | null> }; // 平台托管，见 W4
  logger: { info/warn/error(...) };
}
```
- 宿主组装单例：`src/lib/apps/serverServices.ts`，在 `resolveAppPrompt` / analyze handler 里注入
  `ctx.services`；内置（源码）与安装（dist）两条形态拿到**同一个实例**。
- 应用侧删除自建 manager（analytics 先试点），改为 `ctx.services.datasources.*`。

**Step 2 — Tier 规则更新（本期做）**

| L2 包 | 判定 | 处理 |
| --- | --- | --- |
| `app-sdk` | 纯契约 + 纯函数 | 继续内联 |
| `chart-spec`、`models` | 纯数据/纯函数 | 继续内联 |
| `datasources` | 有状态（manager 缓存、连接池） | **external + runtime 供给** |
| `harness-core` | 有状态（工具注册、MCP 客户端、上下文裁剪） | **external + runtime 供给** |
| `sandbox` | 有状态（检查点、工作区句柄） | **external + runtime 供给** |
| `components`（客户端） | 纯 UI | 客户端 IIFE 继续内联（走 `__GINKGO_RUNTIME__` 的 React） |
| `diagram` | 含资产目录 | 保持现策略（代码内联 + 资产走 runtime 镜像） |

- tsup：`noExternal: [/^@ginkgolab\//]` 收窄为显式名单 `["@ginkgolab/app-sdk","@ginkgolab/chart-spec","@ginkgolab/models"]`；
  其余 `@ginkgolab/*` 落在 `external`（tsup 对 `dependencies` 自动 external，配合 W6(a) 的互斥断言）。
- 安装态：这些包已在 runtime 平铺根（随 CLI 发布），`dependencies` 里声明即可供给，零下载。
- 客户端入口（`client-runtime.global.js`）不受影响：它内联的是 React 之外的纯 UI 代码。

### 改动面
| 文件 | 改动 |
| --- | --- |
| `packages/ginkgo-app-sdk/src/types.ts` | `AppServerServices` + `AppServerContext.services?` |
| `src/lib/apps/serverServices.ts`（新） | 单例组装与注入 |
| `src/lib/apps/runtimeServers.ts`、`packages/ginkgo-llm/src/turnAssembly.ts` | 组装 ctx 时带 services |
| `packages/apps/app-analytics/src/install.ts`（试点） | 删除自建 manager，改用注入 |
| 五个应用 `tsup.config.ts` | Tier 名单调整 |
| `docs/app-integration-guide.md` §4.10 + EN | Tier 规则改写 |

### 迁移与兼容
- `ctx.services` 为可选：旧应用（未使用）继续走自建路径——**但**自建 manager 与平台 manager 并存的问题
  只在应用改了之后消失，所以要在文档里把"自建管理器"标为 deprecated，并在 0.4 移除。
- 分应用灰度：analytics → ppt/video（用 sandbox）→ general/design。

### 测试
- 端到端："设置里改数据源 → 应用侧 tools/healthCheck 立即读到新值"（当前会失败的用例，先写红）。
- 单例断言：同一进程内 `services.datasources` 与宿主 HTTP 面 `getDatasourcesHttp()` 拿到同一实例（`===`）。

### 风险 / 工作量
- 风险：Tier 规则改变会让 dist 体积变大（external 后不再打包），需重测安装态依赖是否齐备；`sandbox` 若被
  宿主与多个应用同时持有，必须确认其单例语义（工具注册表是否幂等）。
- 工作量：Step 1 **1–2 天**；Step 2 **3–5 天**（含五应用回归与打包校验）。

---

## W3 信任边界（三级渐进）

### 现象
- 服务端：`install.js` 与宿主**同进程**，任意 `fs`/`net`，可读 `~/.ginkgo/config/*`（含 token）。
- 客户端：IIFE 同源执行，`__GINKGO_RUNTIME__` 直接给宿主 React；部署 token 在
  `localStorage["ginkgo_access_token"]`，任何已装应用可读。
- `manifest.permissions` 只过滤**内置工具**，不构成能力沙箱。

### 设计（**本期只做 L1**；L2/L3 记录在案、不排期）
**L1（权限与可见性，1–2 天）**
- 安装/启用时展示权限清单（`permissions` 展开为人类可读能力项）+「该应用将获得本机完整访问权」确认；
  权限清单未声明视为"全部"。
- 客户端 token 从 `localStorage` 改为**由宿主注入**（`__GINKGO_RUNTIME__.authHeader()` 按需签发，或
  页面启动时一次性注入内存变量），不再放在可被同源脚本读取的持久存储。
- 安装来源标注（registry / 本地 tarball / workspace 源码），UI 明示。

**L2（客户端隔离，3–5 天）**
- 客户端入口改为 `<iframe sandbox="allow-scripts">` + `postMessage` 桥：注入的 runtime 只暴露
  `React`/`jsxRuntime`/`ui` 组件白名单 + 受控 API（无 token、无 DOM 访问）。
- 宿主侧桥接层：`pluginHost.ts` 把组件树渲染进 iframe 的目标容器（用 `createPortal` 反向不可行，
  采用"宿主在 iframe 内挂 React 根 + 事件/数据往返"）。
- 兼容：旧应用无 `clientAbi` → 先走同页路径 + 告警，`clientAbi >= 2` 强制隔离。

**L3（服务端隔离，长期，≥2 周）**
- install 形态应用改为 child process（`utilityProcess`/`fork`）+ RPC（`tools`/`prompt`/`artifacts`）；
  或先用 Node 22 `process.permission` + 自定义 `require` 拦截做"软沙箱"。
- `permissions` 扩展为能力授予：`fs.read: [paths]`、`net: [hosts]`、`secrets: [names]`，未授予即拒。

### 改动面
- L1：`/api/apps/install`、`AppStoreModal`、`registry`（manifest 权限展开）、`auth.ts` + `clientRuntimeBridge.ts`。
- L2：新增 `src/lib/apps/pluginSandbox.ts`、`/api/apps/[appId]/client-entry` 改造、`clientRuntimeMerge` 调整。
- L3：新增 `src/lib/apps/pluginHost/`（进程管理 + RPC），`packageManager` 装配方式改变。

### 迁移与兼容
- L1 无破坏；L2 需要给所有内置应用补 `clientAbi`；L3 需要应用把"直接 `import fs`"改成 `ctx.services`（依赖 W2）。

### 测试
- L1：权限清单渲染快照 + 安装确认流；token 不再出现在 localStorage（断言）。
- L2：隔离 iframe 内组件能渲染、事件能回传；跨 iframe 的恶意 `window.parent` 访问被 sandbox 拦。
- L3：进程隔离下工具调用/产物读写端到端。

### 风险 / 工作量
- 风险最高（尤其 L2 的 iframe 渲染桥，涉及 React 版本共享与样式隔离）。
- 若"第三方应用市场"不在近期计划内，**只做 L1**，L2/L3 明确写入 roadmap 不承诺时间。

---

## W4 密钥治理

### 现象
- `config/*.json` 明文存 MCP token 与 DB DSN；目录 `0755`、文件 `0644`（实测），全仓无 `chmod/0o600`。
- Provider API key 在 `.env`（另一套存储、同样无权限位）。
- DSN 在 API 响应已脱敏（`maskedConnectionString`）✓，但落盘与日志无保护。

### 设计
```
$GINKGO_HOME/
  secrets/                 0700
    mcp/`<id>`.json          0600   {"headers": {...}}
    datasources/`<id>`.json  0600   {"connectionString": "..."}
  config/                  0700
    mcp-servers.json       ← 引用语义：{ id, url, enabled, secretRef: "mcp/`<id>`" }（无明文）
    datasources.json       ← { id, name, kind, dbType, enabled, secretRef: "datasources/`<id>`" }
```
- 新增 `src/lib/secrets.ts`：`get(dir)`、`set(ref, obj)`（原子写 + `chmod 600`）、`remove(ref)`；
  目录 `chmod 700`（Windows 尽力而为 + 文档说明）。
- API：`GET` 只返回 masked；`PUT` 收到 `MASKED_PLACEHOLDER`（`"***"`，已有）时**保留原值**（复用现有语义）。
- 迁移（幂等）：读取时"`secretRef` 优先，回落旧明文字段"；首次写入时把明文搬进 `secrets/` 并从 config 摘除，
  留 `.bak` 一次。启动时若发现 config 仍有明文字段 → 自动迁移 + 日志。
- `.env`：CLI 首次创建即 `chmod 600`；启动校验并在不合规时告警。

### 改动面
| 文件 | 改动 |
| --- | --- |
| `src/lib/secrets.ts`（新） | 秘密读写 + 权限 |
| `src/lib/storagePaths.ts` | 新增 `getSecretsDir()`（`StorageCategory` 加 `secrets`） |
| `packages/ginkgo-datasources/src/config.ts` | `secretRef` 支持 + 迁移读取 |
| `packages/ginkgo-datasources/src/manager.ts` | 保存时拆分敏感字段 |
| MCP 配置读写（`mcp-servers.json` 消费方） | `secretRef` 支持 |
| `packages/ginkgo-cli/lib/env-file.mjs` | 0600 + 校验 |

### 迁移与兼容
- 完全向后兼容（读旧写新）；一个版本后（0.4）可删除旧明文字段读取逻辑。
- 升级后首次启动会**改动用户文件**（摘除明文）——必须留 `.bak` 并在日志里说明。

### 测试
- 权限位断言（POSIX 下）；迁移幂等（跑两次结果一致）；masked round-trip（不改密码保存不应覆盖）；
  config 中不再出现 `connectionString`/`headers` 明文。

### 风险 / 工作量
- 风险：第三方读取 config 的代码路径（如应用内联的 manager）会看不到明文 → 必须同时完成 W2 Step 1
  的 datasources 注入，或保证 `secretRef` 读取逻辑在 L2 包里（推荐后者，独立可做）。
- 工作量：**1.5–2 天**。

---

## W5 存储治理

### W5(a) 存储根收敛（批次 A）
**现象**：`storagePaths.ts:52` 在 cwd 存在 `data/` 或 `config/` 时把根设成 cwd → CLI 用户（`~/.ginkgo`）与
`next start` 用户（cwd）两条入口两种根。

**设计**
- 解析顺序改为：`GINKGO_HOME` → `GINKGO_DATA_DIR`（兼容）→ `~/.ginkgo`。
- 新增显式 opt-in：`--local` / `GINKGO_LOCAL_STORAGE=1` 才使用 cwd。
- 启动打印一行：`存储根: /Users/x/.ginkgo（来源: 默认）`。
- 若检测到 cwd 有旧布局且未显式指定 → 打印迁移提示（不自动搬）：
  `检测到 ./data 与 ./config（旧布局）。运行 ginkgo storage:migrate --from . 迁到 ~/.ginkgo。`

**改动面**：`storagePaths.ts`（含测试重写）、`bin/ginkgo.mjs`（打印与参数）、`docs/guide/environment-variables.md` + EN。
**迁移**：保持 `GINKGO_DATA_DIR` 兼容；老用户按提示 migrate。**破坏性**（需在 release note 说明）。

### W5(b) 格式版本与迁移链（批次 E）
- 每个持久化文件加 `schemaVersion: number`（config/*、sessions、workspaces）。
- 新增 `src/lib/storageMigrations.ts`：`migrations: Record<number, (data) => data>`，逐版本升；
  失败则写 `.bak` 并保留旧文件，返回明确错误。
- `storage:migrate` 命令扩展为"文件搬迁 + 格式升级"。

### W5(c) 一致性（批次 E）
- 抽象 `JsonCollectionStore<T>`：每项一文件 + 原子写 + 索引（`_index.json` 可选）+ 上限；
  sessions / workspaces / dashboards 统一实现，消除"单文件全量重写"（当前 workspaces 无锁丢更新）。
- `workspaceStore` 的 `appId: "general"` 改为 `DEFAULT_APP_ID`（W7）。

### W5(d) retention（批次 E）
- 配置项：`storage.retention = { workspacesMaxBytes?: number; workspacesMaxAgeDays?: number; sessionsMax?: number }`。
- 启动后低优先级异步清理（不阻塞）；日志记录删除量；提供 `--dry-run` 的 doctor 命令。

### W5(e) `logs` 类别（批次 A，5 分钟）
- 落地使用（`logs/` 存诊断日志）或从 `StorageCategory` 删除。**建议落地**，用于"自愈/安装/迁移"留痕。

---

## W6 依赖模型收敛

### W6(a) 内联/外置互斥断言（批次 A）
- 组装期规则：若某包在 runtime 平铺根存在，则应用产物**不得**内联它（反之亦然），除显式 allowlist。
- 实现：`scripts/lib/app-runtime-deps.mjs` 增加 `assertNoDualSource(appDir, runtimeNm)`；`verify-pack` 调用。
- 现状特例：`zod`（内联）与 runtime zod 并存 → 需要决策：**统一 external**（推荐，配合 W2 Step 2），
  或保留内联并 allowlist。

### W6(b) peer 断言（批次 B，先做断言；升级见 W8）
- 组装期加断言：无 unmet peer（读取 lock / `npm ls --depth=0` 判定），把"靠 `--legacy-peer-deps` 吞掉"
  变成显式豁免清单——每条豁免必须写理由，避免静默积累。
- 真正的修正是 W8（升 `ai@5`）。

### W6(c) 可复现（批次 A）
- 安装时写 `plugins/.resolved.json`：`{ "<pkg>": { version, integrity, from: "runtime"|"npm" } }`。
- 再安装同版本应用时优先复用已记录版本（`--prefer-frozen`），不一致时告警。
- 发布侧：`verify-pack` 断言应用 `dependencies` 为**精确版本**（或全部 `^` 且允许漂移，二选一，建议前者）。

### W6(d) projection 派生（批次 B）
- 把 `buildClientProjection` 的 31 行手工列表改为：`CLIENT_DATA_FIELDS` 常量数组 + 类型约束
  （`Record<keyof AppClientContract, boolean>` 通过 `satisfies` 保证新增字段必须表态）。
- 派生函数 `pickDataFields(client, fields)`，新增字段编译期提醒，避免"加了 messages 忘了投影"复发。

---

## W7 细节债（批次 A）

| 项 | 改动 |
| --- | --- |
| `workspaceStore.ts:66` 的 `appId: "general"` | 改用 `DEFAULT_APP_ID`（或引入中性 workspace 绑定） |
| 客户端入口无版本化 URL | `/api/apps/[appId]/client-entry?v=<pkgVersion>` + `immutable` 缓存 |
| 能力探测"自证档" | 拓扑上标 `unverified`，UI 显示"未验证"而非"就绪" |
| 架构守卫覆盖 | 增加"宿主 `src/lib/**` 不得出现 appId 字面量（白名单：registry/defaultAppsConfig）" |

---

## W8 `ai@5` 升级（含防腐层）

### 现象
- runtime `ai@4.3.19` 的 peer 是 `zod@^3`，平台是 `zod@4.6.7` → 安装器靠 `--legacy-peer-deps` 通过。
- `ai` 被 **7 个包 + 1 个应用**直接 import（`ginkgo-llm` 18 文件、`ginkgo-harness-core` 17 文件，其余各 1–2），
  意味着厂商 SDK 的 API 直接铺在核心编排与工具层——**没有防腐层**，每次大版本升级都是全仓手术。

### 设计（先抽象、再升级）
1. **防腐层（半天的活，价值最高）**：新增 `packages/ginkgo-llm/src/ai/`（内部模块），把用到的 ai 能力收敛为
   少量自有类型与函数：
   ```ts
   // packages/ginkgo-llm/src/ai/index.ts —— 全仓唯一的 `from "ai"` 出口（守卫断言）
   export type { LlmMessage, LlmTool, StreamPart, ... } from "./types";
   export { streamTextCompat, stepBudget, repairToolCall } from "./compat";
   ```
   守卫：除 `packages/ginkgo-llm/src/ai/**` 外，任何文件 `from "ai"` 即失败（`architecture-guards`）。
2. **升级到 ai@5**：只改防腐层内部 + 类型适配：
   - `CoreMessage`/`CoreTool` → `ModelMessage`/`Tool`；`parameters` → `inputSchema`；
   - `maxSteps` → `stopWhen: stepCountIs(n)`；
   - 流式 part 名（`text-delta`/`tool-call`/`finish-step`…）在 handler 的协议映射处集中适配
     （前端不解析原始 part，`src/` 零命中，风险可控）；
   - provider 包（`@ai-sdk/*`）同步升版本。
3. **回归重点**：`handler.ts` 的流式映射、工具调用/修复、HITL、缓存断点、压缩器；`harness-core` 的 17 个工具文件。

### 改动面
`packages/ginkgo-llm/src/ai/**`（新）、`handler.ts`、`streamPipeline.ts`、`modelParams.ts`、
`packages/ginkgo-harness-core/src/tools/**`、`packages/ginkgo-browser|web|diagram|sandbox|datasources`
各 1–2 处 import、`apps/app-analytics` 1 处；根与各包 `package.json` 的 `ai` 版本。

### 测试
- 防腐层：api 快照测试（自有类型覆盖到的 ai 行为）+ guard 断言。
- 全链路：`vitest`（llm/harness-core 现有 ~600 用例）+ 真实模型 eval（`tier-b` 已有框架，按需跑）。
- 手工：流式输出、工具调用、审批（HITL）、上下文压缩各跑一遍。

### 风险 / 工作量
- 风险：v5 的消息模型与流式协议是**破坏性重写**，`harness-core` 工具层 17 文件需逐个核对；LLM 层用例多，
  回归面大但可自动化。
- 工作量：防腐层 0.5 天 + 升级与回归 **3–5 天**；不建议与 0.3.0 的同窗口混发。

---

## 批次与验收

| 批次 | 内容 | 验收（Done 定义） | 估时 |
| --- | --- | --- | --- |
| **A** | W7 + W4 密钥 + W5(a)(e) 存储根 + W6(a)(c) 依赖互斥/可复现 | `pnpm verify` 绿；权限位/迁移幂等用例；`pkg:verify` 新断言 | 2–3 天 |
| **B** | W1 版本契约 + W6(b)(d) peer 断言/projection 派生 + **W3 L1** | ✅ **已完成（2026-12-14）**：compatibility.ts 纯函数（含 semver ^ 对 0.x 锁 minor 语义）+ 10 用例矩阵；装载路径（registerInstalledApps）与安装预检（不兼容→回滚+incompatible_app 409）双接入；runtimeBridge 暴露 abiVersion；五应用 manifest 声明 engines/clientAbi；未声明→放行+告警（0.4 收紧拒绝）；全权确认握手（未声明 permissions=完整访问权，409+fullAccess，前端警告面板）；token 移入 sessionStorage（legacy 接管）；安装来源留痕 installSource+来源标签；peer 断言（optional peer 跳过，豁免清单仅 ai/zod 一条）；projection 从 FIELD_DISPOSITION 登记表派生（satisfies 强制新字段表态） | ✅ |
| **→ 0.3.0** | **A + B 合并发布**（一次破坏性窗口：存储根） | release note 置顶存储根变更 + `storage:migrate` 提示 | — |
| **C** | W2 Step 1：canonical 单例（analytics 试点） | ✅ **已完成（2026-12-14）**：datasources 管理器收敛为 canonical 单例——宿主 `src/lib/datasources.ts` 无条件写 `globalThis.__ginkgo_datasources__`，analytics 安装形态优先复用（独立使用时才自建，命名空间隔离）；验收用例先红后绿（宿主实例 === 应用实例 + 共享写入立即可见）。**决策**：`ctx.services` 的 per-request 注入深度重构移入 C+——analytics server 在模块作用域捕获 manager（闭包），per-request 注入需要重构全部方法的取用方式；而 canonical 单例已消除实际缺陷（双实例连接池/secrets 接线分裂），且配置本身有 mtime 失效兜底。C+ 随 Tier external 化（datasources 改 runtime 供给）一并处理，避免同一文件两次重构 | ✅ |
| **C+** | W2 Step 2：五应用 Tier 规则改写 | ✅ **已完成（2026-12-14，含 diagram 修订）**：五应用服务端 tsup noExternal 收窄为纯函数/纯 UI 包（app-sdk/chart-spec/models/components/web）；**全部有状态 L2 外部化 + runtime 供给——含 diagram**（评审修订：diagram 是能力包，应用生命周期按需声明即可，不该因"服务端消费代码"留在应用包里）。供给形态：`runtime/packages/ginkgo-diagram` 单根承载 **dist 代码 + assets/references/scripts 资产**（assetResolver 的 package-json 策略恰好要求同根），assemble 11.5 用 pnpm pack 覆盖式解包；plugins 树对 diagram 的符号链接（resolveRuntimePackageSource 专门分支）代码/资产同源；裁剪断言允许 dist/、仍禁止 src//test-fixtures/。assemble 8.6 L2 镜像 7 包 + @ai-sdk 闭包（置于 hoisted 重建后）；双源告警 **0**；e2e：general/analytics ready（diagram 代码+资产双通道）、种子/动态安装零下载；cli:smoke 两场景绿。**教训**：launcher 跑 standalone 编译副本，改 src 后必须 `pnpm build` | ✅ |
| **→ 0.3.x / 0.4.0** | C 走 `0.3.x`（无破坏）；C+ 随 `0.4.0` | — | — |
| **E** | W5(b)(c)(d) 存储治理 | ✅ **已完成（2026-12-14，`a2af56e` + 评审修复 `2fde6ab`）**：JsonCollectionStore（每项一文件+原子写+迁移链，tmp 名含随机段防并发撞名）；workspaceStore 迁移为每项一文件（旧单文件自动迁移 .bak-v1；并发用例锁定——旧实现并发创建丢工作区）；storageRetention 清理**会话沙箱目录**（按 mtime/数量）+ `ginkgo doctor [--apply]`。**评审 Critical**：初版清理目标捏造了 sandbox/`<id>` 布局且删记录孤儿化会话引用（实测 apply 后沙箱残留、清理空转）——已重设计为目录语义；JsonCollectionStore 补 id 白名单校验（防路径穿越） | ✅ |
| **F** | W8 `ai@5`（含防腐层）——**排在 C+ 之后，不与之并行** | **F-1 已完成（2026-12-14，`de620da`）**：防腐层落地——llm/harness-core 各持 `src/ai/` 唯一出口（41 文件机械改写、类型改项目名 Llm*/Hc*、每包 ai-guard 守卫），llm+harness 298 用例全绿、零行为变化。**F-2 已完成（2026-12-14，专项会话 TASK-060~064）**：`ai@4.3.19 → 5.0.299`（`@ai-sdk/openai 2.0.146`/`@ai-sdk/anthropic 2.0.117`/`@ai-sdk/react 2.0.302`，宿主显式 ai 依赖）跨栈协议迁移——① 服务端：两防腐层改写 v5 映射（ModelMessage/Tool/UIMessageStreamWriter/LanguageModelMiddleware）、streamText 选项迁移（maxOutputTokens/stopWhen/activeTools/repairToolCall 新回调形状）、AI SDK 工具定义 parameters→inputSchema 全仓、cacheBreakpoints middleware v2、openai provider 钉 `.chat`（v2 缺省 Responses API）+ 平台身份头改 fetch 层最终落笔（v5 UA 后缀覆盖问题）；② 流式管线：createUIMessageStream(Response) 拼装、pumpDataStream 改对象流（行缓冲消失）、writeData/writeMessageAnnotation → data-ginkgo data part（streamWriter.ts 收敛平台载荷契约）、错误响应/降级流/StreamHub 重放头全量换 x-vercel-ai-ui-message-stream；③ 前端：useChat v2（sendMessage/regenerate/status 派生/自持 input/attachments→FileUIPart/onData 收集载荷）、props.body 显式合并（修复 sources 丢失）、重连 regenerate 语义保持；④ UI 层：uiMessage.ts 视图模型适配层（v5 扁平 tool part → 宿主自绘形状，22 处消费点零改动）+ normalizeLegacyMessage 存量会话读旧写新（12 单测）；⑤ usage 字段 inputTokens/outputTokens（平台 payload 字段保持自有契约）。**peer 断言豁免清单 ai/zod 条目按约定摘除（回归零条）**。验收：全仓 vitest 2524 用例全绿、`pnpm verify` 四道门禁 + `pkg:verify`（双源告警清零）+ `cli:assemble`（peer 断言零豁免通过，runtime 闭包 ai@5.0.299 实证）+ `cli:smoke` 双场景、根 typecheck 0 error、浏览器端到端冒烟（存量会话渲染 + 无 Key 降级流 v5 SSE 实测渲染 InsightBox 卡片）；唯一遗留：真实模型 eval 六链路（流式/工具/fallback/HITL/压缩/重连）待有 Key 的 dev 环境人工走查（mock 层已全覆盖）。 | F-1 ✅ / F-2 ✅ |

**执行顺序（串行主线）**：**0.3.0（A+B）→ C（0.3.x）→ C+（0.4.0）→ E → F（ai@5）**；W3 L2/L3 待市场时间点。

- C+ 与 F 都改 `harness-core` 的面，**不并行**；
- E（存储治理）与 C+ 无文件交集，可在 C+ 之后与 F 之间插入，也可与之并行；
- 每批发布前跑 `pnpm verify` + `pkg:verify` + `cli:smoke`，破坏性批次（含 0.3.0）额外写 release note。

---

## 实施状态（批次 A 进行中）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| W4 密钥治理 | ✅ 完成 | `src/lib/secrets.ts`（0600/0700 + 原子写 + 路径穿越拒绝）；数据源连接串拆分（`secretRef`）、MCP headers 拆分；启动期**一次性迁移**（数据源 + MCP，e2e 实测）；`.env` 加载时自动收紧 0600 并告警；脱敏值更新沿用原口令、脱敏值新建报错 |
| W5(a) 存储根收敛 | ✅ 完成 | 删除 cwd 隐式回退；`GINKGO_LOCAL_STORAGE=1` / `--local` 显式声明；CLI 打印解析来源 + 旧布局迁移提示；`pnpm dev`/`pnpm start` 经 `scripts/with-local-storage.mjs` 注入显式开关（跨平台，不写 shell 前缀赋值） |
| W6(a) 内联/外置双源 | ✅ 告警接入 | `detectDualSource` 只对**有状态库**（zod / ai / @ai-sdk / @ginkgolab）判定，`pkg:verify` 打印；当前告警：video/design 的 `zod`、analytics 的 `ai`（W2 Step 2 清零后转硬失败） |
| W7 细节债 | ✅ 完成 | `workspaceStore` 默认 appId 改 `DEFAULT_APP_ID`；能力探测"自证档"标 `verified:false`；新增守卫「宿主 `src/lib` 不得出现 appId 字面量」；**assets 路由支持 `?v=<版本>`**：版本与已装包一致才给 `immutable`，不带 `v` 时保持 `max-age=300` |
| W6(c) 可复现 | ✅ 完成（按"可验证"而非"强锁"） | `plugins/.resolved.json` 记录**实际装下**的版本 + integrity + 来源（runtime/registry）；再装时比对并回传 `treeDrift`；`GINKGO_APP_INSTALL_FROZEN=1` 时**在落地任何依赖前**拒绝（避免半新半旧树）；卸载时按"盘上是否还存在"自愈索引。未做：把 npm 解析强制钉回记录版本（需重写解析输入，风险高于收益，列为后续可选） |
| W6(b) peer 断言 | ⏳ 待办（批次 B） | |
| W1 / W3 L1 | ⏳ 待办（批次 B） | |

**验证**：`eslint` / `tsc` 干净；`vitest` 2434 passed；`pnpm build` + `cli:assemble` + `cli:smoke` 通过；`pkg:verify` 通过（含种子安全 + 双源告警）；e2e 实测「旧格式配置 → 启动自动迁移 → config 无口令 / secrets 0600 / API 脱敏」。

---

## 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| 存储根收敛导致老用户"数据不见" | 启动显式打印根 + 旧布局提示 + `storage:migrate`；release note 置顶 |
| 密钥迁移改写用户文件 | `.bak` + 幂等 + 迁移日志；失败保留原文件 |
| Tier 规则改动导致安装态缺包 | `pkg:verify` 依赖面断言 + `cli:smoke` 双场景 |
| iframe 隔离导致内置应用渲染回归 | 按应用灰度（先非核心），保留同页回退开关 |
| 能力注入面（W2）过度设计 | 先只做 `datasources` + `artifacts` 两个真实痛点，其余按需 |

---

## 剩余待确认
1. ~~W8（ai@5）排期~~ → **已解决（2026-12-14）**：F-2 专项完成，批次 F 全部落账（见批次表）。
2. 是否需要把本文档同步一份英文版（`docs/en/architecture-remediation-plan.md`）？
