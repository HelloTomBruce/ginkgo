# 全局 CLI 本地应用开发能力规划与实施文档

> 状态：P0 / P1 / P2 已全部实现并通过端到端验收（2026-12）。后续若需要：客户端模块级热替换（P3）、远程开发应用——另行立项。
> 范围：全局安装 `@ginkgolab/cli` 的用户在独立仓库开发 Ginkgo 应用时的本地调试能力。
> 前置设计结论：**CLI 作为开发 supervisor；宿主只提供受开关控制的最小 linked-app 加载能力；不做宿主内模块热替换、不做 React Fast Refresh。**
> 本文是开发过程文档，只保留中文；接入规范仍以 [app-integration-guide.md](app-integration-guide.md) 为准。

## 1. 背景

当前外部应用开发只有安装形态：

1. 在应用仓库执行 `pnpm build` / `npm pack`；
2. 在 Ginkgo 应用中心或 `POST /api/apps/install` 安装本地 tarball；
3. **重启 `ginkgo` 进程**；
4. 修改代码后重复以上流程。

这对第三方/外仓开发者成本较高；而平台内的 `workspaceAppsClientDev` / `workspaceAppsInstallDev` 源码通道只支持当前 monorepo 内置应用，全局 CLI 用户无法使用。

目标是在不改变生产启动默认行为、不新增应用契约的前提下，为外仓应用提供接近内置应用的开发循环：

```text
外仓应用仓库（应用自己 watch / build）
        │  dist/install.js
        │  dist/client-runtime.global.js
        ▼
ginkgo CLI（dev supervisor）
  ├─ 监听应用构建产物
  ├─ 重启平台 server child process
  └─ 保持同一存储根 / 端口
        ▼
Ginkgo 宿主（仅 dev 开关下）
  ├─ 从 linked 目录加载 install 定义
  ├─ 注册到 appRegistry（复用权限/兼容性校验）
  ├─ 提供 clientEntry 与 devRevision
  └─ 浏览器检测 revision 变化后刷新
```

## 2. 目标与非目标

### 2.1 目标

- `ginkgo dev ./my-app` 启动后，外仓应用直接出现在平台，不需要发布 npm 或手动 `npm pack`；
- 修改服务端 prompt/tool/action/HTTP 路由后，CLI 自动重启平台进程，下一次请求使用新定义；
- 修改客户端工作台组件后，浏览器自动刷新；
- 构建失败/产物缺失时明确报错，不影响 `ginkgo` CLI 其他应用和平台启动；
- 支持 `ginkgo link/unlink/links` 管理持久链接；
- linked 应用复用安装态的 manifest/package 校验、`engines` / `clientAbi`、`checkEnvironment`、权限过滤与 `toolPermissions`；
- 普通 `ginkgo` / `ginkgo start` 完全不加载本地链接应用。

### 2.2 非目标（本计划不做）

- 不在 Ginkgo 中内置应用 bundler/TS 编译器；应用自己负责构建；
- 不做宿主内 ESM 模块热替换；
- 不做 SSE/WebSocket 事件总线；
- 不做 React Fast Refresh/客户端模块热插拔；
- 不自动启动应用的构建 watcher（P2 可考虑 `--build-cmd`）；
- 不改变第三方应用的生产安装语义，不把 Dev Link 当作发布形态；
- 不在本计划中拆迁官方应用（见第 11 节后续路线）。

### 2.3 明确的产品取舍

- v1 的“热更新”指：**服务端进程自动重启 + 客户端整页刷新**，不是 HMR；
- 开发期间应用构建失败通常意味着上一次产物已不存在/不完整，CLI 不做“保留上一版服务进程”的复杂机制；失败可见、修复后自动重试；
- 应用运行在宿主进程内，Dev Link 是**开发者本机显式启用的高信任模式**，不面向共享生产部署；
- `GINKGO_DEV_APPS=1` 时才读取链接配置；普通启动不暴露本地代码执行入口。

## 3. 关键设计决策

