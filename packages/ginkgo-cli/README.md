# @ginkgolab/cli

Ginkgo 智能体应用平台官方命令行工具与开箱即用独立分发包。

## 安装与快速启动

### 方式 1：免安装直接启动（推荐）
```bash
npx @ginkgolab/cli
```

### 方式 2：全局安装常驻使用
```bash
npm install -g @ginkgolab/cli
```

安装完成后在任何终端窗口直接运行：
```bash
ginkgo
```
服务启动后会自动打开浏览器并导航至 `http://localhost:3006`。

---

## 环境变量文件

长期需要的环境变量（例如开启高危的应用安装能力）写到存储根的 `.env` 即可，
启动器会在拉起服务前自动加载：

```bash
# 查看路径 / 已加载变量 / 模板
ginkgo config

echo 'GINKGO_ALLOW_APP_INSTALL=1' >> ~/.ginkgo/.env   # 仓库内开发（pnpm dev）放仓库根 .env.local
```

- 默认路径 `<存储根>/.env`（随 `--home` / `GINKGO_HOME` 变化）；权限宽于 `0600` 时启动会自动收紧并告警
- 自定义：`ginkgo start --env ./my.env` 或 `GINKGO_ENV_FILE=/abs/path ginkgo`
- **shell 中显式设置的变量优先**，文件只补空缺

## 常用命令与选项

```bash
# 指定端口启动
ginkgo start -p 8080

# 监听地址（默认 localhost，仅本机可访问；局域网/容器内访问用 0.0.0.0）
ginkgo start -H 0.0.0.0
# 等价的环境变量写法：GINKGO_HOST=0.0.0.0 ginkgo
# 注意：监听地址不会继承系统的 HOSTNAME 环境变量（Docker 等场景会把
# HOSTNAME 设为容器 id，用它做绑定地址会启动失败），只认上述显式来源。

# 无头模式（服务器/后台运行，不自动唤起浏览器）
ginkgo start --no-open

# 后台运行（detached：CLI 退出后服务独立存活；日志在 <存储根>/ginkgo-daemon.log）
ginkgo start --daemon
# 关闭后台服务（SIGTERM 优雅关，8s 超时后 SIGKILL 兜底）
ginkgo stop
# stop 与 start 的存储根解析一致：--home / --local / GINKGO_HOME /
# GINKGO_DATA_DIR / GINKGO_LOCAL_STORAGE 任一组合都能对齐找到 PID 文件
# 注意：dev 监听模式（ginkgo dev）需要前台 supervisor，不支持 --daemon

# 指定数据与配置存储目录（默认存放在 ~/.ginkgo）
ginkgo start --home /data/ginkgo-storage

# 显式把数据放"当前目录"（自托管 / 便携目录场景；等价 GINKGO_LOCAL_STORAGE=1）
ginkgo start --local

# 创建应用开发脚手架（模板按当前平台契约盖章，详见下文「创建应用」）
ginkgo create my-app            # 交互式；--yes 全默认值（CI/脚本）
ginkgo create my-app --install  # 创建后立即安装依赖

# 能力目录自省：可注入的能力与可开发的扩展点（与运行平台版本一致）
ginkgo capabilities                     # 按类别分组清单
ginkgo capabilities server.getTools     # 单条详情
ginkgo capabilities --json              # 机读形态（供 AI 工具消费）

# 应用静态预检（不构建、不执行应用代码；发布/dev-link 前快速体检）
ginkgo app validate ./my-app

# 应用双形态 conformance 校验（source 静态契约 / build 构建+IIFE 求值 / tarball 安装流+装配断言 / all）
ginkgo app verify ./my-app            # 默认 all；--mode <m> 单模式，--json 机读输出

# 查看存储目录与状态
ginkgo config

# 存储体检：占用统计 + 保留策略清理计划（--apply 才真删）
ginkgo doctor            # 只报告（dry-run）
ginkgo doctor --apply    # 按策略执行清理

# 查看当前版本
ginkgo version
```

---

## 创建应用（脚手架）

从零开始一个 Ginkgo 应用：

```bash
ginkgo create my-app       # 交互式收集 id/名称/包名/描述（全部有默认值）
cd my-app && pnpm install
pnpm dev                   # tsup --watch
ginkgo dev ./my-app        # 平台加载链接产物，构建变化自动重启
```

- 模板随 CLI 分发并与平台契约**机器同步**：`engines.platform` / `clientAbi` / 依赖版本在创建时按当前平台盖章（不存在版本漂移）；
- 生成 `CONTRACT.md`：本项目的契约速查（由平台能力目录渲染，标注模板已用到的扩展点）；
- 客户端工作台是标准 React/JSX（`.tsx`，react 仅 devDependencies——运行时经构建 shim 共用宿主同一 React 实例）；
- 发布前：`ginkgo app verify ./my-app` 双形态 conformance 全绿（内含 validate 静态契约 + build IIFE 求值 + tarball 安装流装配断言）；仅快速体检用 `ginkgo app validate ./my-app`。

配套自省命令：

```bash
ginkgo capabilities        # 平台能力目录（可注入什么、可开发什么）
ginkgo capabilities --json # 机读形态
ginkgo app validate ./my-app
ginkgo app verify ./my-app # 双形态 conformance（发布前最终门禁）
```

---

## 开发应用（dev-link 本地开发）

在独立仓库开发 Ginkgo 应用时，无需发布 npm 或反复打包安装，直接以**构建产物形态**接入平台：

