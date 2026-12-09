# app-video（视频创作工坊 · HyperFrames）实现规划

> 状态：规划评审稿 v2 · 2026-12-07（合入方案卡与风格帧先行设计）
> 关联文档：[应用接入规范](./app-integration-guide.md)（§4.11 安装形态 / §4.8 生命周期 / §4.9 权限模型）、[平台生态路线图](./platform-ecosystem-roadmap.md)
> 模板参照：`packages/apps/app-ppt`（npm 安装形态首个样本）、`packages/apps/app-design`（CLI 桥接 + 健康探测）

---

## 1. 背景与定位

HyperFrames 是 HeyGen 开源（Apache-2.0）的 HTML→视频引擎：以普通网页（HTML/CSS/JS + GSAP）为源格式，渲染器逐帧 seek 暂停时间线合成 MP4，渲染结果确定性可复现；同一份工程又可在其桌面应用中继续编辑。

**app-video 的定位**：把 HyperFrames 作为运行时 CLI 依赖引入 Ginkgo 平台，成为一个对话驱动的视频创作应用——用户用自然语言描述视频需求，智能体按 HyperFrames 工程契约在会话沙箱内搭建工程、生成场景、多级预览确认后渲染 MP4 交付。

**核心价值**：
- 视频工程的源格式是 HTML——正是智能体最擅长生成与修改的形态；
- 确定性 seek 渲染 + `check` lint + `snapshot` 逐帧自查，天然适合「生成→校验→修复」循环；
- 变量化工程（`data-var-text` / `var(--id)`）使成片可被用户继续改稿，不是一次性黑盒。

## 2. 形态决策：npm 安装形态（对齐 app-ppt）

| 决策点 | 结论 | 依据 |
| --- | --- | --- |
| 分发形态 | **npm 安装形态**（`@ginkgolab/app-video`），不做内置注册 | 用户拍板；对齐 app-ppt 先例：根出口安装定义 + 工具装配自带，无宿主 runtimeServers 分支 |
| 工作台组件 | **保留**，经 `clientEntry` IIFE 通道送达 | app-ppt 的 `PptWorkspace` 即此通道；加载失败回落宿主 `FilesWorkbenchPanel` 通用文件工作台 |
| 交互模式 | `defaultInteractionMode: "plan"` | 对齐 HyperFrames 自身工作流（故事线 → 挑选 → SPEC）；复用 `planConfirm` 语义 |
| CLI 执行 | 沙箱 bash（轻量命令）+ 应用自有工具（重活后台化） | 沙箱五件套不自研；render 分钟级耗时需绕开 bash 超时上限 |
| 注册方式 | `config/apps.json` 声明 `{ id: "video", package: "@ginkgolab/app-video" }` | 非 builtin 条目，bootstrap 经 plugins 目录 `resolve(裸包名)` 加载 |

## 3. 依赖栈全景（HyperFrames 底层依赖）

**CLI 本体**：`hyperframes@0.10.18`（安全下限 `0.10.17`，Apache-2.0）。

| 层 | 依赖 | 提供方 | 探测/兜底 |
| --- | --- | --- | --- |
| L0 运行时 | **Node.js ≥ 22.19.0**（engines 硬门槛） | 系统 | healthCheck 首项探测 |
| L1 CLI 纯 JS 依赖 | `esbuild` / `postcss` + `css-tree` / `acorn`（lint 静态分析）/ `fontkit`（字体度量）/ `hono` + `@hono/node-server`（preview 服务）/ `undici` / `giget`（模板）/ `yauzl` + `adm-zip` / `citty` / `open` | npm 随包安装 | 无需管理 |
| L2 渲染浏览器 | `puppeteer-core`（CDP 逐帧 seek）+ `@puppeteer/browsers`（自动下载 Chrome for Testing，可复用本机 Chrome） | CLI 自管 | degraded 探测 |
| L3 视频编码 | **ffmpeg（不在 npm 依赖内）**：获取顺序 = PATH → `@ffmpeg-installer` → 静态构建 `ffmpeg.tar.xz` 下载 | 系统/CLI 兜底 | degraded 探测 |
| L4 图像处理（可选） | `sharp`（optionalDependencies，预编译原生二进制） | npm | 安装期决定 |
| L5 网络资源 | 首跑 CLI 本体下载；Chrome 首跑下载；Google Fonts 补权重（缓存 `~/.cache/hyperframes/fonts`）；giget 模板；registry 组件块（`hyperframes add`） | 网络 | degraded 探测 |

