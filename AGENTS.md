# 项目指南

## 平台应用架构

- 本项目是 **Ginkgo 智能体应用平台**（不是单一定制产品）。分层与依赖方向（单向，禁止逆向/跨层）：
  - **L4 宿主壳 `src/`**：装配（组合根）+ 通用 UI 框架（会话流/消息时间线/设置中心）+ API 薄壳——零应用领域语义；
  - **L3 应用包 `packages/apps/*`**：领域语义全自持（prompt/工具/交付物/客户端插槽组件/声明）；
  - **L2 能力包 `packages/ginkgo-*`**：`llm`（领域中立编排）/ `harness-core`（跨请求执行底座）/ `sandbox`（沙箱原子工具）/ `browser`（浏览器自动化）/ `web`（轻量网页）/ `datasources`（数据源直连+只读网关）/ `components`（UiSpec 渲染+UI 原语+主题 token）/ `models`（模型/Provider 契约与元数据）/ `diagram`（图表能力）/ `app-kit`（**L2 聚合位**：应用侧唯一能力组合器）/ `app-build`（应用构建工具链）/ `skills`（技能包：`~/.agents/skills` 用户技能库加载 + use_skill 组装指令，docs/skills-mechanism-plan.md）/ `app-sdk`（L0 协议层：契约唯一事实来源）。内核双包（`harness-core` / `llm`）的代码放置判据见两个包 README 首屏「代码放置判据」小节：跨请求复用的基础设施与状态机归 harness-core，单请求轮次编排归 llm。
- **五条底座原则**（裁决一切新代码）：
  1. **契约先行**：一切扩展点在 app-sdk 声明——client 声明 UI 能力（`uiSpecLibrary`/`MessageBlockExtension`/`workspaceMount`/`messageExtensions`/`resolvePresetQueries`/快捷动作 `Component`），server 声明运行时能力（`buildSystemPrompt`/`getTools`/`needsWorkspace`/`listArtifacts`/`refreshArtifact`）；
  2. **组合根唯一**：应用注册只发生在 bootstrap（dev 源码通道 / 安装解析）与 CLI 种子预装器（`seedInstaller.ts`）；`runtimeServers.ts` 是注册表透传（**零 appId 字面量**，守卫断言固化）；宿主其余代码禁止 appId 比较、缺省值散布（一律 import registry 的 `DEFAULT_APP_ID`/`getOrDefault`）；
  3. **语义声明化**：宿主区分应用的判断必须是应用声明的**数据**（布尔/枚举/子串 pattern），禁止话术正则与硬编码文案；
  4. **API 薄壳化**：Next.js 文件路由只做「拆包 → 委托应用/能力包 handler → 状态码映射」，业务校验与编排归包（如 `/api/datasources/*` → `@ginkgolab/datasources/http` 工厂挂载、`/api/apps/[appId]/[...path]` catch-all → 应用声明的 `httpHandlers` 接缝、`/api/cross-source` → L2 跨源注册表）；
  5. **依赖单向**：壳→应用→能力→协议；应用间、能力间互不 import（经协议层类型）。内核链 `llm → harness-core → models` 为平台声明的内核依赖链，属「经协议层类型」约束下的既定豁免（eslint K1/K2 白名单承载）。
