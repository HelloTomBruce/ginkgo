# @ginkgolab/app-general · 通用智能助手

Ginkgo 平台的**轻应用**范例：知识问答、方案撰写、代码审查与工作区文件协同。
完整接入规范见 [docs/app-integration-guide.md](../../../docs/app-integration-guide.md)。

## 包结构

- `src/manifest.ts` — manifest + 客户端插槽声明：ArtifactViewer 工作台 / `workspaceMount: true`（本地文件夹挂载）/ 推荐 presetQueries（无输入挂件、无 uiSpecLibrary——围栏按 Markdown 正文渲染）
- `src/index.ts` — 静态包定义：`server.buildSystemPrompt` + `server.needsWorkspace: true`（宿主注入 `ctx.workspace`）
- `src/prompt.ts` — 按 mode（direct/plan/build）分支的 System Prompt；工具说明段由 `sandboxToolsPromptSection("atomic", mode === "plan" ? "readonly" : "full")` 与工具装配同源拼接
- `src/server/index.ts` — **沙箱工具装配**（运行时实现，仅服务端经 `./server` 子入口消费——宿主组合根 runtimeServers 注入；不进主入口，否则 Node 内置模块泄漏进客户端 bundle）：消费 `@ginkgolab/sandbox` 能力包 `createSandboxTools({ sandboxDir, preset: "atomic", permission: ctx.mode === "plan" ? "readonly" : "full" })`
- `src/client/ArtifactViewer.tsx` — 产物文件树查看器（经 `/api/workspace` 读取）

## 接入形态（轻应用 vs 深度应用）

静态包即全量（无运行时单例依赖）：工具装配在 `./server` 子入口（`getGeneralTools`），
由宿主组合根 `runtimeServers.ts` 注入 `server.getTools`——**plan 模式权限收敛为
readonly**（只装配只读工具，写入与命令执行在方案确认进入 execute 后解锁），模式→
权限的映射属应用策略，能力包不感知。

作为对照，深度应用（analytics）需要工厂装配 + 领域 lib 自持——两种形态的选择标准
见接入规范 §2。

## 与 ginkgo-sandbox 的关系

本包**不自持任何工具实现**：四原子工具（read_file/write_file/edit_file/run_command）、
readonly 权限档、env 白名单、prompt 片段全部来自 `@ginkgolab/sandbox`
能力包。需要工具丰富度变化（如只读探索 list_dir）时改声明
`preset: "explorer"` 即可，零工具代码。


## npm 发布出口

本包在 npm 上**不暴露根入口**（根入口内联客户端插槽组件，服务端 import 会触发 RSC 边界错误），
按用途拆成显式子路径：

| 子路径 | 用途 | 运行环境 |
| --- | --- | --- |
| `./manifest` | 纯元数据（`AppManifest`） | 服务端安全 |
| `./server` | 运行时能力（工具装配 / prompt / 动作分发） | 服务端 |
| `./definition` | 完整应用定义（manifest + client 契约 + 插槽组件），带 `"use client"` | 客户端 |
| `./client` | 纯 UI 组件 | 客户端 |
| `./isomorphic` / `./isomorphic/dashboardCapture` | 同构工具（按需） | 双端 |

> 本包当前为 `private: true`，**未发布到 npm**；上表是接入宿主时的构建产物约定。

```ts
// 服务端注册
import { generalManifest } from "@ginkgolab/app-general/manifest";
// 客户端渲染
import appPackage from "@ginkgolab/app-general/definition";
// ❌ 根入口不存在：import appPackage from "@ginkgolab/app-general";
```

安装/启用（宿主侧）默认关闭，需要 `GINKGO_ALLOW_APP_INSTALL=1` + 安装令牌；
应用声明了 `permissions` 时须在 UI 确认后才会启用（详见仓库 `docs/package-publishing.md`）。


## License

MIT © 2026 Ginkgo contributors — 完整条款见包内 `LICENSE`（或仓库根 `LICENSE`）。
