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

echo 'GINKGO_ALLOW_APP_INSTALL=1' >> ~/.ginkgo/.env
```

- 默认路径 `<存储根>/.env`（随 `--home` / `GINKGO_HOME` 变化）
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

# 指定数据与配置存储目录（默认存放在 ~/.ginkgo）
ginkgo start --home /data/ginkgo-storage

# 查看存储目录与状态
ginkgo config

# 查看当前版本
ginkgo version
```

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

Ginkgo CLI 服务启动后，所有用户配置、数据源连接、会话历史、看板记录以及插件扩展均持久化在用户本地主目录：
- 默认目录：`~/.ginkgo`（支持通过 `GINKGO_HOME` 环境变量或 `--home` 命令行参数覆盖）；
- 升级 `@ginkgolab/cli` 版本**完全不会丢失或覆盖既有数据**。

首次启动时会把内置的默认配置模板（`seeds/*.json`）复制到 `~/.ginkgo/config/`，已存在的文件不会被覆盖。

## 许可证

MIT License. Copyright (c) 2026 Ginkgo contributors.