- 领域中立红线：`packages/ginkgo-llm` 禁止任何应用领域语义——prompt/工具/交付物文案一律经 `resolveAppPrompt`/`resolveAppTools`/`deliverable`/`onTaskFinish` 四接缝由应用包注入。
- 新应用接入（manifest/插槽/服务端契约/产物协议/注册）唯一规范：[docs/app-integration-guide.md](docs/app-integration-guide.md)；平台能力包扩展与第三方应用分发路线：[docs/platform-ecosystem-roadmap.md](docs/platform-ecosystem-roadmap.md)。
- **架构能力地图**（面向 AI agent 的导航图：快速定位速查表 / 数据流 / API 路由全表 / defineApp 契约索引 / 守卫清单 / 存储布局）：[docs/architecture-map.md](docs/architecture-map.md)。本图是**索引不是事实来源**——与代码或本文件冲突时以后者为准。
- **应用运行时通道与套件（0.5 起）**：`ctx.storage`（需声明 `app.storage`）与 `ctx.mcp`（只读目录，需声明 `mcp.access`）按权限声明注入（default deny）；应用装配多能力包**必须经 `@ginkgolab/app-kit`**（全仓唯一聚合位，能力包互不依赖 + K2 白名单单向）；客户端数据面切片用 L0 `pickClientData`（禁手写 Pick）；测试桩用 `@ginkgolab/app-sdk/testing`。契约与用法详见接入指南 §4.1.1。
- 应用包**禁止**穿透宿主：tsconfig 不得配置 `@/*` 指向宿主 `src/`；需要的共享渲染/UI 基建从 `@ginkgolab/components` 取或包内自持（**全部 UI 原语已下沉组件包**——宿主不再保留 `src/components/ui/`，宿主与应用包一律直连 `@ginkgolab/components/ui/*`；`select-radix`/`tabs-radix` 为 Radix compound 形态、不可用于插件 IIFE，自绘版 `select`/`tabs` 面向插件场景，模态插件场景用 `dialog-plain`（零 Radix，内置焦点陷阱/滚动锁），宿主用 `dialog`）。**后续新增可复用 UI 组件统一在 `@ginkgolab/components` 维护**（实现 + 测试 + `exports`/`publishConfig.exports`/tsup entry 出口三件套同步登记），宿主与应用包不得自持同名实现或拷贝。
- 宿主组合根：`src/lib/apps/registry.ts`（注册表与 DEFAULT_APP_ID 唯一定义，**零应用包导入**）、`src/lib/apps/runtimeServers.ts`（注册表透传，零 appId 分支——守卫断言）、`src/lib/apps/seedInstaller.ts`（CLI 种子首启幂等预装）、`src/app/api/analyze|apps/[appId]/[...path]|datasources/*|cross-source/route.ts`（API 薄壳 / catch-all 挂载）——宿主装配链不得静态 import 应用包（唯一白名单：dev 源码通道 `workspaceAppsClientDev` / `workspaceAppsInstallDev`）。

## 主题维护

- **唯一颜色/动效事实来源在能力包**：`packages/ginkgo-components/src/styles/theme.css`（纯 CSS token，零 Tailwind 依赖）+ `tailwind.css`（`@theme inline` 适配层）。宿主 `src/app/globals.css` **只做装配**（`@import` 上面两个 + 打印**版式** + 滚动条；打印配色归契约），**禁止**再内联定义颜色——契约必须住在能力层，否则应用包/能力包会吃到第二份真相。改 token 一律改 `theme.css`。
- **色彩角色分工**（改主题前必读）：`brand` = 青玉（hue 172）= **结构色**，承担主按钮/选中态/焦点环/链接/图表主序列；`gold` = 秋金（hue 78）= **签名色**，只做 logo/成就徽章/活跃指示/CTA 微光/思考态流光，**永不做主按钮底或正文文字**（亮金白底对比度仅 ~1.9:1）；`info` 只给纯信息提示，**不再用于交互强调**。详见 [docs/theme-tokens.md](docs/theme-tokens.md)。
- **禁止硬编码色板类**（`bg-slate-50`、`dark:text-blue-400` 等），eslint `no-restricted-syntax` 会直接报错。颜色一律用语义 token：`bg-card`、`text-foreground-subtle`、`bg-brand-soft`、`text-success-fg` 等。`src/lib/theme-contract.test.ts` 还会拦住契约漂移与 `bg-[#xxx]` 任意值绕过。
- **暗色模式跟随系统** `prefers-color-scheme`，无手动开关；暗色值在 `theme.css` 的暗色媒体查询块里覆写 token（**必须亮暗双套**），组件侧不写 `dark:` 类。
- **动效分级**：`duration-quick|base|panel|brand`（120/200/280/460ms）+ `ease-out-quint|inout`；不要写裸 ms（`src/lib/ui-contract.test.ts` 会拦 `duration-<数字>`）。现成类：`animate-surface-appear`、`animate-sheen`（思考态金流光）、`stream-caret`；微光只有 `glow-brand` / `glow-gold` 两档（有真实消费者），禁止 `rgba()` 硬编码；新增工具类前先确认有消费者，别预置空转 API。
- **排印微档**：微字号只用 `text-2xs`（0.625rem=10px，文字下限）/ `text-11`（0.6875rem）两档 rem 档，禁止 `text-[Npx]` 定值（不随用户字号缩放，同守卫拦截）。
- **实心底文字**：一律配对 `*-on-solid` token（亮暗自适应），禁止 `text-white`（黑场 `bg-black`/`bg-surface-inverse` 豁免）；token 对比度由 `src/lib/theme-contrast.test.ts` 常驻回归（亮暗 34 组合 ≥4.5:1）。
- **应用包取色**：直接用语义 token（颜色是运行期变量，天然从宿主继承，无需 import）；需要应用自有强调色时用别名声 `--app-accent-*` / `bg-app-accent`，配合容器 `data-app-accent="gold|info|violet|danger"` 换指向。局部换肤只需在容器上重写对应 token。
- **图表颜色**用 `var(--chart-1..6)` / 语义 solid token，直接写进 SVG 属性或 inline style。
- 完整的 token 清单、动效表与「旧类 → token」映射表见 [docs/theme-tokens.md](docs/theme-tokens.md)。