```bash
# 终端 1：应用仓库自己的构建监听（tsup watch 等，持续产出 dist/）
pnpm dev

# 终端 2：临时链接启动（只本次生效）
ginkgo dev ./my-app --home /tmp/ginkgo-app-dev -p 3106
```

- 修改服务端 prompt/tool/action → CLI 自动重启平台子进程，下一次请求生效；
- 修改客户端工作台组件 → 浏览器自动整页刷新；
- 构建失败时平台保留可用状态并打印错误，修复后自动恢复；
- 应用在侧栏带「本地开发」标识；启停/卸载由 CLI 管理（平台 UI 会拒绝操作）。

长期开发可保存链接：

```bash
ginkgo link ./my-app     # 写入 <存储根>/config/dev-apps.json
ginkgo dev               # 无参数启动，加载保存的链接
ginkgo links             # 查看保存的链接
ginkgo unlink ./my-app   # 移除；重启后回退到同 id 已安装版本（如有）
```

要求与边界：

- 应用须为构建后的 ESM install 形态（`publishConfig.exports["."]` 指向 `dist/install.js`，`"type": "module"`）；客户端插槽经 `manifest.clientEntry` 的 IIFE 提供；
- dev 模式会执行本地应用代码（等同本机完整访问权），**只在本机开发使用**；绑定非 loopback 地址时 CLI 会打印安全提示；
- 普通 `ginkgo` / `ginkgo start` 永远不加载本地链接；发布前请用应用中心或本地 tarball 完成一次真实安装验证。



---

## 运行环境与平台支持

- **Node.js >= 22.12**（见 `engines`）
- 支持 macOS / Linux / Windows，x64 与 arm64；Linux 同时覆盖 glibc 与 musl（Alpine）

### 原生依赖是怎么来的

DuckDB（文件数据源、`.duckdb` 方言）与 sharp（图片处理）依赖平台原生二进制，体积较大（单个 60~100MB），因此**不随主包分发**，而是通过 `optionalDependencies` 声明全部平台包，由 npm 在安装时自动挑选与当前平台匹配的那一个。

> **重要：不要使用 `--omit=optional` / `--no-optional` 安装。**
> 那样会跳过原生包，导致 DuckDB 相关功能不可用。服务本身仍能正常启动、其它数据源（PostgreSQL / MySQL / ClickHouse 等）与页面不受影响——DuckDB 缺失是**降级**而非崩溃，只在使用文件数据源或 `.duckdb` 方言时给出明确错误提示。
>
> 若使用 `pnpm` 安装且配置了 `auto-install-peers=false` 等严格模式，请确认 `@duckdb/node-bindings-*` 与 `@img/sharp-*` 被实际装入。

### 数据持久化说明

Ginkgo CLI 服务启动后，所有用户配置、数据源连接、会话历史、看板记录以及插件扩展均持久化在**存储根**：

- 解析顺序（0.3.0 起）：`--home` / `GINKGO_HOME` → `--local` / `GINKGO_LOCAL_STORAGE=1` → `~/.ginkgo`；
  启动日志第一行会打印实际使用的根与来源（`[storage] 数据根: …（来源: …）`）。
- **不再根据目录内容猜测**：以前"当前目录有 `./data` 或 `./config` 就沿用它"，会导致 `ginkgo start`（`~/.ginkgo`）
  与直接 `next start`（cwd）出现两套数据。现在要放在当前目录必须显式 `--local`；检测到旧布局会打印迁移提示
  （`ginkgo storage:migrate` 只复制、不删源）。
- 升级 `@ginkgolab/cli` 版本**完全不会丢失或覆盖既有数据**。

目录布局：

```
~/.ginkgo/
  config/        非敏感配置（数据源清单、MCP 服务、应用清单…）
  secrets/       敏感字段（0700/0600）：datasources/<id>.json、mcp/<id>.json
  data/          会话、看板、上传文件、工作区沙箱
  plugins/       已安装应用 + 依赖树（含 .resolved.json 解析记录）
```

- **口令与令牌不写 `config/`**：数据源连接串只留 `secretRef`，MCP 的 `headers` 迁到 `secrets/`；升级后首次启动
  会一次性迁移历史明文（幂等，日志会打印迁移条数）。`.env` 权限过宽时启动会自动收紧为 `0600`。
- 安装记录：每个应用的 per-app 私有树 `plugins/apps/<enc>/.resolved.json` 保存**实际装下**的版本
  （含 integrity 与来源 runtime/registry）。设置 `GINKGO_APP_INSTALL_FROZEN=1` 时，若本次解析结果与记录
  不一致会**拒绝安装**（可复现/审计场景）。

首次启动时会把内置的默认配置模板（`seeds/*.json`）复制到 `<存储根>/config/`，已存在的文件不会被覆盖。
模板本身是**空模板**（不含任何本机数据源/MCP/口径）——数据源与令牌一律由用户自行配置。

### 保留策略（可选）

`<存储根>/config/storage.json`（缺省不清理）：

```json
{ "workspaces": { "maxAgeDays": 90, "maxCount": 200 } }
```

- 清理对象是**会话沙箱目录**（`data/workspaces/<appId>/<sessionId>`，按 mtime 判龄/数量上限）；
  默认工作区与用户显式挂载的外部目录**永不清**；
- 服务器启动时后台执行（不阻塞）；`ginkgo doctor` 查看占用统计与清理计划（默认 dry-run，
  `doctor --apply` 真删）。

## 许可证

MIT License. Copyright (c) 2026 Ginkgo contributors.