**三个关键事实**：
1. Node 门槛（≥22.19）**高于**平台 engines（`>=22.13`）——按平台声明合法的环境可能跑不起来 CLI，须由环境校验拦截并提示，不改平台全局 engines；
2. npx 缓存可能存在低于安全下限的旧版本（实测本机缓存有 0.9.87）——cliBridge 必须用带下限的 spec pin；
3. 官方提供 `dist/docker/Dockerfile.render` 云端渲染容器路径，为将来服务器侧无显示渲染预留官方方案。

## 4. 总体架构

```text
┌─ 安装链路 ─────────────────────────────────────────────────────┐
│ 应用中心 / config/apps.json                                      │
│   → resolve(裸包名) 加载根出口 install.js                        │
│   → 权限两段握手（409 → 用户确认 acknowledgedPermissions）        │
│   → 【新增】底座执行 server.checkEnvironment（超时守卫，非阻断）    │
│   → 安装面板渲染环境校验矩阵 → onInstall（目录准备）→ 注册启用      │
└────────────────────────────────────────────────────────────────┘
┌─ 运行链路 ─────────────────────────────────────────────────────┐
│ 用户提问 → /api/analyze（appId=video）                           │
│   ├─ buildSystemPrompt：渲染契约 + 预览阶梯流程 + 能力宣称        │
│   ├─ getTools：沙箱五件套（permissionForMode 档位）               │
│   │            + 自有工具（video_check / video_snapshot_strip /   │
│   │              video_render / video_preview_link / video_timeline）│
│   ├─ deliverable：finish 语义 + 证据标记                         │
│   └─ dispatchAction：工作台交互指令网关                           │
│ 沙箱 workspace：{appId}/{sessionId}/ 下搭建 hyperframes 工程      │
│ 产物：renders/*.mp4 → listArtifacts → 工作台播放 / 下载           │
│ 浏览器：clientEntry IIFE 动态加载 VideoWorkspace（失败回落        │
│         FilesWorkbenchPanel）                                    │
└────────────────────────────────────────────────────────────────┘
```

## 5. SDK 契约扩展（TASK-001）

### 5.1 环境校验契约（新增）

现状缺口：`lifecycle.onInstall` 只返回 `{success, message}`（粗粒度，失败即阻断）；`server.healthCheck` 结构化但仅运行期列表消费，**安装期不执行**。新增结构化契约，一次实现、两处消费：

```ts
// packages/ginkgo-app-sdk/src/types.ts 新增
export interface EnvCheckItem {
  id: string;                  // "node-version"
  title: string;               // "Node.js 版本"
  status: "ready" | "degraded" | "missing";
  required: boolean;           // missing 时是否建议阻断
  detail?: string;             // "v25.0.0（要求 ≥ 22.19.0）"
  remediationGuide?: string;   // "brew upgrade node"
}

export interface EnvCheckReport {
  status: "ready" | "degraded" | "missing_deps";
  items: EnvCheckItem[];
  /** 底座附着的执行元信息（耗时/截断标记），应用不填 */
  meta?: { durationMs?: number; truncated?: boolean };
}

interface AppServerContract {
  /**
   * 安装期环境校验：应用侧写探测逻辑，底座负责执行时机与守卫。
   * 约定：只做无副作用探测；浅探测（秒级）供安装面板，深探测由
   * healthCheck 在运行期补齐。未实现时底座跳过（旧应用零回归）。
   */
  checkEnvironment?(ctx: AppHealthCheckContext): Promise<EnvCheckReport>;
}
```

**职责边界**（本契约的设计原则）：

| 归属 | 内容 |
| --- | --- |
| 应用侧写 | 探测什么、怎么探、每项 required 与 remediation 文案 |
| 底座执行 | 执行时机（安装/升级/运行期）、超时与输出守卫、结果聚合持久化、UI 提示渲染、「仍然安装」决策权归用户 |