## 数据源零硬编码

- **代码里不写死任何数据源**（id/名称/产品名）：数据源全部由用户在「设置 → 数据源」或 `config/datasources.json` 配置，代码不得用关键词嗅探源 id/name 来推断能力。
- **跨源联合分析**：由 `config/cross-source-map.json` 的 `mappings` 驱动（注册表在 L2 `@ginkgolab/datasources/crossSource`——§4.1 下沉，analytics 与宿主路由面均从 L2 引用）——每条映射自带双侧数据源 id；「映射存在且双侧源当前激活」时 `cross_source_link` 工具、提示词规则段、欢迎语宣称三处经 `resolveCrossSourcePairs()` 同一判定联动开启，否则全部不出现。
- **能力宣称**：由应用自治——`client.welcomeMessage` 是 defineApp 必填项（宿主兜底欢迎语领域中立，仅防 registry 异常形态）；依赖数据源的特性开关由服务端 `/api/datasources` 的 `features` 下发，客户端不做本地推断。
- **推荐列表**：应用经 `client.resolvePresetQueries` 插槽运行时解析，未声明则回落静态 `client.presetQueries`；深度应用（如外仓 analytics）据此在运行时合并自身场景集合。新增推荐项随应用声明走，不维护硬编码场景列表。

## 常用命令

- `pnpm dev`：开发服务器（端口 3006）
- `pnpm dev:clean`：清掉 `.next` 后启动开发服务器（跨平台，等价 `rm -rf .next`）
- `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build`：质量门禁
- `pnpm verify`：四道门禁串联（lint → typecheck → test → build），提交前跑这一条即可
- `pnpm storage:migrate`：把本地 `./data`/`./config` 复制到显式配置的 `GINKGO_HOME`（只复制、不删除）
- `pnpm changeset`：为本次改动写 changeset（选择受影响包与 bump 类型；0.x 的破坏性变更用 minor 并标注 `BREAKING:`，major 留给 1.0.0，version 脚本会拦 0.x major）
- `pnpm release:plan`（`--json`）：按包级 tag 计算待发布集合，并校验 CLI 聚合闭包；`pnpm release:publish`：只发布待发布集合（`--dry-run` 预览，`--push-tags` 推送包级 tag）
- `pnpm release:check @ginkgolab/<pkg>@<ver>`：校验包级 tag 与当前版本一致（旧 `vX.Y.Z` 统一版本 tag 已停用）
- `pnpm pkg:verify`：打包校验（private/license/engines/发布出口是否都指向真实产物；含 `workspace:` 泄漏与内部范围校验）
- `pnpm pkg:smoke`：用本地 tarball 在临时工程模拟真实消费者安装 + 导入
- `pnpm cli:assemble`：把 `.next/standalone` 组装成 `@ginkgolab/cli` 的 runtime + seeds（需先 `pnpm build`；会白名单裁剪，禁止 `data/`/`designs/`/`config/` 混入）
- `pnpm cli:smoke`：CLI 真实启动冒烟（隔离 GINKGO_HOME + 动态端口 + 优雅停机断言）
- 改 `config/*.json` 后必须重跑 `pnpm cli:assemble` 同步 seeds（`src/lib/packaging-guards.test.ts` 会拦截漂移）；Release workflow 的 publish job 先对全量 workspace 构建并跑 `pnpm verify`（避免发布先于 CI 测试），仅在 CLI 待发布时额外 assemble + cli:smoke
- 发布：日常 PR 写 changeset → 合并 main 生成 Version Packages PR → 合并该 PR 触发 `.github/workflows/publish.yml` 按包发布（详见 [docs/package-publishing.md](docs/package-publishing.md)；改造计划见 [docs/package-independent-versioning-plan.md](docs/package-independent-versioning-plan.md)）