| 决策 | 方案 | 理由 |
| --- | --- | --- |
| 开发监听/重启放哪 | CLI supervisor | 宿主保持生产运行时；避免 ESM 缓存、模块级资源清理、在途请求版本混合问题 |
| 宿主新增职责 | 仅增加 dev gate 下的 linked-app 加载与查询 | 最小化对生产运行时的侵入 |
| 构建产物契约 | 从应用 `publishConfig.exports["."]` 解析构建后 install；clientEntry 取 manifest 声明路径 | 外仓的 `exports` 通常指向 `src/*.ts`，不能直接 import；发布契约才是构建产物契约 |
| 模块格式 | linked server 入口要求单文件 ESM（`package.json` `"type":"module"` 或 `.mjs`） | 与现有五个应用发布形态一致；重启即重新加载，避免进程内缓存问题 |
| 浏览器刷新 | dev-status 轮询 devRevision，变化即整页刷新 | 无 SSE 鉴权/连接管理；production Next 不提供 Fast Refresh |
| 冲突规则 | link 允许覆盖同 id 的非种子已安装应用；禁止覆盖种子应用 id；两个 link 同 id 报错 | 类似 `npm link`；保持平台种子不可被本地包冒充 |
| 权限 | 仍执行 `toolPermissions`/权限过滤；显式 `ginkgo dev`/`link` 视为对本地代码授权；未声明权限时打印完整本机访问警告 | Dev Link 是显式开发工具，不走安装的 409 握手，但不绕过工具级门禁 |
| 生命周期 | 不调用 `onInstall` / `onUninstall` / `onUpdate`；运行 healthCheck / checkEnvironment；正常调用 `onSessionEnd` | 链接不是安装，不应产生安装期数据迁移副作用 |
| 数据兼容 | 保持应用 id 与包名不变 | 已有 `config/apps.json`、插件安装、会话/工作区数据不受影响 |

## 4. CLI 设计

### 4.1 命令面

| 命令 | 语义 |
| --- | --- |
| `ginkgo dev [dir...] [start 选项]` | 以 dev-link 模式启动平台。给定目录时本次临时链接这些目录；不传目录时读取 `<home>/config/dev-apps.json` 中保存的链接 |
| `ginkgo link <dir>` | 校验目录存在且含 `package.json`，把绝对真实路径写入 `<home>/config/dev-apps.json`；不执行应用代码 |
| `ginkgo unlink <dir>` | 从持久链接配置移除路径（不存在时友好提示） |
| `ginkgo links` | 列出保存的链接路径；可提示当前存在的构建入口情况 |
| `ginkgo start --dev` | 等价于无目录的 `ginkgo dev`（脚本兼容用；是否纳入 v1 可调整，实现成本低） |

`ginkgo dev` 复用 `start` 的 `-p` / `-H` / `--home` / `--env` / `--no-open` / `--local` 等选项与存储根解析规则，但强制传入：

```text
GINKGO_DEV_APPS=1
```

仍保持 `NODE_ENV=production`。**不要**因为 dev-link 切换成 `NODE_ENV=development`，否则会意外启用只适用于 monorepo 的 workspace 源码通道。

### 4.2 临时链接与持久链接

持久链接配置：`<GINKGO_HOME>/config/dev-apps.json`

```json
{
  "version": 1,
  "links": [
    {
      "path": "/Users/me/code/my-app",
      "addedAt": "2026-12-15T00:00:00.000Z"
    }
  ]
}
```

临时链接通过环境变量 `GINKGO_DEV_APP_PATHS` 传给宿主，统一使用 JSON 字符串数组（避免路径含空格/分隔符时的解析歧义）：

```text
GINKGO_DEV_APP_PATHS=["/abs/path/app-a","/abs/path/app-b"]
```

优先级：

1. 若 `GINKGO_DEV_APP_PATHS` 被显式设置（包括空数组），只使用临时路径，不读持久配置；
2. 未设置时，`GINKGO_DEV_APPS=1` 下读取 `config/dev-apps.json`；
3. 路径统一 `realpath` 去重；重复路径只加载一次。

