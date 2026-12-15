# @ginkgolab/app-video · 视频创作工坊

对话式生成 [HyperFrames](https://hyperframes.heygen.com) 视频的 Ginkgo 平台应用（npm 安装形态，首个环境校验契约消费者）。

## 能力

- **方案前置**：plan 档先出三条故事线与风格板（形容词全部落成数字），挑选即修订、确认才制作；
- **预览阶梯**：风格帧（静帧 snapshot）→ 关键帧故事板（批量 snapshot）→ 正片渲染，渲染前至少三道眼；
- **确定性渲染**：HTML/CSS/JS + GSAP 工程，逐帧 seek 合成 MP4，结果可复现；工程保留在会话沙箱可继续改稿；
- **复用优先**：HyperFrames registry（~450 现成块）优先，禁止手写已有效果。

## 环境要求（安装期自动校验）

| 依赖 | 级别 | 说明 |
| --- | --- | --- |
| Node.js ≥ 22.19 | 必须 | HyperFrames 渲染栈硬门槛（高于平台 engines） |
| @hyperframes/cli（npm 依赖，随包安装） | 必须 | CLI 经依赖图直连（版本由 lockfile 固定，安全下限 0.10.17） |
| ffmpeg | 降级可用 | PATH 缺失时 CLI 首次渲染自动下载静态构建 |
| Chrome/Chromium | 降级可用 | 缺失时 CLI 自动下载 Chrome for Testing |

校验逻辑由本应用声明（`server.checkEnvironment`），底座安装器负责执行时机、超时守卫与非阻断提示。

## 合成创作契约（生成质量的硬规约）

本应用生成的工程受一套确定性红线约束——**权威定义在 `src/prompt.ts`**（System Prompt
即规格），此处是开发侧速查。改动生成契约时两处同步。

**确定性红线**：一切可见物必须是时间线的函数（禁 Date.now / 未播种随机 / 网络 / timer /
repeat:-1）；场景用 `fromTo`（禁 `from`，宿主重复 seek 会漂移）；每合成一条时间线最后注册
进 `window.__timelines["<composition-id>"]`；GSAP 本地引用（登记工程时自动拷入 vendor 版）。

**`<template>` 实例化纪律（脚本开头强制两步）**：场景内容放在 `<template>` 内，但内容在
脚本执行瞬间**尚未挂载进 DOM**——直接跑 GSAP 选择器全部落空、check/lint 找不到
`[data-composition-id]`。脚本必须先实例化再建时间线：

```js
document.getElementById("root").appendChild(document.querySelector("template").content.cloneNode(true));
document.querySelector("template").remove(); // 防宿主二次挂载出双份（清空等价）
```

**首帧纪律（封面帧）**：时间线 0s 画面不得全空——放半显墨滴（工程色板墨色圆滴，
opacity≈0.35 / scale≈0.6 / 偏画面下三分之一）或标题底图作开场静止元素。抖音等平台截
第 1 帧做封面，全空首帧 = 黑封面（`data-no-timeline` 静帧合成豁免）。

## 开发

```bash
pnpm build && pnpm test && pnpm verify:pack
```

实现规划见仓库 `docs/app-video-implementation-plan.md`。

## 本地 dev 验证（npm 安装形态）

```bash
# 安装形态演练（GINKGO_HOME 指向仓库外）时执行：
GINKGO_HOME=/tmp/ginkgo-dev node scripts/dev-install-apps.mjs
# 或单应用手动装配：pnpm --filter @ginkgolab/app-video dev:install
```

`scripts/dev-install-apps.mjs` 是**领域中立**的 dev 装配器，覆盖 config/apps.json 里全部非内置 workspace 应用（ppt 与 video 同一套逻辑：tar 解包零剪枝、@ginkgolab/* 用最新 dist 桩、第三方依赖从 .pnpm 存储软链）。仓库根 `pnpm dev` 走 dev 源码通道（workspaceAppsDev），不再自动做 plugins 装配。真实安装（生产/分发）走宿主标准安装器：**`npm pack` 取物 + SRI 校验 + 平台自建依赖树**（平台独占 `plugins/`，npm 只负责解析与取物）+ 两段握手 + 权限确认；dev 装配脚本不改变该链路。

验证点清单：

1. **应用切换器** → 「视频创作工坊」：欢迎语（预览阶梯工作法）与三条推荐问题；
2. **方案阶段**：输入任意视频需求（如「做一条 10 秒产品 launch 片」）→ 回复含 ` ```ginkgo ` 围栏方案卡（三条 StorylineCard + StyleBoardCard）；挑选故事线 = 保持 plan，确认按钮才进入制作；
3. **制作阶段**：先风格帧（snapshot PNG）确认 look → 展开场景 → check 全绿 → 关键帧故事板 → 用户确认后 `video_render`（后台作业，`video_render_status` 轮询）；
4. **工作台四 Tab**：概览 / 时间线 / 检查 / 成片（数据全走动作网关）；
5. **健康徽章**：`GET /api/apps` 中 video 应为 ready（healthCheck 深探测，零 spawn 读依赖树版本）。

已知环境注意事项：

- **不要在 `plugins/` 目录手工执行 `npm install`**：0.3.0 起插件树由平台独占（`npm pack` 只取物、不 reify），手工 npm 会把 `@ginkgolab/*` 桩替换/剪枝（registry 旧版缺新导出会直接崩），并留下会被启动期清理的 `package-lock.json`。需要重装应用请走应用中心，或 `pnpm --filter @ginkgolab/app-video dev:install` 单应用装配；
- 本机 npm 缓存属主异常（`~/.npm` root 属主）会让 CLI 解析失败——healthCheck 的 remediation 会给出 chown 指引，或 `export npm_config_cache=<可写目录>`；
- 渲染若报 Chrome SIGTRAP：CLI 自指引 `--docker`（本机未装 docker 时不可用）——部署侧按规划 §14 走 Docker 渲染容器；
- sdk 发版（含 `aggregateEnvCheckStatus`）后，可改走应用中心标准 tarball 安装链路，dev 装配脚本即退役。

