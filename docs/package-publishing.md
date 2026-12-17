# 包发布手册（Route B：发布依赖链）

> 状态：**已完成可发布改造并做过消费者冒烟**（2026-11）。首次公开发布前仍需你确认一处许可证选择（见 §6）。

## 1. 发布范围与顺序

统一使用 **`@ginkgolab`** scope。按依赖 DAG 分四层，**必须按层发布**（下层未发布时上层装不上）：

> **为什么不是 `@ginkgo`**：npm 的 scope 就是「组织/用户名」，全局唯一且不可抢。`ginkgo`
> 这个名字已被注册（`@ginkgo` 下没有任何已发布包，是组织名占用），因此改用 `@ginkgolab`。
> 若将来要换 scope，执行 `node scripts/set-scope.mjs @<新scope>` 一条命令即可全量改名
> （包名 + import + 文档），随后 `rm -rf .next && pnpm install && pnpm verify`。
> 已发布的包换 scope 需 deprecate 旧名 + 消费方改 import，代价高，故首次发布前定好。

```
第 1 层（无内部依赖）
  @ginkgolab/app-sdk      @ginkgolab/models      @ginkgolab/chart-spec      @ginkgolab/datasources
        │                    │                                          │
第 2 层 ├─ @ginkgolab/components（依赖 chart-spec）                        │
        └─ @ginkgolab/harness-core（依赖 models）                          │
第 3 层    @ginkgolab/sandbox（依赖 harness-core）                          │
           @ginkgolab/llm（依赖 app-sdk + harness-core）                    │
           @ginkgolab/diagram（依赖 app-sdk / harness-core / ai / zod）     │
           @ginkgolab/web（网页抓取与浏览，通用助手）                        │
第 4 层    @ginkgolab/app-analytics（依赖 app-sdk / chart-spec / components / datasources）
           @ginkgolab/app-design（依赖 app-sdk / harness-core / sandbox）
           @ginkgolab/app-ppt（依赖 app-sdk / components / diagram / harness-core / sandbox / pptxgenjs / zod；
             npm 分发样本：根出口 "." 为 install 定义，clientEntry 指向 IIFE 插件入口）
           @ginkgolab/app-video（依赖 app-sdk / harness-core / sandbox）
第 5 层    @ginkgolab/cli（standalone 运行时组装产物）
```

`@ginkgolab/app-general` 不在 npm 发布范围（`private: true` 种子形态，见
`scripts/published-packages.mjs` 的 `SEED_PACKAGES`）——它随 CLI 分发：pkg:verify 与
pkg:smoke（--from-pack）覆盖其 tarball 质量（与发布包同标准），发布链路把它打成种子
tarball 放进 CLI 包（见 §2 末「种子应用链路」）。

**单一应用模型迁移（2026-12）后**：五个首带应用的根出口 `"."` 统一为 install 定义
（服务端安全：manifest + 纯数据 client + 全量 server 自包含），不再遵循旧「根入口
不发布」约定（该约定的前提是根入口内联客户端组件，已由纯数据 client 契约取代）。

## 2. 发布形态（每个包的约定）

| 项 | 约定 |
| --- | --- |
| 开发期出口 | `exports` → `./src/*.ts`（仓内不依赖 dist，全新克隆可直接 verify） |
| 发布期出口 | `publishConfig` → `./dist/*.js`（`pnpm pack` / `pnpm publish` 生效；**npm 不生效**） |
| 打包 | `tsup`，`format: esm`，`dts: true`，`platform: node`，`target: node22` |
| 外部依赖 | 库包（datasources/harness-core 等）全部 `external`；**应用包的 server/install 入口例外**：`noExternal: [/^@ginkgolab\//, "zod", "ai"]` + 入口级 createRequire banner（install 产物自包含，plugins 快照漂移免疫；banner 与 noExternal 必须成对存在） |
| 服务端/客户端边界 | 客户端入口加 `"use client"` banner；服务端入口（`./server`、`./manifest`）不加 |
| 根入口 | 五个应用包统一**发布**根入口 `"."` → `dist/install.js`（服务端安全 install 定义，客户端插槽经 `clientEntry` IIFE 双通道）；workspace 完整定义（含组件）在 `./definition` |
| 代码分割 | 多入口的服务端包开启 `splitting`：harness-core 的 `.js` 从 1226KB 降到 466KB（同一批依赖不再按入口重复内联） |
| engines | `node >= 22.12`（`@ginkgolab/datasources` 依赖 `node:sqlite`，Node 22 仍为 experimental） |