### 4.3 CLI 侧最小校验

CLI 在启动/`link` 时只做不执行应用代码的静态检查：

- 路径为目录；
- `package.json` 可解析；
- 能解析 `publishConfig.exports["."]`（或 JS 形态的 `exports["."]`）的入口路径；
- 构建入口文件当前存在（不存在时提示先构建，但 `ginkgo dev` 仍可启动并监听构建目录，待产物出现后触发重启）。

完整 manifest / 模块校验由宿主加载器完成。

### 4.4 CLI supervisor

CLI 将现有 `handleStart` 的“一次 fork server child”重构为 supervisor：

```text
启动平台 child（fork SERVER_ENTRY，继承 env，stdio inherit）
  ├─ 等待首次 HTTP ready（保持现有行为）
  ├─ 首次 ready 后自动打开浏览器
  └─ 启动构建目录监听
        ├─ 有变更 → debounce 300ms → 等待产物文件存在且稳定
        ├─ 终止旧 child（SIGTERM → 超时 SIGKILL）
        ├─ 以相同 env / 端口 / home 重新 fork child
        └─ 不重新自动打开浏览器；等待 ready 仅用于日志
```

监听目标：

- 从每个链接目录的 `package.json` 解析构建输出所在目录（`publishConfig.exports` 各入口的父目录，通常为 `dist/`）；
- 只监听这些输出目录（递归），不监听外仓 `src/`，不监听 `node_modules/`；
- 若输出目录尚不存在，启动时打印提示，等目录/产物出现后再开始监听（或轮询等待）；
- 忽略 `.map` 等非运行产物可用后续优化处理，v1 可对任意变化触发重启；去抖避免 tsup 多次写入导致重启风暴。

重启语义：

- 同一时间只允许一个平台 child；
- 退出时转发信号并清理 watcher/child；
- 非预期 child 崩溃：打印退出码并结束 CLI（避免崩溃重启死循环），修复代码后重新 `ginkgo dev`；
- 构建过程删除 `dist/`：等待文件稳定且入口存在后再重启；长时间缺失时打印构建中/构建失败提示，不把平台 child 杀掉。

实现位置：`packages/ginkgo-cli/bin/ginkgo.mjs` 或拆出同目录辅助模块（保持 CLI 包无 Next 依赖）。可复用现有 `resolveEnvFilePath` / home 解析 / 端口探测 / 命令 help 架构。

## 5. 宿主设计

### 5.1 新增模块

建议新增：

```text
src/lib/apps/devLinks.ts        # 链接配置/env 读取、路径归一化、运行时状态映射
src/lib/apps/devAppLoader.ts    # 从链接目录解析构建入口、加载定义、校验
src/lib/apps/devAppStatus.ts    # devRevision / linked 状态查询（可选合并进 devLinks）
```

不新增应用运行契约；`AppPackageDefinition` 仍然通过 `appRegistry.register` 注册。

### 5.2 启动加载流程

在 `bootstrapApps`（`src/lib/apps/bootstrap.ts`）中，保持现有安装应用流程不变，并增加：

```text
1. appRegistry.initFromConfig(config)
2. dev 源码通道（仅 NODE_ENV !== production；CLI 下不会触发）
3. 注册已安装应用
4. 若 GINKGO_DEV_APPS=1：
   a. 读取临时路径（env 优先）或 config/dev-apps.json
   b. 对每个路径执行 dev loader
   c. 注册成功的定义到 appRegistry（覆盖同 id 非种子应用）
   d. 失败记录到 dev link 状态（不阻断其他应用）
```

规则：

- 链接路径必须 `realpath`，并且解析出的入口/authored clientEntry 必须位于链接目录内；
- `manifest.id` 匹配既有规则；与种子应用 id 冲突 → 拒绝并给出错误；
- 两个链接同 id → 两个都标记冲突，不覆盖；
- 同 id 的已安装非种子应用被 linked 覆盖时，保留安装目录和配置，不写 `config/apps.json`；unlink 后自动回退到已安装版本；
- 链接路径不会写入 `config/apps.json`，也不修改插件目录；
- 链接失败不影响平台启动，错误同时写入终端日志与内存状态，供 `/api/apps` / dev-status / App Center 展示。