### 5.2 能力词汇表扩充

`KNOWN_APP_CAPABILITIES`（现役 13 项）追加 `"video_render"`。app-video 声明：
`requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "video_render"]`。

## 6. 底座改造（TASK-002）

### 6.1 安装器插入执行点（`src/lib/apps/packageManager.ts`）

```text
① resolve 裸包名加载定义
② 权限握手（409 → 确认）                 （现状）
②.5 【新增】checkEnvironment 存在则执行：
     · 守卫：整体 30s 超时（AbortController + Promise.race），防安装卡死
     · 非阻断：报告随安装响应返回 + 快照写入 config/apps.json（审计留痕）
     · required+missing → 响应标记 envWarning，由前端渲染红色强提示
③ onInstall（目录准备等副作用，职责不变）  （现状）
④ 注册 + 启用 + 权限留痕                  （现状）
```

### 6.2 提示原则

- **非阻断降级**：`degraded` 黄条可继续安装；`missing + required` 红条强提示 +「仍然安装」入口（用户决策权）；
- 安装后运行期由 `healthCheck`（30s 缓存，机制已有）持续复用同一份探测，应用健康徽章持续提示；
- 未实现 `checkEnvironment` 的应用直接跳过——零回归。

### 6.3 安装面板 UI（宿主壳，领域中立）

新增 `EnvCheckMatrix` 组件：消费通用 `EnvCheckItem[]` 数据渲染（绿/黄/红 + detail + remediation 文案），**不含任何应用语义**——满足语义声明化红线。挂载点：应用中心安装确认流程（409 权限清单旁）与安装结果页。

### 6.4 更新重校验

`onUpdate` 流程尾部重跑 `checkEnvironment`（新版本可能抬高要求，如 HyperFrames 升版抬高 Node 门槛），结果同样非阻断提示。

## 7. 应用包设计（TASK-003 / TASK-004）

### 7.1 包结构与发布出口

```text
packages/apps/app-video/
├── package.json          # exports："." (import+default 双条件) / "./manifest" / "./server"
├── tsconfig.json         # 无宿主 paths 穿透
├── tsup.config.ts        # 双产物：dist/install.js（服务端）+ dist/client-runtime.global.js（IIFE）
├── vitest.config.ts
├── scripts/verify-pack.mjs   # 根出口可加载 + getTools/dispatchAction/deliverable 自带断言
└── src/
    ├── index.ts              # 内置形态定义（仓库内开发调试用，发布不依赖）
    ├── install.ts            # 【发布根出口】defineApp：工具装配随定义自带
    ├── manifestMeta.ts       # AppManifest（id/name/permissions/clientEntry/lifecycle）
    ├── clientContract.ts     # 纯数据 client 契约（GET /api/apps 投影安全）
    ├── envCheck.ts           # 5 项环境校验实现（浅探测）
    ├── cliBridge.ts          # npx spawn + 版本 pin + 后台渲染作业注册表
    ├── prompt.ts             # buildVideoSystemPrompt
    ├── deliverable.ts        # AppDeliverableContract
    ├── server/               # tools / artifacts / dispatchAction / health
    └── client/
        ├── VideoWorkspace.tsx    # 工作台（MVP 范围见 §7.7）
        ├── useVideoWorkspace.ts
        └── runtime.ts            # clientEntry 入口：注册 __GINKGO_PLUGIN__
```

### 7.2 manifest 与权限

```ts
export const videoManifest: AppManifest = {
  id: "video",
  name: "视频创作工坊",
  description: "对话式生成 HyperFrames 视频：搭建 HTML 工程、多级预览、渲染 MP4",
  icon: "Clapperboard",
  package: "@ginkgolab/app-video",
  category: "内容创作",
  permissions: ["workspace.write", "shell.execute", "network.outbound"],
  clientEntry: "dist/client-runtime.global.js",
};
```

权限说明：`workspace.write`（工程文件写入）、`shell.execute`（npx CLI 调用）、`network.outbound`（CLI/字体/Chrome 下载）。409 两段握手 UI 现成。

### 7.3 install 定义（根出口）

对齐 app-ppt `install.ts` 约定：