## 2.4 种子文件只放模板（禁止携带本机数据与凭据）

`packages/ginkgo-cli/seeds/*.json` 会随 tarball 分发，并在 CLI 首启时复制进
`$GINKGO_HOME/config/`。因此**这里只允许放空模板**：

| 文件 | 允许内容 |
| --- | --- |
| `datasources.json` | `{"sources": []}` |
| `mcp-servers.json` | `[]` |
| `certified-queries.json` | `[]` |
| `cross-source-map.json` | `{"mappings": []}`（注释可留） |
| `apps.json` | 仅 `seeded: true` 的种子应用条目（`pnpm cli:assemble` 从 `config/apps.json` 投影） |

事故背景（2026-12）：`assemble-cli` 曾把开发机 `config/*.json` **原样**拷进
`seeds/`，于是数据源连接串、MCP 的 GitLab token、业务口径查询被打进每个新用户的
存储根（0.1.x ~ 0.2.x 已发布版本全部受影响）。现在组装期只投影 `apps.json`，
其余四个文件永远保持空模板；两道守卫把这条约束钉死：

- `src/lib/cli-seeds-guard.test.ts`（`pnpm test`）：守**入库的模板**；
- `node scripts/verify-pack.mjs`（`pnpm pkg:verify`）：守**真正进 tarball 的内容**
  （拦凭据键、URL 内嵌口令、长随机串、非空数据源/MCP）。

本地调试想用真数据？写到 `$GINKGO_HOME/config/` 或仓库 `config/`（gitignore），
**不要**写进 `seeds/`。

## 2.5 种子应用链路（单一应用模型，2026-12）

首带五应用不进 npm registry 的也可发布性之外，由 **CLI 种子**完成开箱分发：

- `pnpm cli:assemble` 额外做两件事：① 把 seeds/apps.json 的 seeded 条目逐个
  `pnpm pack` 物理放进 `packages/ginkgo-cli/seeds/apps/`（`manifest.json` 记录
  version + sha256，坏 tarball / 缺 dist/install.js / workspace 目录缺失都会让组装
  直接失败）；② 把种子应用的**白名单契约依赖闭包**（`contractAllowlist.ts` 的
  CONTRACT ∪ HEAVY——react 系、L2 能力包、`dsh-browser-view`/`playwright-core` 等，
  不在宿主 Turbopack trace 图里的从仓库 .pnpm 店内物化进 standalone 源树）保证
  CLI runtime 的 hoisted node_modules 里含全部白名单供给面——首启预装器（宿主
  `seedInstaller.ts`）据此做**离线符号链接供给**（落位该应用的 per-app 私有树
  `plugins/apps/<enc>/node_modules`；非白名单依赖由产物内联 `bundledDeps` 或
  registry 下载，不经 runtime 投影），断网环境可完成预装。
- 首启幂等：plugins 包目录在位 + apps.json `seedVersion` 与清单一致即跳过；
  种子 tarball 随 CLI 分发（不依赖 registry），`ginkgo` 启动器经 `GINKGO_SEEDS_DIR`
  下发目录；预装失败不阻断宿主启动（bootstrap D1 自愈兜底重装）。
- 种子应用信任分级：跳过交互式权限握手（平台信任
  自有应用），envCheck 快照照记写入 apps.json。

## 2.6 应用 npm 发布（ginkgo-apps 仓，0.4.2 起）

迁出应用（analytics/ppt/video/design）从 npm registry 正式发布，**与基座发布
解耦**（独立 tag、独立版本、独立 workflow）：

- **触发**：ginkgo-apps 仓 push tag `app-<name>-v<version>`（如
  `app-analytics-v0.4.5`）→ `release.yml` 逐应用发布；
- **发布形态**：应用 `build` 收尾脚本产出 `publish/` 暂存（`package.json` +
  `dist/`）——npm 不应用 publishConfig（exports 改写是 pnpm 专属），发布物由
  构建承载；tarball 解开即宿主安装器布局契约（`dist/` 子目录）；细节见
  app-integration-guide §4.11.1；
- **兼容声明**：应用 manifest `engines.platform` 以 `PLATFORM_APP_API_VERSION`
  为基准（当前 `0.3.0`），声明 `>=0.3.0 <0.5.0`——声明平台 npm 版本（如
  `>=0.4.1`）会被兼容门正确拒绝；
