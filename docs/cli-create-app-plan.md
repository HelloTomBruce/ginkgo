# CLI 应用脚手架（ginkgo create）与能力可发现性开发计划

> 读者：本仓库开发者。状态：设计定稿，待实施。
> 关联：[app-integration-guide.md](app-integration-guide.md)（接入规范）、
> [app-update-plan.md](app-update-plan.md)（应用更新能力）、
> `packages/ginkgo-app-build/template/`（模板源）、
> `packages/ginkgo-app-sdk/src/contracts/`（契约事实来源）。

## 1. 背景与目标

CLI 已有完整开发链路（`ginkgo dev` dev-link 监听产物自动重启、
`link/unlink/links` 长期链接），缺两个环节：

1. **链路起点**：创建应用——模板雏形存在于
   `packages/ginkgo-app-build/template/`，但未随包发布、无脚手架命令，
   且模板本身已与 0.4 契约漂移（见 §2）。
2. **可发现性**：开发者「能注入哪些能力、能开发哪些扩展点、规范是什么」
   的答案散落在 SDK 类型/JSDoc、接入指南、模板注释、运行时守卫四处，
   缺从同一事实出发的目录层。

目标：`ginkgo create` 一键产出**契约对齐、可立即 dev-link 开发**的应用
工程；以「一源三投影」让能力契约可查询、可校验、漂移即 CI 显形。

## 2. 现状关键发现

1. **模板当前是坏的**：`manifestMeta.ts` 未声明 `engines.platform` /
   `clientAbi`，0.4 起 `devAppLoader` 对未声明的包直接拒载
   （`src/lib/apps/devAppLoader.ts`）——照抄模板第一步即报错。
2. 模板依赖版本 `@ginkgolab/app-sdk: ^0.3.0` 滞后于当前发布（0.4.x）。
3. `tsup.config.ts` 注释写 `dist/install.mjs`，实际产物 `dist/install.js`。
4. **版本单一事实来源已就位**：app-sdk 导出
   `PLATFORM_APP_API_VERSION` / `CLIENT_RUNTIME_ABI_VERSION`；15 个包经
   `pnpm pkg:bump` 统一升版——CLI 可给自己的版本盖章，机制上消除漂移。
5. 官方应用兼容声明口径：`engines.platform: ">=0.3.0 <0.4.0"` +
   `clientAbi: 1`（`packages/apps/app-general/src/manifestMeta.ts`）。
6. `ginkgo` CLI 为纯 ESM 启动器（`bin/ginkgo.mjs` + `lib/*.mjs`），
   子命令分发在 `main()`；`@ginkgolab/app-sdk` 已在 bundleDependencies
   中，CLI 运行期可直接 import 其常量。

## 3. ginkgo create 设计

### 3.1 命令形态

```
ginkgo create <目录>                 # 交互式（TTY 逐项询问，全部有默认值）
ginkgo create <目录> --yes           # 非交互，全默认值（CI/脚本场景）
选项：
  --id <appId>            应用 id（默认：目录名规范化）
  --name <显示名>          默认：目录名
  --package <@scope/name>  默认：@local/<目录名>（发布前换成自己的 scope）
  --description <描述>
  --template basic        模板（v1 仅 basic，预留扩展位）
  --install               创建后立即装依赖（自动探测 pnpm/npm/yarn）
```

### 3.2 模板归属与分发（单一事实来源）

- **源**：`packages/ginkgo-app-build/template/`（与构建契约同包，
  presets 演进模板必须跟随）；
- **分发**：`pnpm cli:assemble` 把模板同步进
  `packages/ginkgo-cli/templates/app/`（与 seeds 同款组装语义，提交入库），
  `cli` 的 `files` 增加 `templates`；
- **守卫**：新增组装漂移测试（对照 `src/lib/cli-seeds-guard.test.ts`
  先例），源与分发不一致即测试失败；
- **运行时解析**：`ginkgo create` 优先用 CLI 包内 `templates/app/`；
  仓库内开发回退到 `../ginkgo-app-build/template`（兄弟目录，确定性路径，
  注释锁定）。

### 3.3 Token 替换（盖章）

| 占位符 | 取值来源 |
|--------|----------|
| `__APP_ID__` / `__APP_NAME__` / `__PACKAGE_NAME__` / `__APP_DESCRIPTION__` | 用户输入 |
| `__GINKGO_VERSION__`（deps：`@ginkgolab/app-sdk` / `@ginkgolab/app-build`） | CLI 自身 package.json 版本（`^{version}`，锁步发布保证对齐） |
| `__PLATFORM_RANGE__`（engines.platform） | CLI 捆绑 app-sdk 的 `PLATFORM_APP_API_VERSION`（如 `>=0.3.0 <0.4.0`；读取失败回退模板静态值 + 告警） |
| `__CLIENT_ABI__`（clientAbi） | 同上 `CLIENT_RUNTIME_ABI_VERSION` |

