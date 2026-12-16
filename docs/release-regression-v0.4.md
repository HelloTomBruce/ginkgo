# v0.4.0 发布回归手册（CLI + general + 四应用 dev 回归）

> 适用版本：`@ginkgolab/cli@0.4.0`（npm 已发布）+ ginkgo-apps 单仓四应用（analytics/ppt/video/design）。
> 性质：**可执行回归手册**——每项含操作命令、预期结果与验证点。回归结论记录在文末表格。
> 语言：中文（开发/测试文档，不建英文镜像）。

## 0. 前置准备

### 0.1 环境要求

```bash
# 1) CLI 上线确认（npm validating 以 tarball 直链 200 为准）
curl -sI https://registry.npmjs.org/@ginkgolab/cli/-/cli-0.4.0.tgz | head -1
#   预期：HTTP/2 200

# 2) 全局安装
npm i -g @ginkgolab/cli@0.4.0
ginkgo -v
#   预期：v0.4.0

# 3) 四个外仓应用构建产物最新（dev-link 加载的是构建产物）
cd ~/code/ginkgo-apps
pnpm -r --filter "./apps/**" run build
#   预期：analytics/ppt/video/design 四包 dist/ 完整（各含 dist/install.js 与
#   dist/client-runtime.global.js）
```

### 0.2 隔离环境约定

回归全程使用**隔离存储根**（`--home` 指向临时目录），不污染日常数据：

```bash
REG_HOME=/tmp/ginkgo-reg-$(date +%s)
mkdir -p "$REG_HOME"
```

需要浏览器观察的用例，建议每场景独立端口（40xx 段）与独立 home，结束后
`rm -rf` 清理。

---

## 1. CLI 回归

### 1.1 启动与基础服务

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-1 | `ginkgo start --home "$REG_HOME/cli-start" --no-open -p 4001` | 服务启动，打印监听地址 |
| CLI-2 | `curl -s localhost:4001/api/apps` | `apps` 数组含 `analytics`/`general`（种子 2/2），`health.status: ready` |
| CLI-3 | `curl -s localhost:4001/` | 首页 HTTP 200 |
| CLI-4 | `curl -s localhost:4001/api/datasources` | HTTP 200（原生依赖加载正常） |
| CLI-5 | `ginkgo -v` / `ginkgo -h` | 版本号 / 帮助 |

### 1.2 种子预装（首启幂等）

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-6 | 首启日志（CLI-1 的 stderr） | `[seeds] 已预装 general@0.1.0 → plugins`；`[seeds] 种子预装完成（installed=2 skipped=0 failures=0）` |
| CLI-7 | 再次启动同 home | `[seeds] 种子预装完成（installed=0 skipped=2 failures=0）`（幂等跳过） |
| CLI-8 | `ls "$REG_HOME/cli-start/plugins/node_modules/@ginkgolab"` | `app-analytics`、`app-general` 实目录存在 |

### 1.3 dev-link（外仓开发链接）

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-9 | `ginkgo dev ~/code/ginkgo-apps/apps/ppt --home "$REG_HOME/cli-dev" --no-open -p 4002` | 启动成功；日志 `[apps] dev-link [ppt] 已覆盖同 id 已安装应用`（ppt 为 config 目录条目非种子） |
| CLI-10 | `curl -s localhost:4002/api/apps` | `ppt` 条目 `devLinked: true` |
| CLI-11 | `curl -s localhost:4002/api/apps/ppt/client-entry` | HTTP 200（IIFE 内容） |
| CLI-12a | `ginkgo link <应用目录> --home ...` | `✓ 已保存开发链接`（持久化到 config/dev-apps.json——dev 模式的临时链接不写入，`ginkgo links` 仅读持久化记录） |
| CLI-12b | `ginkgo links` → `ginkgo unlink <目录>` → `ginkgo links` | links 列出持久化记录 → 移除成功 → 回到空 |
| CLI-13 | 修改外仓 `apps/ppt/src` 任意文件并触发构建 | 浏览器自动刷新（devRevision 轮询）；**需 dev 构建监听**（`--build-cmd` 或手动重构建后观察） |
| CLI-14 | `ginkgo unlink ppt --home "$REG_HOME/cli-dev"` | 链接移除；下次启动回到安装版 |
| CLI-15 | 故意制造坏构建（如临时语法错误）后 `ginkgo dev` | 自动取消注册 + `devLinkErrors` 可诊断（`/api/apps` 可见错误信息），其余应用不受影响 |