```ts
export const videoInstallPackage: AppPackageDefinition = defineApp({
  manifest: videoManifest,
  client: { ...videoClientData, hasWorkspace: true },   // 纯数据；组件走 clientEntry
  server: {
    buildSystemPrompt: buildVideoSystemPrompt,
    getTools: getVideoTools,          // 沙箱五件套 + 自有工具（随定义自带，无 runtimeServers 分支）
    dispatchAction: dispatchVideoAction,
    healthCheck: checkVideoHealth,    // 委托 envCheck 深探测 → AppHealthCheckResult
    checkEnvironment: checkVideoEnvironment,   // §5.1 新契约
    deliverable: videoDeliverable,
    needsWorkspace: true,
    requiresDataTools: false,
    requiredCapabilities: ["workspace_sandbox", "filesystem", "bash", "video_render"],
  },
});
export default videoInstallPackage;
```

### 7.4 服务端核心

**cliBridge（版本契约单点）**：

```ts
const HYPERFRAMES_SPEC = "hyperframes@^0.10.17";   // 带下限 pin，防命中低于安全线的旧 npx 缓存
spawn("npx", ["--yes", HYPERFRAMES_SPEC, ...args], { cwd: workspaceDir });
```

- 轻量命令（`init` / `check` / `snapshot` / `timeline`）：模型经沙箱 bash 调用（享受现有权限档与黑名单）；
- 重活只走自有工具：服务端直接 spawn，**后台作业注册表**（模块级 `Map<sessionId, RenderJob>`）+ `video_render_status` 轮询——绕开 bash 超时上限；
- `onSessionEnd`：终止该会话未完成的渲染进程与 preview 服务（跨请求复用资源只在此释放，约定见规范 §4.5）。

**自有工具清单**（均带 `mutating` 标记，plan 档编排层硬拦截）：

| 工具 | mutating | 职责 |
| --- | --- | --- |
| `video_check` | false | 封装 `check --json`，结构化回显 violations + Fix 行 |
| `video_timeline` | false | 封装 `timeline --json`（结构预览数据源） |
| `video_snapshot_strip` | true | 批量 `snapshot --at` 出关键帧 PNG 故事板 |
| `video_preview_link` | true | `preview --background` 透出桌面应用编辑链接 |
| `video_render` | true | 后台渲染 MP4（唯一重活出口），返回 jobId |

沙箱五件套经 `createSandboxTools({ sandboxDir, permission: permissionForMode(ctx.mode) })` 装配（plan → readonly / build → full），prompt 段用 `sandboxToolsPromptSection` 与装配同源拼接。

**dispatchAction 网关**（`POST /api/apps/video/action`，宿主薄壳完成白名单 + 会话归属 + 路径归一后转发）：
`video_timeline` / `video_snapshot` / `video_render_status` / `video_preview_link` / `video_list_projects`。

**产物协议**：
- `listArtifacts(ctx)`：扫描沙箱 `renders/*.mp4` → `AppArtifactItem { type: "video", ... }`（含时长/分辨率/大小，ffprobe 探测）；
- `refreshArtifact`：MVP 仅重算元数据（compute-only，平台路由持久化）；重渲染走 dispatchAction `video_render`（build 档），不混入产物刷新语义。

### 7.5 Prompt 设计（`buildVideoSystemPrompt`）

分段构造（plan/build 两态差异化）：