> **发布成功 ≠ 立即可见（npm validating）**：`@ginkgolab/cli` 是大包（约 60MB / 1.6 万文件），
> 上传后 npm 会进入 **validating 阶段**。此期间 CI 日志里的 `✅ Published package` 是**真实的**
> （上传已成功），但对外表现为：
> - `https://registry.npmjs.org/<pkg>/-/<pkg>-<ver>.tgz` 返回 **404**
> - packument 的 `versions` 里没有该版本，`time.modified` 停在上一版
>
> **这是正常现象，不要因此重跑发布**——发布脚本按包级 tag 判断已发布，并在 registry 已存在时跳过/补 tag；
> 但不要删 tag 重发同版本。判断是否真正上线的唯一可靠信号是 **tarball 直链返回 200**
> （`npm view <pkg>@<ver> version` 有缓存与传播延迟，不作准）。等待期间不要反复触发 workflow。

> **dev 报错先清缓存**：跑过 `pnpm install`、改过 workspace 包名/依赖后，Turbopack 的
> `.next/dev` chunk 里固化的绝对路径可能失效，表现为莫名其妙的
> `Cannot find module 'next/dist/compiled/loader-runner'`、CSS loader 报错等。
> 先 `pnpm dev:clean` 再判断是不是真 bug——模块本身通常是存在的。

### 架构守卫（CI 会跑的测试）

`src/lib/architecture-guards.test.ts` 把以下约束变成可执行断言，违反即测试失败：

1. 宿主 `src/**` 不得出现具体应用的厂商 CLI 名（平台层保持零应用领域语义）；
2. 宿主 `src/**` 不得自己拼 `process.cwd() + data/config`（存储根唯一出口 `src/lib/storagePaths.ts`）；
3. 应用包/能力包不得 import 宿主 `@/`（依赖单向）；
4. `/api/apps/install` 必须保留安装开关与独立令牌门禁；
5. `runtimeServers.ts` 零 appId 字面量；宿主装配链（registry/runtimeServers/bootstrap/packageManager/seedInstaller）不得静态 import 应用包（唯一白名单：dev 源码通道两文件；client 面文件禁 install 导入——RSC 双面实测死路）；
6. analytics 领域旧 REST 路由（`/api/dashboards/*`、`/api/methodology`）不得回潮——已收编进应用 `httpHandlers` 接缝 + 宿主 catch-all；宿主数据源路由面不得 import 应用包。
7. 文档回潮守卫：根 `package.json` / `README.md` / `AGENTS.md` 不得引用已迁出 workspace 的 `@ginkgolab` 包（外仓包只能以 npm 安装形态描述；白名单单一事实来源 `contractAllowlist.EXTERNAL_APP_PACKAGES`）。

## 文档语言

- **计划 / 规划 / 开发过程文档只写中文**（`docs/*-plan.md`、`docs/*-remediation*.md`、评审记录、任务说明等），
  **不建** `docs/en/` 镜像——这些文档的读者是参与开发的人，双语只会制造两份事实来源。
- **产品与接入文档维持双语**（`docs/app-integration-guide.md`、`docs/package-publishing.md`、
  `docs/theme-tokens.md`、环境变量说明等已有 en 镜像的，改动时两边同步）。
- 判据：读者是"平台使用者/第三方接入方"→ 双语；读者是"本仓库开发者"→ 中文单份。

## 代码提交红线

- **严禁未经授权自动提交（强红线）**：没有用户明确要求（如用户发出“提交”、“commit”、“push”等明确指令），**绝对不允许**擅自执行 `git commit` 或 `git push`。修改完成并通过质量门禁验证后，只需向用户汇报改动详情与验证结果，静候用户明确的提交指示。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
