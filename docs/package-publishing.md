# 包发布手册（独立版本 / Changesets）

> 状态：2026-12 已切换为**按包独立版本**。版本推进由 Changesets 完成，发布由 Release workflow 按待发布集合执行。
> 事实来源：`scripts/published-packages.mjs`（包清单 / 分层 / 嵌入关系）与
> `scripts/lib/release-graph.mjs`（包级 tag / 闭包 / 发布计划）。
> 背景与迁移记录：[package-independent-versioning-plan.md](package-independent-versioning-plan.md)。

> 迁移期说明：已发布的 0.9.1 产物仍保留旧的精确内部依赖；`workspace:^` 在新范围内随各包下一次 changeset 发布生效，不需要一次性重发全部包。

## 1. 发布范围与顺序

统一使用 **`@ginkgolab`** scope。13 个可发布包按依赖 DAG 分 5 层；同一次发布仍按拓扑顺序（下层先发），
但各包版本彼此独立，**不再锁步同版本**：

```
第 1 层（无内部依赖）
  @ginkgolab/app-sdk  @ginkgolab/app-build  @ginkgolab/models  @ginkgolab/datasources
第 2 层
  @ginkgolab/components  @ginkgolab/harness-core
第 3 层
  @ginkgolab/sandbox  @ginkgolab/skills  @ginkgolab/llm  @ginkgolab/diagram  @ginkgolab/web
第 4 层
  @ginkgolab/app-kit（内联 browser）
第 5 层
  @ginkgolab/cli（standalone runtime + seeds + templates 的全量聚合分发物）
```

**私有包（不发布 npm）**：`@ginkgolab/browser`（被 `app-kit` 内联）、`@ginkgolab/app-general`
（CLI 种子应用）。它们也由 Changesets 推进版本，但不打发布 tag。

> **为什么不是 `@ginkgo`**：npm 的 scope 就是「组织/用户名」，全局唯一且不可抢。`ginkgo` 已被注册，
> 因此使用 `@ginkgolab`。换 scope 可由 `node scripts/set-scope.mjs @<新scope>` 全量改名；已发布包换
> scope 需 deprecate 旧名 + 消费方改 import，代价高。

注意：

- 新增/删除包只改 `scripts/published-packages.mjs`（清单、分层与 `EMBEDS`）。`src/lib/release-guards.test.ts`
  的门禁会拦住漏登记与未声明的内部协议。
- 内部运行时依赖统一写 `workspace:^`；`pnpm publish` 会改写为 `^x.y.z`（开发期 `devDependencies` 保持
  `workspace:*`）。发布 tarball 若残留 `workspace:` 或内部范围不满足当前版本，`pnpm pkg:verify` 会失败。

## 2. 发布形态（每个包的约定）

| 项 | 约定 |
| --- | --- |
| 开发期出口 | `exports` → `./src/*.ts`（仓内不依赖 dist，全新克隆可直接 verify） |
| 发布期出口 | `publishConfig` → `./dist/*.js`（`pnpm pack` / `pnpm publish` 生效；**npm 不生效**） |
| 打包 | `tsup`，`format: esm`，`dts: true`，`platform: node`，`target: node22` |
| 外部依赖 | 库包（datasources / harness-core 等）保持 `external`；应用包 server/install 入口例外：`noExternal` 内联 `@ginkgolab/*`、zod、ai，并配 createRequire banner（自包含，banner 与 noExternal 必须成对） |
| 服务端/客户端边界 | 客户端入口加 `"use client"` banner；服务端入口（`./server`、`./manifest`）不加 |
| 根入口 | 当前仓库没有可发布应用包；`app-general` 为私有种子。外仓应用的 install 根出口约定见 app-integration-guide |
| 代码分割 | 多入口服务端包开启 `splitting`（同一批依赖不再按入口重复内联） |
| engines | `node >= 22.12`（`@ginkgolab/datasources` 依赖 `node:sqlite`，Node 22 仍为 experimental） |