1. **能力宣称段**：按当前环境状态如实宣称（`missing_deps` 时提示先修复，不虚假承诺——能力宣称对齐实际能力，参照数据源 features 下发哲学）；
2. **方案前置段（plan 档专属）**：确认前先输出「方案卡」结构化 DSL（` ```ginkgo ` 围栏）——三条故事线（`StorylineCard`：logline + beat 时长比例条 + 情绪走向 + 节奏标签）与风格板（`StyleBoardCard`：色板 hex + 字体样张 + 动效关键词 + 画框预设名），**形容词在此全部变数字**；挑选是修订意见（保持 Plan），确认按钮是唯一升级 Execute 的路径；
3. **渲染契约段**（HyperFrames 12 条凝练）：
   - 一切可见物是时间线的函数：禁 `Date.now()` / 未播种 `Math.random()` / 网络请求 / timer / `repeat: -1`；
   - 计时元素 = `class="clip"` + `data-start` + `data-duration`（秒，区间 `[start, start+duration)`）；视频长度 = 根 `data-duration`；
   - 每合成一条时间线：`window.__timelines["<id>"] = tl`，**tween 构建完最后注册**；场景文件全在 `<template>`，根样式 `#root`，场景内用 `fromTo` 不用 `from`（防 seek 漂移）；
   - 不 tween `display` / `visibility` / `autoAlpha`（动画子元素）；不与 CSS transform 打架；不 play/seek 媒体；`<audio>` 必须有 `id`；
   - 默认 1920×1080 @ 30fps；内容 90% 安全区、字幕与关键文字 80% 标题安全区；
   - 场景一文件一合成、稳定 `id`、文案/品牌色/可换媒体全部变量化（`data-var-text` / `data-var-src` / `var(--id)`）——保持可编辑。
4. **复用优先段**：动手前先查 registry（~450 个现成块：转场/标题/图表/字幕/3D），不手写已有效果（`hyperframes add`）；
5. **预览阶梯流程段**（见 §9）：plan 确认 → **风格帧先行**（1~2 张静帧 snapshot 定 look，L1b）→ 展开全工程 → `check` 全绿 → **批量 snapshot 出故事板作为二次确认附图** → 用户确认 → render；方案卡确认的色板/字体/画框直接落为工程变量默认值（确认物即工程输入）；
6. **规格段**：形容词变数字（"快速"= 0.3s）、片型路由（launch/explainer/data/vertical/music/3d/character）；
7. **弱网防线段**：非捆绑字体一律 `@font-face` 落 `assets/fonts/`（同时是离线防线与 lint 规则 `font_family_without_font_face`）。

### 7.6 deliverable 契约

`AppDeliverableContract`：finish 语义与证据标记**分阶段**——plan 档 = 「方案卡已输出待确认」，证据标记 `["```ginkgo", "StorylineCard", "StyleBoardCard"]`；build 档 = 「`check` 全绿 + 产物路径回报」，证据标记 `["renders/", ".mp4"]`；拒绝文案与收尾指令按平台契约形态填充。空跑防护不变量由平台兜底。

### 7.7 客户端（clientEntry IIFE 通道）

构建约定（对齐规范 §3.1 / clientEntry 注释）：IIFE + globalName `__GINKGO_PLUGIN__`；`react` / `react/jsx-runtime` 走 `window.__GINKGO_RUNTIME__`；其余依赖内联；宿主经 `GET /api/apps/video/client-entry` 下发。

**VideoWorkspace MVP 范围**：

```text
┌─ 视频工坊 ────────────────────────────────────────┐
│ [工程▾ launch-video]   状态: ● 渲染中 62%   [检查] [渲染] │
├────────────┬───────────────────────────────────────┤
│ Tab: 预览 | 故事板 | 文件 | 成片                          │
│ 【预览】  ▶ MP4 播放器 +「在 HyperFrames 中打开」链接      │
│ 【故事板】 关键帧网格（snapshot PNG），标注时间+场景        │
│ 【文件】   工程文件树；HTML 只读代码视图                   │
│ 【成片】   renders/*.mp4 列表：播放 / 下载 / 元数据        │
│ 【检查】   check --json 结构化：violation + Fix 行         │
└──────────────────────────────────────────────────┘
```