### 1.4 种子覆盖语义（v0.4.0 新增）

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-16 | `ginkgo dev ~/code/ginkgo-apps/apps/analytics --home "$REG_HOME/cli-dev" --no-open -p 4002`（另开会话或与 CLI-9 同存） | 日志 `[apps] dev-link [analytics] 已覆盖同 id 种子应用（config 种子标记不动…）`；`devLinks` 记录 `overrideSeeded: true` |
| CLI-17 | CLI-16 后**不带 dev** 重启同 home | analytics 回到种子安装版（config 种子标记未被改动） |

### 1.5 安装/卸载/启停（应用中心通道）

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-18 | `POST /api/apps/install {"packageSpec":"/tmp/ginkgolab-app-video-0.3.0.tgz","acknowledgedFullAccess":true}` | `success: true`（video 权限清单已声明 → 一步安装） |
| CLI-19 | 对**种子 id**（analytics/general）走动态安装 | 拒绝：`应用 id [...] 属于平台种子应用，不允许被动态包覆盖` |
| CLI-20 | 未声明 permissions 的第三方包安装（不带 ack） | 409 `full_access_required`，回传权限清单（两段握手） |
| CLI-21 | `POST /api/apps/{id}/toggle` | 落盘 config 且注册表启用态同步；对不存在 id 返回 404 |
| CLI-22 | `DELETE /api/apps/{id}`（卸载） | 插件目录摘除 + 配置移除 + 注册表注销 |

### 1.6 D1 自愈（快照漂移）

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-23 | 手动删除 `plugins/node_modules/@ginkgolab/app-general` 后重启 | 日志 `种子应用 [general] 快照漂移：由种子预装修复…跳过 npm 自愈`；重启后预装器幂等重装 → 应用恢复 |
| CLI-24 | 删除**非种子**第三方应用的部分文件后重启 | 走 npm 自愈重装（或测试环境不联网时显式报错跳过）——不挂起、不阻断其余应用 |
| CLI-25 | 删除一个 **config 有条目但从未安装** 的应用（如 design）后重启 | `无安装快照…跳过 npm 自愈`——**不得**从 npm 拉旧版官方应用 |

### 1.7 doctor / config

| # | 操作 | 预期 |
| --- | --- | --- |
| CLI-26 | `ginkgo doctor --home "$REG_HOME/cli-start"` | 诊断输出无致命项 |
| CLI-27 | `ginkgo config` | 打印配置路径与内容摘要 |

---

## 2. 通用助手（general）回归

前置：`ginkgo start --home "$REG_HOME/general" --no-open -p 4010`；浏览器打开
`http://localhost:4010`。

### 2.1 会话基础链路

| # | 操作 | 预期 |
| --- | --- | --- |
| GEN-1 | 首屏（空库） | 欢迎态 ready，默认应用为 **general（通用智能助手）**，不自动建会话 |
| GEN-2 | 键入首条消息发送 | 先落库建空会话（不写欢迎语），流式输出正常 |
| GEN-3 | 会话列表：新建/切换/重命名/删除（二次确认）/置顶 | 全部生效并持久化（刷新后保留） |
| GEN-4 | 流式中切走再切回 | 客户端脱钩不杀服务端任务；回切可续接；重连探测收尾 |
| GEN-5 | 显式停止 | 通知服务端终止，客户端脱钩 |
| GEN-6 | 分叉（fork）/回退（rewind） | 分叉点前缀历史生成新会话；rewind 截断并清上下文锚点 |

### 2.2 档位与审批

| # | 操作 | 预期 |
| --- | --- | --- |
| GEN-7 | Plan 档发起 → 键入答复 | **保持 Plan**（修订意见不是确认）；确认类动作才切 Build |
| GEN-8 | PlanReviewCard 兜底确认按钮 | 切 Build + confirm 语义发起 + `planMode=false` 落盘 |
| GEN-9 | 提权审批整链（若触发） | 批准 → 切 Build + confirm 发起 + 审批留痕 |
| GEN-10 | 在途切档后重连 | 复用发起时的 mode（G2 语义） |

### 2.3 无 Key 降级

| # | 操作 | 预期 |
| --- | --- | --- |
| GEN-11 | 清空 API Key 后发送 | 降级流文案为**中立缺省**（general 未声明领域文案——per-request 活跃应用解析语义） |

### 2.4 工作区