### 5.3 链接应用加载器

每个目录：

1. 读取并解析 `package.json`：
   - 要求 `type === "module"` 或入口为 `.mjs`（否则提示不支持并拒绝加载，避免 CJS 模块缓存语义）；
   - 包名建议 scoped；从 `publishConfig.exports["."]` 取 `import`/`default`，否则允许 `exports["."]` 指向 `.js/.mjs`（不能指向 `.ts/.tsx`）；
   - 解析结果必须落在该目录内且文件存在。
2. 动态导入构建入口（沿用现有 `appSpec` 的动态 import 方式，避免 Next/Turbopack 重写 import 说明符；进程刚重启，不需要 query 缓存失效）。
3. 读取默认导出：
   - 校验 `manifest.id` 合法；
   - 若 `manifest.package` 声明，必须等于 `package.json.name`；
   - 复用 `checkAppCompatibility` 校验 `engines.platform` / `clientAbi`；
   - `checkEnvironment` 运行并记录结果/警告，不阻断加载；
   - 命中/冲突规则按 5.2。
4. 记录运行时链接信息（appId → 根路径、manifest、clientEntry、加载状态、错误），供：
   - `/api/apps/[appId]/client-entry` 解析链接文件；
   - `/api/apps` 合并 linked 条目；
   - `/api/apps/dev-status` 返回 revision；
   - 安装/卸载/切换 API 拒绝操作 linked app。

注意：

- **不做进程内重载**。文件变化由 CLI 重启平台子进程，宿主每次启动只执行一次加载流程；
- 不调用 `onInstall` / `onUninstall` / `onUpdate`；`checkEnvironment` 和运行期 `healthCheck` 正常执行；
- `manifest.permissions` 存在时，现有权限过滤/`gateAppTools` 语义保持；未声明权限的应用在终端打印完整本机访问警告；
- 链接应用的 `toolPermissions` 继续生效，不能借 dev 模式绕过已声明的工具权限。

### 5.4 客户端入口服务

修改 `GET /api/apps/[appId]/client-entry`：

- 解析应用包根目录时优先检查 linked app 根目录，其次是现有 plugins 目录；
- 路径必须落在对应应用目录内（保留路径穿越保护）；
- 对 linked 应用，ETag 使用**客户端入口文件内容哈希**（或至少 `mtimeMs + size`）而不是 `manifest.version + source.length`，避免同一版本号重建后同长度内容被 304 缓存；
- 保持 `Cache-Control: no-cache` 与 `nosniff`；
- 链接目录被覆盖/卸载后，路由不能继续读取任意旧路径。

### 5.5 `/api/apps` 列表合并

当前 `/api/apps` 以 `config/apps.json` 为列表事实来源；linked 应用可能不在配置中，必须合并：

- 先按现有逻辑处理配置条目；
- linked 应用：
  - 如果命中已有配置条目（同 id）：用 linked 运行时信息覆盖呈现（manifest/clientProjection/health），并标记 `devLinked: true`；
  - 如果不在配置：追加一个条目（id/name/package/图标来自 linked 定义，`devLinked: true`，`isRegistered` 按实际）；
- 为兼容现有前端，新增字段至少包括 `devLinked: boolean`；可选 `devLinkPath`（仅本地 dev 诊断）、`devLinkError`；
- 失败的 linked 链接也应在响应中可诊断（可放在 `devLinks` 顶层数组，避免伪造不完整 app 项）；
- 所有写操作 API（安装/卸载/切换启用）对 `devLinked` 的 appId 返回明确拒绝，提示先 `ginkgo unlink` 或使用 dev 模式管理，避免误删已安装版本或动态安装覆盖链接。

需要同步审阅/修改的相关位置：