- **`videoLibrary`（`dashboardLibrary` 通道，MVP）**：应用自持组件库（含 `Root`），随 clientEntry IIFE 送达（运行时对象不经 JSON 投影，app-ppt `pptLibrary` 同款通道）——`StorylineCard`：三条故事线对比卡（logline + beat 时长比例条 + 情绪走向/节奏标签）；`StyleBoardCard`：色板 swatch + 字体样张（真实 bundled 字体渲染）+ 动效关键词 + 画框预设名。模型 plan 档输出 ` ```ginkgo ` 围栏 DSL，宿主 UiSpecRenderer 渲染——**宿主零改造**；确认后 StyleBoard 数据落为工程变量默认值（确认物即工程输入）；
- 数据通道全部走 dispatchAction + listArtifacts，不新增特权 API；
- `toolRenderers`（write_file/edit_file → diff 视图）与 `approvalRules`（render 高危确认）为运行时函数，**经 clientEntry 运行时导出交付**，不进纯数据契约；
- 加载失败回落宿主 `FilesWorkbenchPanel`（app-ppt 同款兜底）；
- **v2（不进首版）**：时间轴 scrubber（消费 `timeline --json` 画轨道条）、变量面板（读 `data-composition-variables` 生成表单 → 保存 → 自动 re-snapshot）。

## 8. 环境校验矩阵（应用侧实现）

| # | 探测项 | 安装期（浅探测，秒级） | 运行期（healthCheck 深探测） | required | 失败 remediation |
| --- | --- | --- | --- | --- | --- |
| 1 | Node 版本 | `node -v` ≥ 22.19 | 同左 | ✅ | 升级 Node.js ≥ 22.19 |
| 2 | npm/npx 可用 | `npx --version` | 同左 | ✅ | 安装 Node.js（含 npm） |
| 3 | CLI 契约 | spec 可解析（不实拉包） | `npx --yes hyperframes@^0.10.17 --version`（顺带预热缓存） | ✅ | 检查 npm 网络/缓存权限 |
| 4 | ffmpeg | PATH `which ffmpeg` | `ffmpeg -version` | ❌ degraded | `brew install ffmpeg`，或允许 CLI 自动下载 |
| 5 | 浏览器 | 本机 Chrome 探测 | 首次渲染由 `@puppeteer/browsers` 自管 | ❌ degraded | 预热一次或安装 Chrome |
| 6 | 字体网络 | —（不做网络请求，保安装秒级） | HEAD `fonts.googleapis.com` | ❌ degraded | 离线时全部字体走 `assets/fonts/` |

设计约束：安装期探测总耗时目标 < 2s（不做任何网络请求与包解析）；慢探测全部移到运行期；`missing_deps + required` → 安装面板红条强提示（非阻断，用户可「仍然安装」）。

## 9. 预览阶梯与用户流程

| 级 | 形式 | 载体 | 成本 |
| --- | --- | --- | --- |
| L1a 方案卡 | 三条故事线对比卡（StorylineCard）+ 风格板（StyleBoardCard）+ SPEC 逐帧镜头单 | plan 档 ` ```ginkgo ` 围栏（videoLibrary） | 零渲染 |
| L1b 风格帧 | 1~2 张静帧 HTML（still，`data-no-timeline`）→ snapshot PNG 像素级定 look | `video_snapshot_strip` | 每帧秒级 |
| L2 结构 | `timeline --json` → 工作台轨道条（v2） | dispatchAction | 零渲染 |
| L3 关键帧 | `snapshot --at` 批量 3~6 张 PNG → 故事板条 | `video_snapshot_strip` + 消息附图 | 每帧秒级 |
| L4 活预览 | `preview --background` 链接 → 桌面应用实时拖动编辑 | `video_preview_link` | 一次后台进程 |
| L5 正片 | `render` → MP4 | `video_render`（build 档 + 确认） | 分钟级 |

**planConfirm 门禁位置**：L1a 确认（挑选故事线/风格 = 修订意见，键入回复保持 Plan；确认按钮唯一升级）→ build 首步 **L1b 风格帧像素确认**（「这张 look 对吗？」）→ 展开全工程 + `check` 全绿 → **L3 故事板作为二次确认附图**（「6 张关键帧如上，确认后渲染正片」）→ render。渲染前至少三道眼（方案卡 + 风格帧 + 故事板），最小化正片返工。

## 10. 安全边界

- **路径收敛**：一切文件操作过 `resolveSafeWorkspacePath`，工程与产物限制在沙箱 `{appId}/{sessionId}/`；
- **命令防护**：沙箱 bash 高危命令黑名单 + 超时 + 输出上限（参照 app-general/tools.ts）；自有工具 spawn 仅允许白名单命令（npx hyperframes 子命令 + ffprobe）；
- **plan 档硬拦截**：自有工具 `mutating: true` 标记 + 沙箱 readonly 档，编排层装配层裁剪（写工具根本不注册）；
- **权限模型**：`permissions` + `toolPermissions` 成对声明，未声明工具 default deny（规范 §4.9）；
- **渲染资源**：后台渲染作业按会话隔离，`onSessionEnd` 显式终止进程；并发渲染上限 1/会话；
- **宿主零污染**：`hyperframes` CLI 名只出现在应用包内；宿主新组件 `EnvCheckMatrix` 领域中立。