依赖版本与兼容字段全部运行时盖章，模板源里只放占位符——版本漂移在
机制上不可能再发生。

### 3.4 校验（与宿主词汇同源）

- 目录：不存在或为空（非空直接拒绝，不做 `--force` 覆盖）；
- appId：`/^[a-z0-9][a-z0-9_-]{0,63}$/`（与 `devAppLoader` /
  `seedInstaller` 同一正则）；
- package name：`@scope/name`（与 `appSpec.SCOPED_NPM_SPEC` 同形）。

### 3.5 模板内容修订（修坏 + 补强）

1. manifestMeta 补 `engines`/`clientAbi` 占位声明（修复「模板即拒载」）；
2. tsup 注释 `install.mjs` → `install.js`；
3. 补 `.gitignore`（`node_modules`/`dist`）；
4. README 的 `cp -r` 指引换成 `ginkgo create` 闭环；
5. `bundledDeps` 注释补充「构建期断言锁死声明与产物一致，加依赖需同步」。

### 3.6 创建后闭环（打印的下一步即开发链路）

```
✓ 应用已创建：./my-app
下一步：
  cd my-app
  pnpm install
  pnpm dev              # tsup --watch
另开一个终端：
  ginkgo dev ./my-app   # 平台加载链接产物，构建变化自动重启
发布：npm publish → 应用中心安装（或 POST /api/apps/install）
```

## 4. 能力可发现性设计（一源三投影）

### 4.1 三个问题的答案地图（现状内容盘点）

**可注入（平台提供，声明即得）：**

| 类别 | 内容 | 事实来源 |
|------|------|----------|
| 底层能力词表 | `workspace_sandbox`/`filesystem`/`bash`/`browser`/`diagram`/`sql_query`/`chart_spec`/`methodology`/`duckdb`/`claude_*`/`zentao_cli`/`video_render` | app-sdk `capabilities.ts`（注册时逐项校验） |
| 宿主内置能力子集 | `PLATFORM_PROVIDED_CAPABILITIES`（前 8 项）宿主内置判定；CLI 类能力由应用 `healthCheck` 探测 | 同文件 |
| 权限模型 | 6 项 `AppPermission` + `toolPermissions` 映射（default deny） | `contracts/manifest.ts` / `contracts/server.ts` |
| 能力包 | `@ginkgolab/components`（UI 原语）/`sandbox`/`chart-spec`/`harness-core`（zodTool） | 依赖单向原则 |
| 运行时注入 | `window.__GINKGO_RUNTIME__`（React 同一实例/locale）、`AppServerContext` 字段全景 | client/server 契约 |
| 宿主接缝服务 | `/api/apps/[appId]/action` 网关、catch-all 路由挂载、client-entry 下发、产物面板 | 宿主薄壳 |

**可开发（扩展点全表）：**

- client 插槽 19 个：`welcomeMessage`(必填)/`presetQueries`/`messages`/
  `WorkspaceComponent`/`InputAccessoryComponent`/`sidebarTabs`/
  `sidebarQuickActions`/`settingsSections`/`dashboardLibrary`/
  `dashboardToolbar`/`workspaceView`/`workspaceMount`/`messageExtensions`/
  `toolRenderers`/`approvalRules`/`resolvePresetQueries`/
  `defaultInteractionMode`/`streamingHint`；
- server 接缝 17 个：`buildSystemPrompt`/`getTools`/`toolPermissions`/
  `summaryPromptBuilder`/`noApiKeyMessage`/`healthCheck`/`checkEnvironment`/
  `deliverable`/`requiresDataTools`/`needsWorkspace`/`dispatchAction`/
  `onSessionEnd`/`listArtifacts`/`refreshArtifact`/`httpHandlers`/
  `onTaskFinish`/`requiredCapabilities`；
- 生命周期 4 个：`onInstall`/`onUninstall`/`onUpdate`/`onHealthCheck`；
- manifest 声明面：id/engines/clientAbi/clientEntry/bundledDeps/permissions…

**规范（每条都有机器强制点）：**

| 规范 | 强制点 |
|------|--------|
| 兼容字段必声明（0.4） | devAppLoader / packageManager / bootstrap 三路径拒载 |
| 包名 = manifest.package | 安装器交叉校验（防冒名） |
| bundledDeps = 实际内联面 | app-build 构建期断言，不一致即构建失败 |
| React 单实例 | clientRuntimeBuild shim + IIFE globalName 约定 |
| ESM + publishConfig.exports 出口 | devAppLoader/安装解析拒绝 CJS 与越界路径 |
| 工具权限 default deny | `toolPermissions` 过滤（宿主执行） |
| id/包名词汇 | APP_ID_RE / SCOPED_NPM_SPEC（多路径同正则） |
| 宿主零应用语义 | architecture-guards / theme-contract / ui-contract 测试 |

### 4.2 一源：CAPABILITY_CATALOG（app-sdk 新增）

把「类型 + JSDoc」里隐含的知识显式化为**结构化数据**——本计划唯一的
增量事实，其余都是它的投影：

