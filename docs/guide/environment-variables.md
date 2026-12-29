# 环境变量

所有变量均可选——页面「设置」中的配置优先级更高（存浏览器 localStorage）。

## LLM 接入

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `OPENAI_API_KEY` / `LLM_API_KEY` | LLM API Key | 无 |
| `OPENAI_BASE_URL` / `LLM_BASE_URL` | OpenAI 兼容接口地址 | `https://api.openai.com/v1` |
| `OPENAI_MODEL` / `LLM_MODEL` | 模型名 | `gpt-4o-mini` |

## 任务熔断与预算

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `LLM_TASK_TIMEOUT_MS` | 单任务 wall-clock 上限（超时自动中止） | 600000（钳 30s–60min） |
| `LLM_TASK_TOKEN_BUDGET` | **单次运行（run）**累计 token 预算（超限写 `budget_exhausted` 终态并中止）。**B3-2 起缺省开启**：模型上下文窗口 × 2（钳 10k–5M）；显式 >0 覆盖缺省（同钳制）；**显式 ≤0 = 关闭**（恢复旧「不限制」行为）。⚠️ 计数为 per-run：`budget_exhausted` 后点「继续」的新 run 重置计数（每次人工续跑一份新额度）；跨 run「单任务累计」为已登记后续项 | 窗口 × 2（钳 10k–5M） |
| `LLM_MAX_CONCURRENT_TASKS` | 进程级同时 running 任务数上限（超限返回 429） | 8（钳 1–64） |
| `LLM_TOOL_OUTPUT_MAX_BYTES` | 单个工具结果进入模型上下文的字节上限（头尾保留截断） | 32768（钳 4KB–1MB） |
| `LLM_TOOL_TIMEOUT_MS` | 工具统一执行超时兜底（仅对未自带超时的工具生效；超时抛 `ToolTimeoutError` 收敛为工具失败，模型可见可自纠）。非法值 / ≤0 视为未提供，回落缺省 | 90000（钳 5s–10min） |
| `LLM_TOOL_APPROVAL`（别名 `HARNESS_TOOL_APPROVAL`） | 工具审批门执法档（A1 前置阻断）：显式 `off` 旁路审批门（本地开发摩擦开关，旁路留 `TOOL_APPROVAL_DISABLED` 遥测）；其余值/未设置 = 执法 | enforce |
| `HARNESS_MCP_ENV_PASSTHROUGH` | **高危应急开关**：MCP stdio 子进程环境默认走白名单收口（宿主 API Key 等不进子进程）；显式 `1` 恢复全量透传（仅白名单破坏现存自建 server 时临时使用；白名单外依赖优先用 `mcp-servers.json` 的 `env` 字段显式补齐） | 0（白名单收口） |
| `LLM_TIER_B_KEY` | **仅评测使用**（Tier B 真实模型评估，`pnpm eval:tier-b`）：专用评测 Key——不复用 `OPENAI_API_KEY`，防 CI 环境误触发真跑烧钱；未设置时评测自动跳过（`pnpm test` 全绿不受影响） | （未设置 = 跳过） |
| `LLM_TIER_B_MODEL` | 仅评测使用：被测模型（缺省走 handler 缺省模型） | （未设置 = 缺省模型） |
| `LLM_TIER_B_BASE_URL` | 仅评测使用：覆盖评测端点（如智谱/Kimi 网关；缺省走 handler 缺省端点） | （未设置 = 缺省端点） |
| `LLM_TIER_B_ENABLED` | 仅评测使用：**二次开关**（显式 `1` 才真跑）——防导出了 Key 的开发机跑 `pnpm test` 时误触发真模型调用 | （未设置 = 仅结构校验） |
| `LLM_TIER_B_BUDGET` | 仅评测使用：单次评测 token 预算（累计超限后剩余 case 跳过；脚本参数自读，不经 harness 配置） | （未设置 = 不限） |
| `LLM_MAX_OUTPUT_TOKENS` | 每步输出 token 上限 | 16384（钳 1024–1000000） |
| `LLM_MAX_STEPS` | 全局步数熔断上限 | execute 50 / plan 25（钳 1–150） |
| `LLM_BUILD_MAX_STEPS` | execute/build 模式独立步数预算 | 50 |
| `LLM_PLAN_MAX_STEPS` | plan 模式独立步数预算 | 25 |