## 2.1 种子文件只放模板（禁止携带本机数据与凭据）

`packages/ginkgo-cli/seeds/*.json` 会随 tarball 分发，并在 CLI 首启时复制进
`$GINKGO_HOME/config/`。因此**这里只允许放空模板**：

| 文件 | 允许内容 |
| --- | --- |
| `datasources.json` | `{"sources": []}` |
| `mcp-servers.json` | `[]` |
| `certified-queries.json` | `[]` |
| `cross-source-map.json` | `{"mappings": []}`（注释可留） |
| `apps.json` | 仅 `seeded: true` 的种子应用条目（`pnpm cli:assemble` 从 `config/apps.json` 投影） |

事故背景（2026-12）：`assemble-cli` 曾把开发机 `config/*.json` **原样**拷进 `seeds/`，导致数据源连接串、
MCP token、业务口径查询被打进每个新用户的存储根。现在组装期只投影 `apps.json`，其余文件保持空模板；
`src/lib/cli-seeds-guard.test.ts` 守入库模板，`node scripts/verify-pack.mjs`
守真正进入 tarball 的内容（凭据键、URL 内嵌口令、长随机串、非空数据源/MCP）。

本地调试请写 `$GINKGO_HOME/config/` 或仓库 `config/`（gitignore），不要写进 `seeds/`。

## 2.2 种子应用与嵌入关系

- `app-general` 是私有种子应用，由 `pnpm cli:assemble` 逐个 `pnpm pack` 放进
  `packages/ginkgo-cli/` 下的 `seeds/apps/`（assemble 生成、不提交），`manifest.json` 记录 version + sha256；CLI 首启预装器按版本幂等。
- `browser` 由 `app-kit` 的 tsup `noExternal` 内联进 `dist`，不单独发布。
- CLI 是**全量聚合分发物**：runtime（平台包）、seeds（`app-general`）、templates（`app-build/template`）都随 CLI 发布。
  因此任意平台包内容变化都必须推进 CLI 版本。

被内联/聚合的容器必须随内容包一起发版，关系写在 `EMBEDS`：

| 容器 | 被包含内容 | 原因 |
| --- | --- | --- |
| `@ginkgolab/app-kit` | `@ginkgolab/browser` | tsup 内联 |
| `@ginkgolab/app-general` | app-sdk / app-kit / models / components / web / diagram / sandbox / skills / harness-core / browser | server/install 内联 + client IIFE 内联 + 清单范围引用 |
| `@ginkgolab/cli` | 其余 12 个发布包 + app-general + browser | standalone runtime + seeds + templates |

- **version 阶段自动补**：`scripts/version-packages.mjs` 读取 `changeset status`，按 `EMBEDS` 计算传递闭包，
  为缺失容器自动补 patch changeset（无需作者手写容器 changeset）。
- **publish 阶段校验**：`scripts/release-plan.mjs` 按包级 tag 计算待发布集合并校验已发布容器（CLI）是否同步。
- **私有包漂移校验**：`release-plan` 还将私有包当前版本与最近一次 CLI tag 内的版本比对；私有包变了但 CLI 未进入待发布集合时直接报错，防绕过 version 脚本。
- 私有包不打 tag，版本随容器推进（`privatePackages.version: true`）；不使用 Changesets 的 `fixed`/`linked`。

## 2.3 外仓应用的 npm 发布

已迁出的应用（analytics / ppt / video / design 等）在 `ginkgo-apps` 仓按**独立 tag、独立版本、独立 workflow**发布，
与基座解耦；安装走应用中心 / `POST /api/apps/install`（兼容门：`engines.platform` + `clientAbi` → npm 解析取物 →
runtime 供给 → 注册）。该仓配置自己的 `NPM_TOKEN`。npm 大包的 “accepted ≠ visible” 延迟同样适用。

## 3. 版本与发布流程

### 3.1 日常改动：写 changeset

