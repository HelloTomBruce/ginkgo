# 五条底座原则

裁决一切新代码的设计宪法。任何 PR 违反以下任一条，评审应直接打回。

## 1. 契约先行

一切扩展点在 app-sdk 声明——client 声明 UI 能力（`uiSpecLibrary` / `MessageBlockExtension` / `workspaceMount` / `messageExtensions` / `resolvePresetQueries` / 快捷动作 `Component`），server 声明运行时能力（`buildSystemPrompt` / `getTools` / `needsWorkspace` / `listArtifacts` / `refreshArtifact`）。

新能力先进契约，再进实现；禁止绕过协议层私拉接线。

## 2. 组合根唯一

应用注册只发生在 bootstrap（dev 源码通道 / 安装解析）与 CLI 种子预装器；`src/lib/apps/registry.ts` 保存唯一注册表与 `DEFAULT_APP_ID`，`runtimeServers.ts` 只做注册表透传（**零 appId 分支**）。宿主其余代码禁止 appId 比较、缺省值散布与静态 import 应用包（唯一白名单：dev 源码通道两文件）——一律 import registry 的 `DEFAULT_APP_ID` / `getOrDefault`。

## 3. 语义声明化

宿主区分应用的判断必须是应用声明的**数据**（布尔/枚举/子串 pattern），禁止话术正则与硬编码文案。

## 4. API 薄壳化

Next.js 文件路由只做「拆包 → 委托应用/能力包 handler → 状态码映射」，业务校验与编排归包（如 `/api/apps/[appId]/[...path]` → 应用 `httpHandlers`、`/api/apps/[appId]/action` → `dispatchAction`、`/api/datasources/*` → `@ginkgolab/datasources/http`）。

## 5. 依赖单向

壳 → 应用 → 能力 → 协议；应用间、能力间互不 import（经协议层类型解耦）。

::: warning 领域中立红线
`packages/ginkgo-llm` 禁止任何应用领域语义——prompt/工具/交付物文案一律经 `resolveAppPrompt` / `resolveAppTools` / `deliverable` / `onTaskFinish` 四接缝由应用包注入。
:::

## 配套约束

### 主题维护

- **契约在能力包**：唯一颜色/动效事实来源是 `packages/ginkgo-components/src/styles/theme.css`（纯 CSS，零 Tailwind 依赖）+ `tailwind.css`（`@theme inline` 适配层）；宿主 `src/app/globals.css` 只做装配，禁止再内联定义颜色；
- **色彩角色分工**：`brand` = 青玉（结构色：主按钮/选中/焦点环/图表主序列）、`gold` = 秋金（签名色：logo/成就/微光/思考态流光，永不做主按钮或正文）、`info` 只给纯信息提示；
- **禁止硬编码色板类**（`bg-slate-50` 等），eslint `no-restricted-syntax` 直接报错，颜色一律用语义 token；
- **动效分级**：`duration-quick|base|panel|brand` + `ease-out-quint|inout|spring`，不写裸 ms；微光用 `glow-brand` / `shadow-glow-gold`，禁止硬编码 `rgba()`；
- 暗色模式跟随系统 `prefers-color-scheme`（亮暗双套必须齐全），组件侧不写 `dark:` 类；
- 完整 token 清单、动效表与三种扩展方式见 [主题 Token 规范](/theme-tokens)；三方向视觉对照见 [主题定调对照](/design/theme-directions.html)。

### 数据源零硬编码

- 代码里不写死任何数据源（id/名称/产品名），全部由用户配置驱动；
- 跨源联合分析由 `config/cross-source-map.json` 的 `mappings` 驱动——「映射存在且双侧源当前激活」时跨源工具、提示词规则、欢迎语宣称三处经 `resolveCrossSourcePairs()` 同一判定联动开启；
- 能力宣称由应用自治：依赖数据源的特性开关由服务端 `/api/datasources` 的 `features` 下发，客户端不做本地推断。

### 应用包边界

应用包**禁止**穿透宿主：tsconfig 不得配置 `@/*` 指向宿主 `src/`；需要的共享渲染/UI 基建从 `@ginkgolab/components` 取或包内自持。

- 服务端定位外部包/资产统一使用 `@ginkgolab/app-sdk/package-resolution`（纯文件系统解析），不要在应用/能力包服务端代码里写 `createRequire(import.meta.url)`——Next/Turbopack 会改写 chunk 内的模块锚点，导致定位失效；架构守卫已固化该约束。
