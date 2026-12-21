# 快速开始

## 环境要求

- **Node.js** ≥ 22.12（`@ginkgolab/datasources` 依赖内置 `node:sqlite`，vitest 5 亦要求 22.12+）
- **pnpm** ≥ 10
- 一个 LLM Provider 的 API Key（DeepSeek / OpenAI / Anthropic / 智谱 / Kimi 等 20+ 预设任选）

## 安装与启动

```bash
git clone git@github.com:HelloTomBruce/ginkgo.git
cd ginkgo
pnpm install
pnpm dev        # http://localhost:3006
```

打开页面后，点击右上角 **「设置」**：

1. 选择一个内置 Provider 预设（或新增自定义端点）；
2. 填入 API Key（可用 **测试连接** 探针一键验证连通性）；
3. 选择默认模型，保存即可开始对话。

也可以通过环境变量预置凭据（见 [环境变量](./environment-variables)）。

## 内置应用

仓库开发模式（`config/apps.json`）默认列出五款应用，在侧边栏顶部切换；CLI 首启种子预装 `analytics` / `general`，`design` / `ppt` / `video` 可在应用中心安装。

> 应用中心「安装/更新」默认关闭（高危能力，会执行包内代码）：仓库内开发在**仓库根 `.env.local`** 写 `GINKGO_ALLOW_APP_INSTALL=1`（本地路径安装再加 `GINKGO_ALLOW_LOCAL_APP_PACKAGE=1`），CLI 形态写 `~/.ginkgo/.env`，重启服务生效。

| 应用 | 能力 |
| --- | --- |
| **数据分析（analytics）** | 自然语言提问，LLM 编排多路数据源取数，流式生成可交互看板（KPI 卡、漏斗、热力图、雷达图、预算模拟器等 24 种组件） |
| **通用助手（general）** | 沙箱原子工具（read/edit/write/bash）+ ArtifactViewer 产物工作台 |
| **体验设计（design）** | 多端响应式视觉画板、设计系统 Token 大盘与样式合规审计（已迁出至 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps) 仓库，应用中心安装或 `ginkgo dev` 外仓开发） |
| **演示工坊（ppt）** | 演示文稿工程、排版与导出 |
| **视频创作工坊（video）** | HyperFrames 视频工程、关键帧故事板与视频渲染 |

新应用以 npm 包接入，dev 源码通道需登记包映射，见 [应用接入规范](/app-integration-guide)。

## 开发你自己的应用

CLI 提供从创建到发布的完整闭环：

```bash
ginkgo create my-app        # 脚手架：模板按当前平台契约盖章
cd my-app && pnpm install
pnpm dev                    # tsup --watch
ginkgo dev ./my-app         # dev-link：平台加载产物，构建变化自动重启
```

- `ginkgo capabilities`：随时查询可注入的平台能力与可开发的扩展点（`--json` 供工具消费）；
- `ginkgo app validate ./my-app`：发布前静态预检（兼容声明 / 出口形态 / 产物存在性）；
- 生成的 `CONTRACT.md` 是本项目的契约速查，`src/clientRuntime.tsx` 用标准 React/JSX 写工作台。

完整流程与规范见 [应用接入规范](/app-integration-guide)（§4.11 dev-link 本地开发）。

## 数据源配置

结构化数据源在 **「设置 → 数据源」** 中配置（或写入 `config/datasources.json`）：

- **dbType 五选**：postgres / mysql / sqlite / clickhouse / duckdb，全部只读双保险（词法守卫 + 引擎级只读）；
- **GitLab**：页面设置中配置 MCP Endpoint 与 Token（存浏览器 localStorage）；
- **禅道**：依赖本机已登录的 `zentao` CLI（`zentao mcp --read-only`），无需额外配置；
- **文件**：CSV / Excel 拖入即转 DuckDB 查询。

跨源联合分析由 `config/cross-source-map.json` 的 `mappings` 驱动——映射存在且双侧源激活时，跨源工具、提示词规则与欢迎语宣称三处联动开启。

## 常用命令

```bash
pnpm dev          # 开发服务器（端口 3006）
pnpm lint         # ESLint（含主题 token 护栏）
pnpm typecheck    # TypeScript 类型检查
pnpm test         # Vitest 全量测试
pnpm build        # 生产构建
pnpm verify       # 四道门禁串联（提交前跑这一条）
pnpm dev:clean    # 清掉 .next 后启动（Turbopack 缓存失效时用）
pnpm pkg:verify   # 打包校验（发布前）
pnpm docs:dev     # 本文档站本地预览
```

## 下一步

- [底座架构](./architecture) —— 理解 L0–L4 分层与依赖方向
- [五条底座原则](./principles) —— 裁决一切新代码的设计宪法
- [应用接入规范](/app-integration-guide) —— 开发你自己的第一个应用包