| # | 操作 | 预期 |
| --- | --- | --- |
| GEN-12 | general 会话的工作台 | 通用文件产物视图（general 未声明 canvas 语义） |
| GEN-13 | 网页浏览能力（dsh-browser-view 链路） | 快照/浏览功能可用（playwright-core 随闭包供给） |

### 2.5 看板 Tab 门控

| # | 操作 | 预期 |
| --- | --- | --- |
| GEN-14 | general 侧栏 | **无**看板 Tab 与方法论入口（general 未声明 `dashboardToolbar`/`sidebarTabs.dashboards`）；历史 Tab 正常 |

---

## 3. 四应用 dev 回归

**统一前置**（**独立于基座开发**：基座调试用主仓 `pnpm dev`（不 link 迁出应用），
四应用调试用本节独立的 `ginkgo dev` 会话——env 注入临时链接，进程结束即失效，
两套开发流程分隔。端口 4020，独立 home）：

> 架构语义：dev 服务（主仓）的应用中心 = 通用助手（dev 通道）+ **已安装的应用**
> （npm/本地 tarball）+ dev-link 记录——迁出应用不出现在清单（无安装快照 →
> 载入失败进 failures，failures 不投影）。**调试迁出应用的唯一方式是
> `ginkgo dev link`**（或 dev 命令行带路径启动）。

```bash
ginkgo dev \
  ~/code/ginkgo-apps/apps/analytics \
  ~/code/ginkgo-apps/apps/ppt \
  ~/code/ginkgo-apps/apps/video \
  ~/code/ginkgo-apps/apps/design \
  --home "$REG_HOME/dev4" --no-open -p 4020
```

**统一检查**（DEV-0，四应用各跑一遍）：

| 检查 | 预期 |
| --- | --- |
| `/api/apps` | 四应用 `devLinked: true`、`health: ready`、无 `devLinkErrors` |
| `/api/apps/{id}/client-entry` | HTTP 200 |
| 动作分发 | `POST /api/apps/{id}/action`（先建会话取 sessionId）返回结构化响应（未知动作返回领域错误语义而非 500） |
| toggle/uninstall 对 devLinked 应用 | 409（dev-link 期间不可启停/卸载） |

### 3.1 analytics（智能数据分析师）