| `LLM_TENANT_TOKEN_LIMIT` | 租户 token 配额（跨任务累计；未设置则零拦截）。**软上限**：按已完成任务记账，不预留在途用量 | 无 |
| `LLM_EXECUTE_MAX_STEPS` | execute 模式的旧名称，等价 `LLM_BUILD_MAX_STEPS`（保留兼容） | 50 |

::: tip 部署建议
本地单人使用下 token 预算缺省已开启（窗口 × 2，B3-2）；**多人或公网部署时建议按租户规模显式设置 `LLM_TASK_TOKEN_BUDGET`**（如 `600000`），与 `LLM_TASK_TIMEOUT_MS`、`LLM_MAX_CONCURRENT_TASKS` 构成成本护栏三道闸。
:::

## 任务存储与多副本

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `LLM_TASK_STORE` | 任务存储后端：`memory` / `file` / `redis` | `memory` |
| `LLM_TASK_STORE_DIR` | `file` 后端的落盘目录（**相对 cwd**，建议显式给绝对路径） | `data/stream-tasks` |
| `REDIS_URL` | `LLM_TASK_STORE=redis` 必填（如 `redis://localhost:6379`） | 无 |
| `LLM_INSTANCE_ID` | 实例标识（遥测/多副本区分来源） | `hostname:pid` |
| `HARNESS_FINOPS_STORAGE_PATH` | FinOps 成本台账 ndjson 文件路径（兼容别名 `LLM_COST_STORE_PATH`）；其所在目录兼作计价表根（`<所在目录>/config/model-pricing.json`）。多副本/容器部署务必显式给持久化路径 | 无（cwd 兜底：`data/cost-ledger.ndjson`） |
| `HARNESS_*` | 能力包的分层配置面（流式、熔断、MCP、遥测、图编排等约 40 个变量，另有 `LLM_*` 兼容别名）；完整清单见 `packages/ginkgo-harness-core/src/config/envLoader.ts` | — |

> 多副本部署请阅读 [LLM Harness 多副本部署指南](../llm-harness-multi-instance)，其中的「必须」项不可省略。

## 模型韧性与回退

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `HARNESS_RESILIENCE_MAX_RETRIES` | 单次模型调用最大重试次数（指数退避，0 禁用） | 见 `resilience.ts` 缺省 |
| `HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS` | 单次模型请求超时（毫秒） | 见 `resilience.ts` 缺省 |
| `HARNESS_RESILIENCE_FALLBACK_MODELS` | 回退模型链，JSON 数组（如 `["gpt-4o-mini","claude-3-5-haiku"]`）；请求体同名字段优先 | 无 |
| `LLM_MAX_RETRIES` **@deprecated** | 旧名，兼容读取；等价 `HARNESS_RESILIENCE_MAX_RETRIES` | 见 `resilience.ts` 缺省 |
| `LLM_REQUEST_TIMEOUT_MS` **@deprecated** | 旧名，兼容读取；等价 `HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS` | 见 `resilience.ts` 缺省 |
| `LLM_FALLBACK_MODELS` **@deprecated** | 旧名，兼容读取；等价 `HARNESS_RESILIENCE_FALLBACK_MODELS`（同族旧名 `HARNESS_FALLBACK_MODELS` 亦兼容） | 无 |
| `LLM_TOKENIZER` | 设为 `tiktoken` 时按 `model-tokenizer.json` 映射加载真实 tokenizer（否则启发式估算） | 关闭 |

> `HARNESS_RESILIENCE_FALLBACK_MODELS` / `HARNESS_RESILIENCE_MAX_RETRIES` / `HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS` 的**请求体优先级高于环境变量**（单次请求可覆盖）。旧 `LLM_*` 名保留兼容，新部署请统一使用 `HARNESS_RESILIENCE_*`。**迁移提示**：`*_FALLBACK_MODELS` 标准格式为 JSON 数组（如 `["gpt-4o-mini","claude-3-5-haiku"]`）；逗号分隔（CSV）写法**已废弃**——仅为存量配置兼容解析并触发告警，请改用 JSON 数组。

## 应用专属变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `CLAUDE_DESIGN_PORT` | 体验设计工坊（design）启动 `claude-design` 画板服务的端口 | 由 CLI 决定 |
| `CLAUDE_DS_PORT` | design 启动 `claude-design-system` 服务的端口 | 由 CLI 决定 |