- `src/app/api/apps/route.ts`；
- `src/app/api/apps/[appId]/toggle/route.ts` / `DELETE` 路径（拒绝 linked）；
- `src/app/api/apps/install/route.ts` 或 `AppPackageManager.installPackage`（拒绝同 id linked 覆盖，或文档明确禁止）。

### 5.6 devRevision 与浏览器刷新

新增轻量端点：

```text
GET /api/apps/dev-status
```

仅在 `GINKGO_DEV_APPS=1` 时启用，返回类似：

```json
{
  "enabled": true,
  "devRevision": "a1b2c3d4",
  "links": [
    { "appId": "my-app", "status": "ready", "error": null }
  ]
}
```

- `devRevision` 由 linked 目录内关键构建产物的 `realpath + mtimeMs + size`（或内容哈希）计算；不调用 health check，不返回应用 manifest 大对象；
- 浏览器端仅在检测到存在 `devLinked` 应用时，每 1–1.5s 轮询该端点（`document.hidden` 时暂停）；
- 首次响应记录 baseline；后续发现 `devRevision` 变化时执行 `window.location.reload()`；
- 轮询失败（平台重启中）静默忽略，恢复后若 revision 变化再刷新；
- 普通非 dev 模式不启动轮询，不暴露本地路径信息；
- 页面刷新后 `/api/apps` 获取新 clientProjection，客户端入口按新内容哈希重新加载；无需修改 `useAppClientEntry` 的模块缓存逻辑（整页刷新会重置缓存）。

v1 不做 SSE；后续如需即时刷新/无刷新，再单独设计，不影响本计划。

### 5.7 linked 应用缺失构建产物时的行为

- 初始启动产物缺失：记录错误（例如 `missing_build_entry`），不注册该应用；平台继续启动；CLI 监听输出目录，产物出现后由 supervisor 重启并加载；
- 更新后产物缺失/构建失败：CLI 等待稳定，不触发成功重启；保留终端错误提示；
- 更新后产物存在但 import/校验失败：平台启动，bootstrap 记录失败原因；应用不注册，其他应用正常；开发者修复后 supervisor 重启恢复；
- 缺失 `clientEntry` 文件：服务端逻辑仍可用，但客户端入口返回 404；加载器应记录警告/错误并按现有契约降级（不声明 clientEntry 时使用通用产物视图）。

## 6. 安全边界

- 只有 `GINKGO_DEV_APPS=1` 才读取 `GINKGO_DEV_APP_PATHS` / `config/dev-apps.json`；普通 `ginkgo` / `ginkgo start` 不加载外部目录；
- 链接目录只能来自 CLI 参数或本地配置；不提供通过 HTTP 添加任意路径的接口；
- 所有路径 `realpath` + 目录内校验；拒绝符号链接逃逸的入口文件；
- 禁止覆盖种子应用 id；重复 id 明确报错；
- 链接模式不写入 plugins、不修改 `config/apps.json`、不改安装记录；
- `toolPermissions`/`permissions` 过滤保留；未声明权限的应用显式警告完整本机访问权；
- dev-status 与 linked 应用列表受宿主认证体系保护；不要在非 dev 模式下返回本地路径/链接诊断；
- `ginkgo dev` 若绑定非 loopback 主机，打印安全提示（本地代码执行模式，不建议共享部署）；
- 文档明确：Dev Link 只能用于开发调试；发布前仍必须执行真实安装 smoke（应用中心或本地 tarball）。

## 7. 外仓应用的构建契约

为了让 linked 加载与发布形态一致，外仓应用需要满足：

1. `package.json` 声明 `"type": "module"`，并发布/提供根出口：
   - `publishConfig.exports["."]` → 构建后的 `dist/install.js`（`import`/`default`）；
   - 或 `exports["."]` 直接指向构建后的 JS（不能是 TS）；