## 11. 风险与对策

| 风险 | 等级 | 对策 |
| --- | --- | --- |
| Node 门槛（≥22.19）高于平台 engines（≥22.13） | 高 | 环境校验第 1 项拦截 + 明确 remediation；不改平台全局 engines |
| npx 缓存命中旧版本（< 0.10.17 无防护） | 高 | cliBridge 带下限 spec pin；healthCheck 校验解析出的实际版本 |
| 渲染分钟级撞 bash 超时 | 中 | `video_render` 服务端后台化 + `video_render_status` 轮询 |
| 首跑冷缓存下载慢（CLI/Chrome/字体） | 中 | healthCheck 深探测顺带预热；安装期只浅探测 |
| 模型写确定性 GSAP 代码质量不稳 | 中 | prompt 契约段 + `check` 修复循环 + snapshot 自查三道兜底；registry 优先 |
| 离线环境字体/Chrome 不可得 | 中 | degraded 分层提示；prompt 强制字体落盘 `assets/fonts/` |
| CLI 遥测 beacon（首次使用发 usage note） | 低 | 工具封装层首次调用向用户告知一次（技能条款要求，可跳过） |
| IIFE bundle 体积（React 外依赖内联） | 低 | 工作台 MVP 精简；对齐 ppt 的构建约束实测体积 |

## 12. 任务拆解

| # | 任务 | 优先级 | 依赖 | 交付判据 |
| --- | --- | --- | --- | --- |
| TASK-001 | app-sdk 契约扩展：`EnvCheckItem/Report` + `server.checkEnvironment` + `video_render` 能力词汇，兼容性测试 | P0 | — | sdk 测试绿；旧应用（无 checkEnvironment）零回归 |
| TASK-002 | 底座接入：安装器插入执行点（30s 守卫/持久化/响应携带）、`EnvCheckMatrix` 组件、onUpdate 重校验 | P0 | 001 | mock 应用安装可见矩阵；无校验应用行为不变 |
| TASK-003 | app-video 包：install.ts 根出口 + cliBridge（pin）+ `envCheck` 浅探测 + exports/tsup/verify-pack | P0 | 001 | npm pack 后临时工程 require.resolve 可加载；`getTools/dispatchAction/deliverable` 随定义自带 |
| TASK-004 | 对话链路：prompt（7 段）/ deliverable / messageExtensions + 5 个自有工具（render 后台化）+ `videoLibrary` 方案卡（StorylineCard / StyleBoardCard）+ VideoWorkspace clientEntry IIFE | P1 | 003 | IIFE 加载取回工作台组件与 videoLibrary；plan 档方案卡围栏渲染通过；prompt 快照测试绿；plan 档写工具不注册 |
| TASK-005 | 端到端验证：npm pack → 两段握手安装 → **破坏环境（改 ffmpeg 名）验证提示矩阵** → CLI 轻量冒烟（check/timeline/compile，**不含 render**——渲染为 CPU 重活，不进自动验证；部署侧走 Docker 渲染容器或手动验收）→ `pnpm verify` | P2 | 002, 004 | 安装链路/提示矩阵/CLI 冒烟全绿；四道门禁全绿（render 不作为门禁） |

## 13. 验收清单（对照规范 §9）