```bash
pnpm changeset            # 交互选择受影响包、bump 类型并填写变更说明
pnpm changeset status -v  # 预览本次发布计划
```

- 0.x 阶段破坏性变更用 **minor** 并在说明中标注 `BREAKING:`；`major` 保留给 1.0.0。version 脚本会拒绝 0.x 包的
  major changeset（除非显式 `--allow-0x-major`）。
- 纯内部改动可用空 changeset（`pnpm changeset --empty`）。
- 改到被内联/聚合的底层包时不用手写容器 changeset，version 阶段自动补齐（见 §2.2）。
- 私有包（`browser`、`app-general`）也可出现在 changeset 中；它们进 Version PR，但不发布。

### 3.2 合并到 main：Version Packages PR

`.github/workflows/publish.yml` 在 push `main` 时先运行 `version` job：

- `changesets/action@v2.2.0` 只传 `version-script: pnpm release:version`、**不传 `publish-script`**；没有 changeset
  时 action 直接 no-op；
- `scripts/version-packages.mjs` 做 0.x 守卫、自动补容器 patch changeset，再执行 `changeset version`；
- action 创建/更新 “Version Packages” PR（只改版本、CHANGELOG 与内部范围，不发布）。

### 3.3 合并 Version PR：按待发布集合发布

合并 Version PR 后，Release workflow 的 `publish` job 以干净 checkout 的 `main` 重新计算：

1. `node scripts/release-plan.mjs --json`：按包级 tag 算待发布集合（当前版本没有对应 tag 的包），校验 CLI 聚合闭包；
2. 构建全部 workspace 包并执行 `pnpm verify`（lint / typecheck / test / next build，与 CI 同一套；避免发布先于测试完成）；**仅 CLI 在待发布集合中时**才额外 `assemble-cli` + `cli:smoke`；校验/发布只覆盖待发布集合；
3. `verify-pack --only <待发布>`（CLI 待发布时追加 `app-general` 种子）→ `smoke-published --from-pack --only <待发布>`（CLI 待发布时再加 `--include-seeds`）；
4. `publish-packages --push-tags` 按拓扑顺序发布；registry 已存在该版本则跳过并补 tag；
5. 成功后创建/推送包级 tag `@ginkgolab/<pkg>@<version>`；公网 tarball 直链核验只告警。

> 旧的统一 tag `vX.Y.Z` 已**停用**；历史 tag 保留。`workflow_dispatch` 可在 `main` 上手动重跑（幂等）。

### 3.4 命令速查

```bash
pnpm changeset                              # 写 changeset
pnpm release:plan                           # 查看待发布集合与闭包校验结果
pnpm release:plan --json                 # 机器可读
node scripts/version-packages.mjs --dry-run # 预览 version 计划（不写文件）
pnpm release:version                        # CI action 使用：守卫 + 自动补容器 + changeset version
pnpm release:publish --dry-run           # 预览实际会发布哪些包（不发布、不打 tag）
pnpm release:publish --push-tags         # 前提：已完成本地构建/校验；发布并推送包级 tag
pnpm release:check @ginkgolab/llm@0.10.0    # 校验包级 tag 与当前版本一致

# 选择性校验/冒烟
node scripts/verify-pack.mjs --only @ginkgolab/llm,@ginkgolab/cli
node scripts/smoke-published.mjs --from-pack --only @ginkgolab/llm
node scripts/smoke-published.mjs --only @ginkgolab/llm        # 验证 registry 上的当前版本
```

`smoke-published` 不再接受统一 `--version`；每个包按自己的 `package.json` 版本验证。

### 3.5 发布前本地校验

```bash
pnpm verify
pnpm -r --filter "./packages/**" run build
pnpm pkg:verify                  # 全量打包校验（含 workspace: 泄漏 / 内部范围）
pnpm pkg:smoke                   # 全量本地 tarball 消费者冒烟（含 app-general 种子）
# 仅发布部分包时：
node scripts/verify-pack.mjs --only @ginkgolab/llm
node scripts/smoke-published.mjs --from-pack --only @ginkgolab/llm
# 待发布集合含 CLI 时：
pnpm build && node scripts/assemble-cli.mjs && pnpm cli:smoke
```