2. 根 export 是完整的 install 定义：manifest + 纯数据 client contract + 全量 server contract；
3. manifest 声明 `package`（与 package.json name 一致）、`engines.platform`、`clientAbi`；需要客户端插槽时声明 `clientEntry` 指向 `dist/client-runtime.global.js`（IIFE + `__GINKGO_PLUGIN__`）；
4. 服务端构建产物要求单文件 ESM（当前官方应用使用 `tsup splitting: false`，入口带内联 `createRequire` banner）；
5. 应用在自身仓库 `npm install`，运行期真正的 external 依赖（如 pg、sharp、hyperframes）在应用 dependencies 中声明；平台不会为 linked 应用执行插件闭包 provisioning；
6. 构建输出统一落在可监听的输出目录（建议 `dist/`），应用仓库自行运行 `tsup --watch` / 等价 watcher；`ginkgo dev` 监听该输出目录；
7. 应用仓库拥有自己的测试、评测、发布清单、版本与 `npm pack` smoke；平台不替外仓应用构建。

> 构建工具准备：当前应用的 `tsup.config.ts` 通过相对路径引用 `scripts/tsup-shims.mjs`，客户端 shim 在 `packages/apps/shims/`。外仓无法引用仓库内路径，因此 P0 需要把 runtime shim 插件/推荐构建配置发布成可依赖的工具包（建议 `@ginkgolab/app-build`），并提供官方应用模板。否则外仓只能复制脚本，平台后续修复无法同步。

## 8. 实施任务拆分

### P0：公共构建/开发工具准备 ✅

- [x] 设计并落地 `@ginkgolab/app-build`（packages/ginkgo-app-build，已入发布清单并通过 pkg:verify）：
  - `createRuntimeShimPlugin`（shim 源随包分发；仓库内 `scripts/tsup-shims.mjs` 收敛为薄壳 re-export，`packages/apps/shims` 副本已删除）；
  - React / JSX runtime / react-lang 的客户端 shim 实现（shims/，唯一事实来源）；
  - 官方 tsup 双入口预设（`serverInstallBuild` + `clientRuntimeBuild`，含 banner/noExternal 成对约定）；
  - 最小应用模板/脚手架（`template/`，已在外部目录完成「构建 → ginkgo dev 加载 → 动作分发 → client-entry」端到端验收）。
- [x] 官方四应用消费的 `@ginkgolab/*` 子路径逐一核验：全部在发布清单内（含 components/datasources/sandbox/diagram/app-sdk 的具体子出口）。
- [x] 仓库外 fixture 应用（/tmp 手写形态 + 模板构建形态两套，均通过 P1 端到端验收）。

### P1：CLI 本地开发主链路

**CLI**

- [ ] `packages/ginkgo-cli/bin/ginkgo.mjs`：
  - `dev`、`link`、`unlink`、`links` 命令解析与 help；
  - 复用 start 选项/home/env-file 解析；
  - `GINKGO_DEV_APPS=1` 与临时路径环境变量注入；
  - supervisor：初始 fork/ready/open；监听构建输出目录；debounce；重启 child；信号转发与清理；
  - `link` 配置读写 `<home>/config/dev-apps.json`（schema 校验、路径去重）；
  - 构建产物缺失时提示与可重试；
  - （可选）`start --dev` 别名。
- [ ] CLI 命令行单测：参数解析、配置读写、路径去重、env 构造、重启决策（可抽出可测函数）。

**宿主**

- [ ] `src/lib/apps/devLinks.ts`：读取 env/持久链接、`realpath`、状态与 revision 计算（链接配置/env 优先级）。
- [ ] `src/lib/apps/devAppLoader.ts`：解析 `publishConfig.exports` / JS 入口、动态导入、manifest/package 校验、兼容性检查、环境检查、返回定义。
- [ ] `src/lib/apps/bootstrap.ts`：dev gate 下加载并注册 links；覆盖非种子安装应用；记录失败；保持单飞与既有行为。
- [ ] `/api/apps`：合并 linked 应用、`devLinked` 字段、失败诊断；写操作 API 拒绝 linked app。
- [ ] `/api/apps/[appId]/client-entry`：linked 目录解析与内容哈希 ETag、路径守卫。
- [ ] `/api/apps/dev-status`：devRevision/links 状态轻量端点。
- [ ] 测试：加载器、路径安全、种子冲突/同 id 冲突、兼容性、覆盖/回退、client-entry、dev-status、API 合并。