```ts
// packages/ginkgo-app-sdk/src/capabilityCatalog.ts（新）
export interface CapabilityCatalogEntry {
  /** 稳定 id，如 "server.getTools" / "client.WorkspaceComponent" / "perm.shell.execute" */
  id: string;
  kind: "client-slot" | "server-seam" | "lifecycle" | "manifest-field"
      | "platform-capability" | "permission" | "runtime-injection";
  name: string;
  summary: string;          // 一句话：这是什么
  signature?: string;       // 类型签名速览
  example?: string;         // 最小示例
  guideRef: string;         // 接入指南锚点（如 "§4.9"）
  since?: string;           // 引入版本
  stability: "stable" | "experimental";
}
export const CAPABILITY_CATALOG: readonly CapabilityCatalogEntry[];
```

**类型不变量守卫**：catalog 的 client-slot / server-seam 条目键必须与
`AppClientContract` / `AppServerContract` 的键集合**逐项相等**
（type-level 断言 + 单测）——契约加了新接缝而目录没更新，CI 直接失败。

### 4.3 三投影

1. **`ginkgo capabilities`（CLI 自省命令）**：从 CLI 捆绑的 app-sdk 读
   catalog 渲染——按 kind 分组的人读清单 + `--json`（供 AI agent/工具
   消费）+ `ginkgo capabilities server.getTools` 单条详情。版本与运行
   平台一致（CLI 锁步发布）。
2. **脚手架自文档**：`ginkgo create` 在项目根生成 `CONTRACT.md`
   （catalog 盖章版本 + 「本模板已用到的接缝」标注）；模板源文件注释引用
   catalog id（如 `// catalog: server.getTools`）——注释成为可查询入口。
3. **接入指南速查矩阵**：指南开头加「能力速查表」（扩展点/一句话/详情
   锚点），由 catalog 生成；守卫测试断言指南表格与 catalog 同步。

### 4.4 反馈环：ginkgo app validate（预检前移）

`ginkgo app validate <目录>`——静态预检不做构建：manifest 词汇、
engines/clientAbi 已声明、package 一致、clientEntry 文件在、exports
形态、bundledDeps 声明。错误文案带 guideRef 直跳规范条目。与既有
运行时守卫（defineApp 类型、构建断言、loader 报错）构成事前/事后闭环。

## 5. 测试策略

- **单测**（`lib/create-app.mjs` / `lib/capabilities.mjs` 纯函数）：
  参数校验、token 替换、目录检查、包管理器探测、catalog 渲染；
- **集成测试**：tmp 目录跑 create，断言生成物与替换结果；
- **端到端冒烟（关键）**：`create → pnpm install → tsup build →
  devAppLoader.loadDevApp()` 断言 ok——「模板漂移即坏」从此 CI 显形；
- **守卫测试**：catalog 键集合相等性；模板源与 CLI 分发副本漂移；
  指南速查表与 catalog 同步。

## 6. 任务拆解

| 任务 | 内容 | 优先级 | 依赖 |
|------|------|--------|------|
| TASK-1 | 模板修订（§3.5）+ token 占位符化 | P0 | — |
| TASK-2 | `ginkgo create` 命令（lib/create-app.mjs + bin 接线 + 校验 + 盖章 + 闭环输出） | P0 | TASK-1 |
| TASK-3 | cli:assemble 模板同步 + 分发守卫测试 | P0 | TASK-1 |
| TASK-4 | app-sdk `CAPABILITY_CATALOG` + 键集合相等性守卫 | P0 | — |
| TASK-5 | `ginkgo capabilities` 命令（human/--json/单条详情） | P0 | TASK-4 |
| TASK-6 | 端到端冒烟（create → build → loadDevApp） | P1 | TASK-2 |
| TASK-7 | 模板自文档：CONTRACT.md 生成 + 注释 catalog 引用 | P1 | TASK-2, TASK-4 |
| TASK-8 | `ginkgo app validate` 静态预检 | P1 | TASK-4 |
| TASK-9 | 接入指南速查矩阵 + 同步守卫（双语） | P1 | TASK-4 |

## 7. 已拍板决策与 YAGNI

**已拍板：**

1. 命令名 `ginkgo create`（与 dev/link 系列一致的 CLI 子命令，不做独立
   `create-ginkgo-app` 包——CLI 已是分发面，重复发布面徒增维护）；
2. 模板单一事实来源在 app-build，CLI 经 assemble 同步分发；
3. 版本/兼容字段运行时盖章（CLI 版本 + 捆绑 app-sdk 常量），模板只放
   占位符；
4. v1 单模板（basic），`--template` 预留扩展位；
5. catalog 是可发现性唯一增量事实，三投影全部机器生成或机器校验。

**明确不做：**

- 不做远程/社区模板市场；
- 不做 `git init`；
- 不做模板变体矩阵；
- 不做 npm create 通道（独立 create-* 包）。