### 3.6 手动 / 应急发布

```bash
node scripts/release-plan.mjs          # 确认待发布集合
node scripts/publish-packages.mjs --dry-run
# 跑与 CI 相同的构建、pkg:verify、smoke 后：
node scripts/publish-packages.mjs --push-tags
```

- **必须用 `pnpm publish`**（脚本内部调用），不能用 `npm publish`：npm 不重写 `workspace:`，也不应用
  `publishConfig` 的出口覆盖。
- 禁止绕过 Changesets 手改版本；禁止删除 tag 重发同版本；不要用 `changeset tag`/`git-tag` 作为发布标记
  （它会给所有已发布包打当前版本 tag）。
- 发布中断后直接重跑：已发布包按 tag/registry 跳过，只补剩余；已发布但 tag 缺失会补 tag。

## 4. 版本策略与联动

- **不再锁步**：各包独立 semver；补丁/兼容功能不会因上游发版而强制下游重新发版。
- **范围**：内部依赖 `workspace:^` 发布为 `^x.y.z`；下游包 manifest 里的范围决定它能接受的版本。升级上游超出范围时，
  Changesets 会带动下游（`updateInternalDependencies: "patch"`），套件层还需过 `EMBEDS` 容器闭包。
- **状态判定**：包级 tag 优先（`@ginkgolab/<pkg>@<version>`）；registry 只做幂等兜底。本地版本落后于已打 tag
  的版本会直接报错。
- **0.x**：破坏性变更用 minor，major 留给 1.0.0（version 脚本守卫）。
- **CLI**：聚合分发物，内容变化必须升版；若希望 CLI 也不跟随，需要把 CLI 改为运行时从 registry 按版本取包（另立项）。

## 5. 已知取舍

1. **`node:sqlite` 的产物修正**：esbuild 会把 `node:sqlite` 改写成裸 `"sqlite"`，`datasources` 的 tsup 在
   `onSuccess` 里做带断言的修正（找不到模式即抛错）。源码保持标准静态 import。
2. **客户端/服务端边界**：`./definition` / 客户端入口带 `"use client"`，服务端只应 import `./manifest` / `./server`。
3. **插件形态产物自包含关键运行时依赖**：tsup 自动 external package.json dependencies（仅删 external 数组无效，
   必须显式 noExternal）。判定口诀：跨 bundle 的数据按鸭子类型消费 → 内联；宿主明确注入的运行时（react 等）→ external + shim。
4. **应用包发布清单按构建产物重写**：`publish-packages.mjs` 会在发布前把应用包 dependencies 重写为产物实际外部依赖，
   发布后还原源码清单；verify-pack 用同一推导提前校验。
5. **CLI 聚合**：CLI 的 runtime/seeds/templates 是全量聚合，任何平台包变化都会推进 CLI 版本。
6. **action 版本**：`changesets/action` 必须 pin `v2.2.0`（没有浮动 v1/v2 tag），输入名是 `version-script`/`publish-script`，
   且要求 `@changesets/cli` v3。

## 6. 许可证：MIT

仓库根、13 个可发布包目录与 `app-general` 种子目录各自带一份 `LICENSE`（MIT，`Copyright (c) 2026 Ginkgo contributors`），
各可发布包 `license` 字段为 `"MIT"`。tarball 会自动包含包目录内的 LICENSE。

- 如需更换著作权主体或年份，改根 `LICENSE` 后同步到各包目录（`cp LICENSE <pkg>/`）；
- 私有包 `browser` 不发布，不要求独立 LICENSE；
- MIT 要求在所有副本中包含版权与许可声明。

## 7. 发布后

- 上线核验以 **tarball 直链 200** 为准（`https://registry.npmjs.org/@ginkgolab/<pkg>/-/<pkg>-<ver>.tgz`）。
  npm validating 期间 packument / `npm view` 可能长时间不可见，属正常现象；**不要因此重跑发布**。