**浏览器**

- [ ] 新增 hook（如 `useDevAppReload`）：检测 devLinked 应用后轮询 dev-status；revision 变化整页刷新；页面隐藏时暂停；轮询失败静默重试。
- [ ] `AppStoreModal`/应用列表展示「本地开发」标识；linked 应用隐藏/禁用安装、卸载、启停操作（或给出明确提示）。
- [ ] 客户端单测：hook 轮询/reload 逻辑（mock timers）、linked 应用列表渲染。

### P2：验收与文档 ✅

- [x] 端到端脚本/手工验收：仓库外 fixture 应用 + `ginkgo dev ./fixture --home <tmp>`：
  - 启动后应用出现并可用；
  - 修改服务端工具/prompt → CLI 自动重启 → 新请求生效；
  - 修改客户端组件 → browser refresh 后生效；
  - 失败/修复/取消链接/恢复已安装版本。
- [x] CLI README 增加「开发应用（ginkgo dev/link）」章节；
- [x] `docs/guide/environment-variables.md`（中英）增加 `GINKGO_DEV_APPS`、`GINKGO_DEV_APP_PATHS` 与安全说明；
- [x] `docs/app-integration-guide.md`（中英）增加「外仓本地开发」章节，说明构建契约、link/dev 限制、发布前 smoke 要求；
- [x] `AGENTS.md`：不需要——dev gate 是 CLI 运行形态约束（`GINKGO_DEV_APPS` 门禁已由环境变量文档与代码守卫固化），非仓库架构规则。

### P2+：体验增强（2026-12 已落地）

- [x] App Center「本地开发」面板：应用中心顶部展示链接路径/状态/错误（`/api/apps` 新增 `devLinks` 清单；卡片保留「本地开发」徽标与操作禁用）；
- [x] 刷新策略优化：模型生成中（流式输出）不整页刷新——`useDevAppReload` 延迟到生成结束兑现并提示一次（`useDevAppReload.test` 覆盖三态）；
- [x] CLI 监听 `dev-apps.json`：saved-links 模式下 `ginkgo link/unlink` 不重启平台即生效（链接集合变化 → 重算监听目标 → 带新链接重启）；
- [x] `--build-cmd <命令>`：自动拉起应用自身构建 watcher（每链接目录一个，随 CLI 退出收尾；异常退出告警不中断平台）；
- [x] `dispose/onDevReload` 生命周期钩子：**不适用**——本方案为 CLI supervisor 进程重启模型，不存在进程内热替换，无需模块清理契约。

## 9. 验收标准

1. 未设置 `GINKGO_DEV_APPS=1` 时，即使存在 `config/dev-apps.json`，普通 `ginkgo` / `ginkgo start` 不加载任何外仓应用；
2. `ginkgo dev <fixture-dir> --home <temp-home>` 启动成功，fixture 应用出现在 `/api/apps` 与应用切换器；
3. 修改 fixture 的构建后服务端入口，CLI 自动重启平台子进程；无需手动重启；下一次工具/动作请求使用新实现；
4. 修改 fixture 的 clientEntry 后浏览器自动刷新并展示新 UI；
5. 构建产物缺失/无效时 CLI 与平台日志给出可定位错误；其他应用保持可用；修复后自动恢复；
6. linked 应用与种子应用 id 冲突被拒绝；与已安装非种子应用同 id 时 linked 生效，unlink + 重启后恢复安装版；
7. `ginkgo link` / `ginkgo unlink` / `ginkgo links` 行为符合第 4 节，配置不污染 `config/apps.json` / plugins；
8. 权限过滤、`toolPermissions`、兼容性校验、`checkEnvironment` 对 linked 应用生效；
9. 外仓 fixture 不依赖当前 monorepo 源码路径，可独立安装依赖并构建；
10. 平台现有 lint/typecheck/test/build 门禁通过；新增测试覆盖 5.3/5.4/5.5/5.6 的失败路径。