- **Secret**：ginkgo-apps 仓配 `NPM_TOKEN`（automation token，@ginkgolab
  scope 发布权）；
- **安装闭环**：发布后应用中心/`POST /api/apps/install` 以
  `@ginkgolab/app-<name>@<version>` 安装——兼容门（engines + clientAbi）→
  npm 解析取物 → runtime 供给 → 注册。CLI ≥0.4.2 才含安装闭环修复
  （解析步 prefer-offline / @types 过滤）；旧 CLI 装新应用先
  `npm cache clean --force`。
- **已知坑**：npm 大包发布有"受理 ≠ 可见"延迟（validating，数分钟到数小时
  不等，极端 9 小时）——CI ✅ 是真实受理；同版本卡在 staged 会 E409 堵死重发，
  升 patch 号绕开（0.4.1→0.4.2 实测）。

## 3. 发布：CI 为主路径（打 tag）

```bash
# 1) 统一升版本（15 个包必须同版本，tag 要和它一致）
pnpm pkg:bump patch          # 或 minor / major / 显式版本如 0.1.2
#    脚本会：断言当前版本一致 → 批量写入 → 回读校验
#    若上次批量写被中断（半新半旧），会拒绝并提示：
#      node scripts/bump-version.mjs <目标版本> --force
# 2) 本地先跑一遍完整预检
pnpm verify
pnpm -r --filter "./packages/**" run build
pnpm pkg:verify        # 打包校验：private/license/engines/出口文件是否存在
pnpm pkg:smoke         # 用本地 tarball 模拟真实消费者安装 + 导入

# 3) 打 tag 推送，触发 .github/workflows/publish.yml
git tag -a v0.1.1 -m "v0.1.1"
git push origin v0.1.1
```

CI 流水线（`.github/workflows/publish.yml`）依次执行：tag/版本一致性 → npm 凭证 → `pnpm verify`
→ 构建 → 打包校验 → 本地产物冒烟 → **分层发布** → 发布后从 registry 重新安装冒烟。

- **幂等**：`scripts/publish-packages.mjs` 会跳过已存在的版本，失败后直接重跑同一 tag 即可；
- **必需 secret**：仓库 Settings → Secrets → `NPM_TOKEN`（granular token，Read and write + `@ginkgolab` scope）；
- 想启用 npm provenance：给发布步骤的脚本加 `--provenance` 并声明 `permissions: id-token: write`。

## 3.1 手动发布（无 CI 时）

```bash
node scripts/publish-packages.mjs --dry-run   # 先看计划
node scripts/publish-packages.mjs             # 按四层真发（跳过已存在版本）
node scripts/smoke-published.mjs --version 0.1.1
```

## 3.2 发布前校验明细（脚本已覆盖）

```bash
# 1) 全量门禁
pnpm verify

# 2) 逐包构建 + 打包，检查发布期 manifest
pnpm --filter @ginkgolab/app-sdk build
pnpm --filter @ginkgolab/app-sdk pack --pack-destination /tmp/pk
tar -xzOf /tmp/pk/*.tgz package/package.json | jq '.main, .exports'

# 3) 消费者冒烟（唯一能证明"发出去可用"的环节）
mkdir -p /tmp/consumer && cd /tmp/consumer && npm init -y
npm i /tmp/pk/*.tgz react@19 react-dom@19
node -e 'await import("@ginkgolab/app-analytics/manifest"); await import("@ginkgolab/app-analytics/server")'
```

冒烟必须覆盖的 5 条：链上每个包可 import、各子路径出口存在、`./server` 可执行、根入口被
封禁（`ERR_PACKAGE_PATH_NOT_EXPORTED`）、`node:sqlite` 可加载。

## 4. 发布命令

```bash
# 第 1 层（可并行）
pnpm --filter @ginkgolab/app-sdk  publish --access public --no-git-checks
pnpm --filter @ginkgolab/models     publish --access public --no-git-checks
pnpm --filter @ginkgolab/chart-spec publish --access public --no-git-checks
pnpm --filter @ginkgolab/datasources publish --access public --no-git-checks

# 第 2 层
pnpm --filter @ginkgolab/components   publish --access public --no-git-checks
pnpm --filter @ginkgolab/harness-core publish --access public --no-git-checks

# 第 3 层
pnpm --filter @ginkgolab/sandbox publish --access public --no-git-checks
pnpm --filter @ginkgolab/llm     publish --access public --no-git-checks

# 第 4 层
pnpm --filter @ginkgolab/app-analytics publish --access public --no-git-checks
pnpm --filter @ginkgolab/app-design    publish --access public --no-git-checks
```