- 版本不可回收：只能 `npm deprecate` 或 24h 内 unpublish。
- **plugins 目录由平台独占**：安装快照在 per-app 私有树 `<storage root>/plugins/apps/<enc>/`（本体 + 依赖 + 声明 +
  解析索引）；手改包产物会在下一次安装/自愈时按 per-app 声明从 registry 恢复。本地调试安装形态应用请走
  「改版本 → 发布 → 重装」。
- **runtime 平铺根 = 宿主直接依赖的实装版本**：`assemble-cli.mjs` 保证白名单契约包（CONTRACT ∪ HEAVY）的扫描结果；
  非白名单依赖按 per-app 版本走 registry。组装后有安装后版本一致性断言。
- `app-general` 随 CLI seeds 分发，其版本推进意味着 CLI 重新打包种子 tarball；`browser` 随 `app-kit` 内联，变更需推进
  `app-kit` 版本（由 version 阶段自动补 changeset）。

## 8. 排障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `ERR_PNPM_OTP_NON_INTERACTIVE` / `EOTP` | 账号启用了 auth-and-writes 2FA，CI 无法交互输入 OTP | 换成带 **Bypass 2FA** 的 Granular Access Token（见下） |
| `EOTP` 只在本地出现 | 同一次发布会话 OTP 超时 | 复用同一 OTP（约 30s 窗口）或改用 bypass token |
| `EPUBLISHCONFLICT` / 版本已存在 | 重跑同一版本 | 脚本会按 registry/ tag 跳过并补 tag；不要重复 publish |
| 发布后 `npm i` 报 `ETARGET`/`E404` | npm validating / 传播延迟 | 等 tarball 直链 200；`smoke-published` 默认以直链 HEAD 200 为就绪信号（`SMOKE_WAIT_TIMEOUT_MS` 可调） |
| 发布后冒烟超时，但 publish 显示 ✅ | npm validating 未完成（大包可数小时） | **不是发布失败**。等直链 200 后重跑 workflow（幂等）或本地 `node scripts/smoke-published.mjs --only <name>`；不要重复发布 |
| `release:plan` 报“嵌入容器未同步发布” | 容器版本没有随内容包推进 | 补 changeset 后重新生成 Version PR；version 阶段会自动补容器 patch |
| `release:plan` 报“落后于已打 tag 的版本” | 本地版本低于已发布 tag | 不要回退版本；对齐 package.json 与 tag |
| `0.x 包不允许 major changeset` | 0.x 破坏性变更误用 major | 改 minor 并标注 `BREAKING:`；确需 1.0.0 时才显式 `--allow-0x-major` |
| 包级 tag 已存在但 registry 无版本 | tag 被误建/发布失败 | 人工核对后删除错误 tag 重跑；发布脚本会按 registry 幂等判断 |
| `workspace:` 泄漏 / 内部范围不合法 | pack 链路异常或改坏依赖 | 跑 `node scripts/verify-pack.mjs --only <pkg>` 定位；publish 必须经 pnpm |
| 旧 `vX.Y.Z` 触发发布失败 | 统一 tag 流程已停用 | 使用 Changesets + 包级 tag；`release:check` 会明确报错 |

### 2FA 与 CI 发布

npm 账号开 auth-and-writes 后，CI 无法交互输入 OTP。两种正解：

1. **Bypass 2FA 的 Granular Token**（推荐）：npmjs.com → Access Tokens → Granular Access Token → Read and write +
   `@ginkgolab` scope → 勾选 “Bypass two-factor authentication” → 替换仓库 secret `NPM_TOKEN`。
2. **Trusted Publishing（OIDC，免 token）**：在 npm 包设置里绑定 GitHub 仓库与 workflow，CI 用 `id-token: write`
   直接发布；需要较新 npm CLI，适合包数量稳定后再迁移。