> 这两项属于 **design 应用**的领域配置，平台层不感知；其他应用请在自己的 `server.healthCheck` / 配置中自持同类变量。
>
> 仅评测内部使用：`LLM_TIER_B_BUDGET`（Tier B 评测预算）、`OPENAI_API_AUTH_TOKEN`（测试桩），正常部署无需设置。

## 数据源

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PGUSER` / `PGHOST` / `PGDATABASE` / `PGPASSWORD` / `PGPORT` | 分析库连接（缺表自动建表写示例数据） | 本机 `ginkgo_analytics` 库 |
| 动态 DB 源 | `dbType` 四选：postgres / mysql / sqlite / clickhouse，页面「设置 → 数据源」配置，全部只读双保险 | — |
| GitLab MCP Endpoint / Token | 页面「设置」中配置，存于浏览器 localStorage | `http://127.0.0.1:5002/mcp` |

禅道数据源依赖本机已登录的 `zentao` CLI（`zentao mcp --read-only`），无需额外配置。

## 部署鉴权

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GINKGO_API_AUTH_TOKEN` | 部署模式 API 鉴权令牌；配置后所有 `/api/*` 须携带 `Authorization: Bearer <token>` | 无 |

## 应用安装与可复现

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GINKGO_ALLOW_APP_INSTALL` | 允许从 UI/API 安装应用（会执行包内代码，高危） | 关闭 |
| `GINKGO_APP_INSTALL_TOKEN` | 安装接口的独立令牌（配合上一条使用） | 无 |
| `GINKGO_APP_INSTALL_FROZEN` | 设为 `1` 时：本次解析出的依赖版本与该应用 per-app 解析索引（`plugins/apps/<enc>/.resolved.json`）记录不一致就**拒绝安装**（可复现/审计场景） | 关闭 |

安装会把**实际装下的版本**（含 integrity 与供给来源 runtime/registry）记录在
`<存储根>/plugins/apps/<enc>/.resolved.json`（每应用一份，位于该应用的 per-app 私有树内）——平台刻意
不生成 npm lock，这份索引是"这个应用到底装了什么"的唯一答案，也是漂移检测与冻结安装的依据。
清除它即可允许下一次安装按最新解析结果落地。

## 存储根

平台的数据（会话、看板、上传文件、工作区沙箱）与配置（数据源、MCP、应用清单等）统一落在一个**存储根**下，按 `config/`、`data/`、`plugins/`、`logs/`、`secrets/` 分类。

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GINKGO_HOME` | 存储根绝对路径（**显式指定才搬家**） | 见下方解析顺序 |
| `GINKGO_DATA_DIR` | 旧变量名，等价于 `GINKGO_HOME`（同时设置时 `GINKGO_HOME` 优先） | 无 |
| `GINKGO_LOCAL_STORAGE` | 设为 `1` 时**显式**把存储根放在当前目录（仓库内开发 / 自托管） | 关闭 |

解析顺序（0.3.0 起：**不再根据目录内容猜测**）：

1. `GINKGO_HOME` / `GINKGO_DATA_DIR` 显式配置 → 使用该路径；
2. `GINKGO_LOCAL_STORAGE=1` → 当前目录（仓库内 `pnpm dev` / `pnpm start` 会自动注入该值，CLI 可用 `--local`）；
3. 其余一律 `~/.ginkgo`（Windows 回退 `%USERPROFILE%\.ginkgo`）。

> **0.3.0 破坏性变更**：旧版本在"当前目录已有 `./data` 或 `./config`"时会隐式沿用当前目录，导致
> `ginkgo start`（用 `~/.ginkgo`）与直接 `next start`（用 cwd）出现**两个存储根**。现在是否落在 cwd
> 必须显式声明；检测到旧布局时启动日志会给出迁移提示（见下）。

### 秘密存储（`secrets/`）

数据源连接串、MCP 令牌等敏感字段**不写 `config/`**，而是落在 `<存储根>/secrets/<分组>/<id>.json`：

- `config/datasources.json` 只保留 `secretRef`（如 `datasources/psql`），配置可安全备份/贴进 issue；
- `config/mcp-servers.json` 不含 `headers`（令牌在 `secrets/mcp/<id>.json`）；
- 目录 `0700`、文件 `0600`（Windows 无 POSIX 位时尽力而为）；`.env` 若权限过宽，CLI 启动时会自动收紧为 `0600` 并告警；
- 升级后首次启动会**一次性迁移**历史内联口令进 `secrets/`（幂等，日志会提示迁移条数）。

::: warning 迁移既有数据
平台**不会自动迁移**。设置 `GINKGO_HOME` 后若本地仍有 `./data`/`./config`，启动日志会告警，并提供迁移助手：

```bash
GINKGO_HOME=~/.ginkgo pnpm storage:migrate --dry-run   # 先看会做什么
GINKGO_HOME=~/.ginkgo pnpm storage:migrate             # 复制并校验
```

它只**复制**、不覆盖、不删除源目录；确认数据完整后由人手动删除旧目录。
:::

`GINKGO_RESOLVED_HOME` 由平台在启动期自动注入（能力包与应用包据此对齐同一存储根），一般**不需要手动设置**。

## 用环境变量文件维护（CLI 启动形态）

`@ginkgolab/cli` 拉起的是 Next.js standalone 运行时，其 `server.js` **不会**加载 `.env`；
启动器会在 fork 前自行读取并注入，因此配置文件放在**存储根**下即可长期生效：

| 位置 | 说明 |
| --- | --- |
| `<存储根>/.env`（默认 `~/.ginkgo/.env`） | 默认加载的文件，随 `--home` / `GINKGO_HOME` 变化 |
| `GINKGO_ENV_FILE` | 指定其他文件路径 |
| `ginkgo start --env <path>` | 命令行显式指定（优先级最高） |

```bash
# 查看当前路径、已加载的变量名与可复制模板
ginkgo config

# 写入并长期生效（示例：开启应用安装）
echo 'GINKGO_ALLOW_APP_INSTALL=1' >> ~/.ginkgo/.env
ginkgo
```

语法为 dotenv 常用子集：`KEY=VALUE`、`export KEY=VALUE`、`#` 注释、单/双引号包裹的值；
行尾 `#` **不**视为注释（令牌含 `#` 时不会被截断）。

::: tip 优先级
**shell 中显式设置的同名环境变量优先**，文件只补空缺（与 Next.js / dotenv 的约定一致）。
因此临时覆盖可 `GINKGO_ALLOW_APP_INSTALL=0 ginkgo`，无需修改文件。
:::

修改文件后需**重启服务**才会生效（环境变量在进程启动时读取）。

## 应用安装（高危能力）

应用安装会从 registry 取包落地并 `import()` 第三方代码——等同于在主机上执行任意代码，因此**默认关闭**。

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GINKGO_ALLOW_APP_INSTALL` | 设为 `1` 才开启 `POST /api/apps/install`；未开启时该接口返回 403 | 关闭 |
| `GINKGO_APP_INSTALL_TOKEN` | 安装接口的独立令牌，请求须带 `x-ginkgo-install-token` 头 | 无 |
| `GINKGO_ALLOW_LOCAL_APP_PACKAGE` | 设为 `1` 才允许从本地 tarball（`file:` / 绝对路径 `.tgz`）安装 | 关闭 |

::: warning 共享/公网环境必读
`GINKGO_API_AUTH_TOKEN` **默认不配置**（本地单机形态全部放行），而安装接口的爆炸半径远高于其它写接口。部署到共享环境时请务必同时设置 `GINKGO_ALLOW_APP_INSTALL=1` + `GINKGO_APP_INSTALL_TOKEN`。
:::

即便开启安装，仍有三道内建约束：包名必须是 `@scope/name[@semver]` 形态（拒绝路径穿越与裸包名）；内置应用 id 不可被动态包覆盖；声明了 `permissions` 的包必须在 UI 中确认权限后才会启用（未映射的工具一律不挂载）。

## 本地开发链接（dev-link，高危能力）

`ginkgo dev` / `ginkgo link` 允许平台直接加载**外仓应用目录的构建产物**——等同于在本机执行任意本地代码，只在显式开启时生效；普通 `ginkgo` / `ginkgo start` 完全忽略本地链接。

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GINKGO_DEV_APPS` | 由 `ginkgo dev` 自动注入（设为 `1` 才读取链接配置并加载外仓应用）；手工 `next start` 时一般不需要自行设置 | 关闭 |
| `GINKGO_DEV_APP_PATHS` | 由 `ginkgo dev <目录>` 自动注入的临时链接（JSON 字符串数组）；显式设置（含空数组）时忽略 `config/dev-apps.json` 持久链接 | 无 |

持久链接保存在 `<存储根>/config/dev-apps.json`（`ginkgo link/unlink/links` 管理）。链接应用的启停/卸载/安装由 CLI 管理，平台写操作接口会拒绝 dev-link 中的应用。