- [ ] `defineApp()` 定义；manifest.id `video` 匹配 `^[a-z0-9_-]{1,64}$`
- [ ] 出口拆分：`./manifest` 服务端安全 / `./server` / 根出口 install 定义；exports 同时含 `"import"` 与 `"default"`
- [ ] welcomeMessage / presetQueries / defaultInteractionMode 已配置
- [ ] System Prompt 自治产出（平台强制追加的防御纪律段不重复内联）
- [ ] 交付物语义 → `AppDeliverableContract`（证据标记 `["renders/", ".mp4"]`）
- [ ] 产物 → `listArtifacts`（appId 归属）+ `refreshArtifact`（compute-only 元数据）
- [ ] registry：非内置，走 `config/apps.json` + 安装链路注册
- [ ] 外部依赖 → `server.healthCheck` + `checkEnvironment` 自治探测（宿主不持有「能力→命令」映射）
- [ ] `permissions` + `toolPermissions` 成对声明；未声明工具 default deny
- [ ] clientEntry IIFE 构建约定（globalName / `__GINKGO_RUNTIME__` / 依赖内联）
- [ ] `pnpm verify` 全绿（lint + typecheck + test + build）；prompt 变更跑 `pnpm eval:tier-b`（缺 Key 自动跳过）
- [ ] 包纳入 `pkg:bump` / `pkg:verify` / `pkg:smoke` 统一版本链

## 14. 后续演进（不进首版）

1. **工作台 v2**：时间轴 scrubber、变量面板（表单化 `data-composition-variables` + 自动 re-snapshot）、桌面应用深链；
2. **云端渲染**：消费官方 `Dockerfile.render` 容器，服务器侧无显示环境渲染（解决本地 Node/Chrome/ffmpeg 门槛的终极方案）；
3. **media-use 集成**：配音/音乐/数字人素材获取（HeyGen 云服务为可选外部服务，按需声明 `network.outbound` 之外的服务级配置）；
4. **registry 组件块管理**：应用侧维护常用 block 白名单缓存，弱网离线可用；
5. **多工程会话**：一个会话内多视频工程切换与产物对比。

## 15. v3 实现差异说明（2026-12-09 评审后对齐）

本节记录首版实现与本规划文档的已裁决差异，消除「计划 vs 代码」漂移。差异均经评审确认，
按「代码为真相、本节为对账」维护。

### 15.1 架构演进（与原规划的语义差异）

| 原规划 | 实际落地 | 理由 |
| --- | --- | --- |
| §7.7 `toolRenderers` / `approvalRules`（render 高危确认）经 clientEntry 导出 | **未交付**，改由声明式权限门替代：`toolPermissions` 单点 + mutating 标记双保险（plan 档编排层硬拦截 + 权限握手留痕） | 声明式权限比逐工具审批回调更贴合平台「语义声明化」底座原则；权限模型已覆盖同语义 |
| §3/§7.1/§8 npx 中心叙事（CLI 经 `npx hyperframes@^0.10.17` 调用） | **依赖直连**：hyperframes 为常规 npm 依赖，经 createRequire 依赖图定位入口（版本由 lockfile 固定 + `HYPERFRAMES_FLOOR` 安全下限），零 registry 往返；envCheck 不再探测 npx | 消除 npx 缓存损坏（EPERM）与版本漂移两类实测故障面 |
| §13 产物协议 `listArtifacts + refreshArtifact` | **listArtifacts 已接线**（install.ts server 契约，防漂移断言见 artifacts.test）；**refreshArtifact 显式缓议**（时长/分辨率 compute-only 探测未落地前不接线，避免半吊子形态） | 分阶段兑现；接线状态有回归锁 |

### 15.2 结构与命名差异

- §7.1 结构清单的 `useVideoWorkspace.ts` / `runtime.ts` → 实际为 `VideoWorkspace.tsx`（hook 未抽）/ `clientRuntime.ts`；工作台拆分（parsers/hooks/panels，主文件 ≤300 行）列入紧随本修复轮的独立重构轮。
- §7.2 category「内容创作」→ 实际「视频创作」。
- permissions 比计划多 `workspace.read`：default-deny 模型下只读工具（check/timeline/render_status/stage）需要显式只读放行（正确行为，非漂移）。

### 15.3 超出计划的已落地项

时间线 Tab 轨道条（原计划标 v2）、变量表单 + 自动重拍（原计划标 v2）、工程登记清单/选择器、`video_stage` / `video_register_project` 动作面超集。

### 15.4 运行时边界（声明，非遗漏）

渲染作业与预览服务的注册表为**单进程内存态**：服务重启丢状态、子进程成孤儿、无 PID 落盘重建。单实例部署可接受；多实例/常重启部署接入前需先补 PID 持久化（见包 README「架构边界声明」）。