**必须用 `pnpm publish`，不能用 `npm publish`**：npm 不会重写 `workspace:*`（实测报
`EUNSUPPORTEDPROTOCOL`），也不应用 `publishConfig` 的 `main`/`exports` 覆盖。

## 5. 已知取舍

1. **`node:sqlite` 的产物修正**：esbuild 会把 `node:sqlite` 改写成裸 `"sqlite"`，`datasources`
   的 tsup 在 `onSuccess` 里做带**断言**的修正（找不到模式即抛错，不会静默产出坏包）。
   源码保持标准静态 import——改成 `createRequire` 会让仓库内 Next 构建报
   `Unsupported external type Url for commonjs reference`。
2. **根入口不发布**：应用包根入口因内联了客户端插槽组件，只能是客户端件；发布形态只给
   显式子路径，避免消费方在服务端误 import 触发 RSC 边界错误。
3. **`node:sqlite` 为实验特性**：Node 22 会打印 ExperimentalWarning，属预期。
4. **`./definition` 是客户端件**：它含插槽组件，带 `"use client"` banner。服务端只需要
   manifest/运行时能力时请用 `./manifest` / `./server`，不要 import `./definition`。
5. **版本必须整体推进**：15 个包共享同一版本号，`release-version.mjs` 会强制校验；
   清单唯一事实来源是 `scripts/published-packages.mjs`（bump / release 校验 / 打包校验 /
   发布四处共用，扁平顺序由 DAG 分层派生）——**新增发布包只改这一个文件**。
   曾因四个脚本各自硬编码清单而漏掉 app-ppt，导致 CI tag 门禁静默放行版本漂移。
   将来接 changesets 后可改为独立版本，但需同步调整该脚本与流水线。
6. **插件形态的产物须自包含关键运行时依赖**：tsup 会把 package.json `dependencies`
   **自动 external**（仅改 `external` 数组删条目无效，必须显式 `noExternal`）。
   npm 安装形态的应用（如 app-ppt）对 schema 构造类依赖（zod）与 UI 运行时一律内联——
   消费方 plugins 目录的依赖树可能与清单漂移（如装有 zod@3），external 会在运行时
   解析到旧版并炸掉模块顶层注册（openui 的 assertV4Schema 拒载）。判定口诀：
   **跨 bundle 的数据按鸭子类型消费 → 内联；宿主明确注入的运行时（react 等）→ external + shim**。

## 6. 许可证：MIT（已落地）

仓库根与 10 个发布包目录各自带一份 `LICENSE`（MIT，`Copyright (c) 2026 Ginkgo contributors`），
各包 `license` 字段为 `"MIT"`，README 末尾有授权说明段。

- tarball 内含 `LICENSE`（npm/pnpm 会自动纳入包目录内的 LICENSE，无需写进 `files` 白名单）；
- 如需更换著作权主体或年份，改根 `LICENSE` 后同步到 15 个包目录（`cp LICENSE <pkg>/`）；
- MIT 要求"在软件的所有副本中包含版权声明与许可声明"——包内带 `LICENSE` 正是为此。

## 7. 发布后

- 干净环境 `npm i @ginkgolab/app-analytics` 复跑 §3 的冒烟；
- 版本不可回收：只能 `npm deprecate` 或 24h 内 unpublish，故 §3 不可跳；
- 后续版本建议引入 changesets 做多包版本协同；
- **plugins 目录由平台独占**（安装快照在 per-app 私有树 `<storage root>/plugins/apps/<enc>/`——
  本体 + 依赖 + 声明 + 解析索引都在该应用的树内；`plugins/node_modules` 扁平层已随 3b 迁移废弃，
  仅 `GINKGO_PLUGINS_LAYOUT=flat` 应急回退时使用；npm 不参与建树，见
  `src/lib/apps/pluginTree.ts`）：手工覆盖其中的包产物（如本地 rebuild 后直接 cp dist）会在
  下一次安装/自愈时按 per-app 声明从 registry 恢复——本地调试安装形态应用的新构建，请走「升版本 → 发布 →
  重装」链路；启动期快照漂移由宿主自愈逻辑（同一条取物路径）定向修复。伴随的跨进程安装锁见
  packageManager 的 `withPluginsDirLock`。