## 10. 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 外仓构建产物不是单文件 ESM | 入口加载失败或依赖解析异常 | 文档明确构建契约；loader 明确报错；官方模板/fixture 固化 |
| 构建工具仍依赖仓库内脚本 | 外仓无法构建 | P0 发布 `@ginkgolab/app-build`/模板，应用迁移时替换相对路径 |
| 进程重启打断在途流式请求 | 开发时当前回复中断 | v1 文档明确；UI 可在后续版本提示；默认仅 dev 模式 |
| `/api/apps` 被现有 UI 假设为纯 config 列表 | linked 应用不显示或写操作误伤 | 统一合并/只读语义；写接口对 linked 返回明确拒绝；补 API 测试 |
| 覆盖已安装应用导致用户困惑 | unlink 后行为不直观 | UI 标记“本地开发（覆盖安装）”；文档说明；unlink 后回退 |
| 监听目录抖动/反复重启 | 开发体验差 | debounce + 产物稳定性判断 + 忽略临时文件/缺失窗口；后续可优化 |
| 权限模型被误解 | 本地应用被当成信任绕过 | 仅 dev gate 生效；权限过滤不绕过；终端/UI 明确警告；共享部署禁用 |
| analytics 拆分前宿主耦合 | 本计划不拆 analytics，但后续迁移受阻 | 本计划不触碰；第 11 节列出 prerequisite，单独推进 |

## 11. 后续路线：官方应用拆分（不在本计划范围）

本计划完成后，按以下顺序推进应用拆分（另立详细迁移文档）：

1. **平台工具链 / 目录 / 种子策略先行**：发布构建工具；确定官方应用目录来源、CLI seeds（analytics 是否继续作为种子）、`DEFAULT_APP_ID`。
2. **design / ppt / video 先拆**：当前宿主无运行时静态依赖；依赖均为已发布平台包；用本计划的 `ginkgo dev` 做本地开发，独立 CI 发布，应用中心验证安装/升级。
3. **analytics 最后拆**：需先完成平台侧解耦：
   - `src/app/api/analyze/route.ts` 移除对 `@ginkgolab/app-analytics/server` 的 `analyticsNoApiKeyMessage` / `buildAnalyticsSummaryPrompt` 静态导入，改为通用 server 契约/中立缺省；
   - `MessageList`、`DashboardPreviewModal`、`ChatSidebar`、`useDashboards`、`useDashboardActions` 等移除对 analytics 运行时/类型的直接依赖，把 dashboard capture/snapshot/types 下沉到公共组件包或以通用 artifact/runtime 契约提供；
   - `DEFAULT_APP_ID = "analytics"` 调整（建议 general 或动态首个启用应用）；
   - CLI 种子与 `config/apps.json` 默认目录/官方 catalog 明确；
   - 保持 appId 与 package 名不变，保证已有用户数据兼容。
4. **general 保留在平台**：作为内置基线/契约回归 fixture 和种子应用；其使用的浏览器能力包（当前 `@ginkgolab/browser` 为 private）若未来对外部应用开放，再单独评估发布。
5. **平台仓库清理**：移除四应用源码、dev 映射、默认静态检查分支、`published-packages.mjs` 条目、根架构守卫/文档中的对应假设；平台 CI 不再构建/发布应用包。

## 12. 待确认事项（实现前）

以下默认按本文方案执行；如产品/架构有不同决定，实施前调整：

1. `ginkgo start --dev` 是否保留为 `ginkgo dev` 的别名；
2. 官方应用目录/种子策略是否在本计划之后立即推进（影响 analytics 拆分）；
3. 外仓构建工具包名称与归属（`@ginkgolab/app-build` 或 `@ginkgolab/app-devkit`）；
4. linked 应用在 App Center 是否允许覆盖同 id 已安装应用（本文默认允许非种子应用覆盖；若产品不接受，可改为冲突拒绝）；
5. 是否需要在 P1 就提供 App Center 的 linked 状态/错误面板，还是先只保证 `/api/apps` + CLI 日志。