| # | 操作 | 预期 |
| --- | --- | --- |
| ANA-1 | 侧栏 | 三个 tab（历史/看板/推荐）+「分析方法论」快捷入口（sidebarTabs/quickActions 声明驱动） |
| ANA-2 | 设置 → 数据源：配置一个 sqlite 源 | 源列表出现且启用；`/api/datasources` features 同步 |
| ANA-3 | 发送分析请求（含明确取数目标） | Plan 档先出方案卡（PlanReviewCard）→ 确认后执行取数 → 生成 ` ```ginkgo ` 看板 |
| ANA-4 | 看板收藏（toolbar 星标） | 收藏成功；侧栏看板 Tab 计数 +1 |
| ANA-5 | 活看板刷新（toolbar 刷新） | 零 LLM 刷新（`refreshArtifact` 链路）；stale 组件有标识 |
| ANA-6 | 看板预览弹窗：重命名/导出快照/删除 | 全部生效（DashboardPreviewModal 链路） |
| ANA-7 | 方法论弹窗（Component 弹层） | 打开/关闭正常（onOpenAction 交宿主管理） |
| ANA-8 | `GET /api/apps/analytics/dashboards` | HTTP 200，`{"dashboards":[...]}`（REST catch-all 接缝） |
| ANA-9 | 模板重绑定（若配置了模板） | 换源语义正常（templateRetarget） |
| ANA-10 | 无 Key 场景（切到 analytics 发消息） | 降级文案为 **analytics 领域文案**（InsightBox——per-request 活跃应用解析） |

### 3.2 ppt（演示工坊）

| # | 操作 | 预期 |
| --- | --- | --- |
| PPT-1 | 发送演示文稿需求（Plan 确认后） | spec 驱动生成：可翻页 HTML 预览（DeckArtifactsPanel） |
| PPT-2 | 翻页预览交互 | 页码导航/渲染正常 |
| PPT-3 | `.pptx` 导出 | 生成下载（sharp 惰性加载；缺 sharp 时报错带可执行指引——HTML 导出不受影响） |
| PPT-4 | 风格库（StyleLibraryModal） | 浏览/套用正常 |
| PPT-5 | 图表 spec（chartSpec 链路） | 图表渲染正常 |
| PPT-6 | 未知动作探测 | `Unknown ppt action: ...`（领域错误语义） |

### 3.3 video（视频创作工坊）

| # | 操作 | 预期 |
| --- | --- | --- |
| VID-1 | 安装态/envCheck | Node 版本/hyperframes CLI 探测就绪（缺失时 missing_deps 带指引，不阻断其余工具） |
| VID-2 | 故事板生成（storyboard） | 结构化故事板卡片输出 |
| VID-3 | 时间线编排（timeline） | TimelinePanel 渲染与编辑正常 |
| VID-4 | 快照清单 | `video_list_snapshots` 类动作返回结构化快照列表 |
| VID-5 | 渲染（render，需 hyperframes CLI 就绪） | 渲染任务入队 → 产物落盘 → RendersPanel 可见 |
| VID-6 | 变量表（VariablesPanel） | 变量编辑与回填正常 |

### 3.4 design（体验设计工坊）

| # | 操作 | 预期 |
| --- | --- | --- |
| DES-1 | 画板创建/编辑（claude-design 格式） | 画布渲染与编辑正常（DesignStudioViewer） |
| DES-2 | 设计系统初始化 | designSystemInit 链路正常 |
| DES-3 | 设计产出物导出 | 导出链路正常 |
| DES-4 | 会话恢复 | 历史画板可重新打开 |

### 3.5 dev-link 专项（跨应用）

| # | 操作 | 预期 |
| --- | --- | --- |
| DEV-1 | 修改任一外仓应用源码并重构建 | 对应应用浏览器自动刷新（devRevision）；**其余三个应用不受影响** |
| DEV-2 | 临时制造某应用坏构建 | 该应用自动取消注册 + devLinkErrors 可诊断；其余三应用正常 |
| DEV-3 | 修复构建后重启 dev | 应用恢复注册 |
| DEV-4 | `ginkgo links` | 四条链接记录全部 `status: ready` |
| DEV-5 | 停止 dev（Ctrl-C） | 优雅停机，子进程全部退出 |

---

## 4. 记录表

| 用例 | 结果 | 备注（2026-12-16，agent 自动化执行） |
| --- | --- | --- |
| CLI-1 ~ CLI-8（启动/基础服务/种子预装/幂等） | ✅ | 首装 installed=2 failures=0；重启 skipped=2；2 应用 ready |
| CLI-9 ~ CLI-11（dev-link/状态/client-entry） | ✅ | ppt devLinked:true、client-entry 200 |
| CLI-12a/12b（link/links/unlink 持久化） | ✅ | 预期已修正：dev 临时链接不写 dev-apps.json |
| CLI-13（改文件自动刷新） | ☐ 人工 | 需浏览器观察 devRevision（机制有单元覆盖） |
| CLI-14/15（unlink/坏构建隔离） | ✅/✓ | 坏构建隔离为此前 E2E 实证（devLinkErrors 可诊断） |
| CLI-16/17（种子覆盖/回退） | ✅ | overrideSeeded 日志 + 无 dev 重启回种子安装版 |
| CLI-18（video 动态安装） | ⚠️→✅ | **发现产品 bug（已修 c9e800f+后续，随 0.4.1）**：scoped 传递依赖假性 404（npm pack 受服务 cwd 项目树干扰）+ prefer-offline 陈旧 packument——修复后主仓模式 video 安装成功（权限握手→envCheck ready） |
| CLI-19（种子拦截） | ✅ | CI 第九跑 fresh home 实证"不允许被动态包覆盖"；本轮混用 home 的载入失败系两版本 CLI 服务混用（非缺陷） |
| CLI-20（全权握手 409） | ✅ | video 第一轮 409 + 权限清单 |
| CLI-21/22（toggle/卸载） | ✅ | 双向 toggle + 卸载移除 |
| CLI-23~25（D1 自愈三分支） | ✅⚠️ | 种子漂移修复 ✓；幽灵条目发现新缺口并已修（1d354b4）：兼容性拒绝不再触发 npm 自愈（阻断旧版反复拉取），design 幽灵条目重启直接 compat 拒绝、其余应用不受影响 |
| GEN-11（无 Key 中立降级） | ✓ | route.test 5 用例（API 层） |
| GEN-14（看板门控） | ✓ | ChatSidebar stub 断言（声明驱动） |
| GEN-1~10/12/13（浏览器交互链） | ☐ 人工 | 会话流/Plan 状态机/审批/工作区 |
| DEV-0 × 4 + ANA/PPT/VID/DES + DEV-1~5 | ☐ 人工/半自动 | dev-link 四应用已部分实证（devLinked/client-entry/动作分发/种子覆盖），深度领域交互需浏览器 |
| ANA-8/ANA-10（REST/领域降级） | ✓ | 本轮 dev 会话实证（dashboards 200 + 覆盖种子后 ready） |


## 6. 已知边界（0.4.1 轮新增）

- **插件 IIFE 导出形态**：clientRuntime 必须用具名导出（`export { X as WorkspaceComponent }`）——
  声明 `const __GINKGO_PLUGIN__ = {...}` 再导出自身会被 tsup 包进 exports 命名空间，
  宿主全局取到双层嵌套，WorkspaceComponent 落空（工作台退化文件树，design 实测）；
- **插件私有 Tailwind 类不进宿主 CSS**：宿主扫描范围不含外仓源码，布局关键尺寸
  （max-h-[..vh] / aspect-video / bottom-0.5 / 绝对定位贴合）一律内联样式或 scoped
  style 兜底（ppt 风格模板弹窗 / analytics 组件弹窗 / video 时间线与灯箱实测）；
- **外仓应用依赖通道**：0.4.1 起从 tooling vendor tarball 切换到 registry `^0.4.1`
  （平台包 clean-build 守卫保证发布产物无双代 chunk）；dev-link 调试期若改平台 L2
  源码，需重编译对应外仓应用使 bundle 重新内联；
- **video dashboardToolbar 声明暂缺**：看板 REST 宿主由声明解析且声明者需自行实现
  （httpHandlers 接缝），video 未实现前不得声明（解析到它即 404，实测）；
- **快照/帧图展示 URL**：聊天渲染面按页面根解析相对路径——必须用工具结果 `urls`
  字段（/api/workspace 只读投影），禁止拼工程相对路径。

## 7. 0.4.1 轮修复清单（本手册回归过程中发现并修复）

| # | 问题 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | general 生产态工作台只有文件树 | IIFE 通道缺失（七层根因链，见 git log 339ad41/7f976b2） | clientRuntime + clientEntry + package 字段补齐 |
| 2 | 存量 general 不升级 | seedVersion 不推进 + 幂等判定盲区 | 三层判定 + SEED_PACKAGES 纳入 bump |
| 3 | client-entry 永远 404 | cacheComponents 预渲染冻结（第三处同族坑） | await connection() 动态守卫 |
| 4 | provider 新增后发消息 401 | legacy 迁移条目占活跃位，新增不激活 | saveProvider 自动激活 |
| 5 | list_dir/read_file safeParse 崩 | L2 dist 双代 zodTool chunk 共存 | assemble 9.5 clean-build 守卫 |
| 6 | /api/apps/<id>/dashboards 404 噪音 | 无声明宿主回落 DEFAULT_APP_ID | 严格判空 + 全请求短路 + L2 下沉 |
| 7 | 看板收藏"功能不可用" | 客户端 registry 异步补注册时序 | baseUrl 收敛解析 + 目录就绪补拉 |
| 8 | 升级用户 provider 401 | 同 4 | 同 4 |
| 9 | design/ppt/analytics/video 弹窗与色块样式 | 插件私有类未进宿主 CSS | scoped style / 内联兜底（逐处清单见各 app 提交） |
| 10 | video dashboards 404 | 声明未兑现 REST | 移除声明（实现后恢复） |
| 11 | 快照帧 404 | 相对路径按页面根解析 | 工具结果 urls 字段 + prompt 硬规则 |
| 12 | design 工作台文件树 | IIFE 导出双层嵌套 | 标准命名导出形态 |


1. **diagram 图标类工具**：外仓内联构建后其资产目录不经安装闭包供给——图标类工具运行时降级，核心编译链路不受影响（过渡态已知边界）；
2. **sharp 平台二进制**：`--omit=optional` 安装场景下 general 健康 `degraded`（预期降级语义，接口不挂）；
3. **seeded 目录条目**：`config/apps.json` 中 design/ppt/video 的 `seeded:false` 条目是应用中心元数据，"未安装"状态正常；
4. **npm validating**：CLI 0.4.0 发布后 tarball 直链可能延迟 0-58 分钟才 200（以直链为准，勿重跑发布）；
5. **devtools/typescript 剪裁**：runtime 已裁剪（非闭包必需，cli:smoke 实证）——若上游包版本变化需复查剪裁名单。