- **发布清单按构建产物重写**（`scripts/lib/app-runtime-deps.mjs` + `publish-packages.mjs`）：应用包 tarball 的
  `dependencies` 精确等于服务端产物的真外部依赖——构建期内联的声明（`@ginkgolab/*`、`zod`、`ai`、客户端件依赖）
  在发布时被剥掉，漏声明的由 `pnpm pkg:verify` 提前拦住（`verify-pack` 走同一份推导）。仓库内的源清单保持不变，
  继续服务 workspace 开发/构建（tsup 的自动 external 依赖它）。
- **runtime 平铺根 = 宿主直接依赖的实装版本**（`scripts/assemble-cli.mjs`）：
  plugins 安装器对**白名单契约包**（CONTRACT ∪ HEAVY，主版本与解析结果一致时）以 runtime 判定
  "平台版本"，所以 `runtime/node_modules` 的平铺根必须等于仓库根
  `dependencies` 在宿主里实际解析到的版本；同名多版本的其它版本按依赖边物化成消费者的私有副本。
  典型：`react`（平台钉 19.x，应用声明 ^17 会被判定主版本不符 → 落 registry 下载进该应用私有树，
  而不是静默拿 runtime 版本）——不钉住的话，平铺根由 pnpm 店内的 readdir 顺序决定，白名单契约包
  的版本判定会随组装结果漂移。非白名单依赖不参与本比对（一律 registry 下载，per-app 版本独立）。
  组装期有**安装后校验**：平铺根实际版本与宿主不一致即中断组装。

## 8. 排障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `ERR_PNPM_OTP_NON_INTERACTIVE` / `EOTP` | 账号启用了 auth-and-writes 两步验证，CI 无法交互输入 OTP | 换成带 **Bypass 2FA** 的 Granular Access Token 作为 `NPM_TOKEN`（见下） |
| `EOTP` 只在本地出现 | 同一次发布会话 OTP 超时 | 连续发布时可复用同一 OTP（约 30s 窗口）或改用 bypass token |
| `EPUBLISHCONFLICT` / 版本已存在 | 重跑同一 tag | 脚本会跳过已存在版本，直接重跑即可 |
| 发布后 `npm i` 报 `ETARGET`/`E404` | registry 传播延迟 | 已内置处理：`smoke-published.mjs` 以 **tarball 直链 HEAD 200** 为就绪信号轮询（默认最多 **300s**，可用 `SMOKE_WAIT_TIMEOUT_MS` 调整）等全部待发布包可见再安装（清单见 `scripts/published-packages.mjs`）。不使用 `npm view` 判断——validating 期间它查不到，会误判成「没发上去」 |
| 发布后冒烟超时，但 publish 步骤显示 ✅ | npm validating/传播未完成（实测：普通包约 4 分钟；`@ginkgolab/cli` 大包 v0.1.4 实测 **58 分钟**才可见；期间 packument 无新版本、`time.modified` 不动、unpkg/jsdelivr 同样 404，均属正常） | **不是发布失败**。等 tarball 直链 200 后：重跑同一 workflow（幂等，会跳过已发布版本），或本地补跑 `node scripts/smoke-published.mjs --version <ver>`。注意不要在 validating 期间重跑发布——`exists()` 查不到会再次 publish，制造假失败 |
| `private: true` 拒绝发布 | 漏删 private 字段 | `pnpm pkg:verify` 会提前拦住 |

### 2FA 与 CI 发布

npm 账号开了 auth-and-writes 后，"人肉发布"没问题，但 **CI 无法输入 OTP**。两种正解：

1. **Bypass 2FA 的 Granular Token**（推荐，改动最小）
   npmjs.com → Access Tokens → Granular Access Token → Read and write + `@ginkgolab` scope
   → **勾选 "Bypass two-factor authentication"** → 替换仓库 secret `NPM_TOKEN`。
2. **Trusted Publishing（OIDC，免 token）**
   在 npm 包设置里绑定 GitHub 仓库与 workflow，CI 用 `id-token: write` 直接发布，
   无需任何 secret。需要较新 npm CLI，且要逐包（或逐组织）配置，适合包数量稳定后再迁移。
