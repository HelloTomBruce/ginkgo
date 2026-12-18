# __APP_NAME__

> __APP_DESCRIPTION__
> 基于 `ginkgo create` 创建的 Ginkgo 平台应用。

## 快速开始

```bash
pnpm install
pnpm dev              # tsup --watch（保持运行）

# 另开一个终端：以 dev-link 模式启动平台，产物变化自动重启
ginkgo dev ./本目录
```

开发完成后：

```bash
pnpm build
npm publish           # 去掉 package.json 的 private、换成你的 scope
# 然后在「应用中心」安装，或 POST /api/apps/install { "packageSpec": "__PACKAGE_NAME__" }
```

## 结构

```text
src/
├── manifestMeta.ts    manifest（id/name/package/engines/clientAbi/clientEntry）
├── clientContract.ts  纯数据客户端契约（欢迎语/推荐问题，可 JSON 投影）
├── server.ts          服务端契约（prompt/dispatchAction；按注释扩展工具/产物/健康检查）
├── install.ts         安装根出口（defineApp 组装，宿主加载入口）
├── clientRuntime.tsx  客户端 IIFE（WorkspaceComponent，标准 React/JSX 写法）
tsup.config.ts        @ginkgolab/app-build 双入口预设
CONTRACT.md           能力契约速查（ginkgo create 生成；随平台版本盖章）
```

## 能注入什么、能开发什么

```bash
ginkgo capabilities                # 能力目录（按类别分组）
ginkgo capabilities server.getTools  # 单个扩展点详情
ginkgo app validate ./本目录        # 发布前静态预检
```

完整规范：平台仓库 `docs/app-integration-guide.md`；本项目的 `CONTRACT.md` 是
与你当前平台版本对齐的速查表。

## 下一步

- 领域 System Prompt：改 `src/server.ts` 的 `buildSystemPrompt`；
- 应用工具：`getTools` + `@ginkgolab/harness-core` 的 `zodTool`；
- 工作台 UI：`src/clientRuntime.tsx` 直接写 React/JSX（shim 共用宿主实例；
  UI 原语从 `@ginkgolab/components` 取，主题随宿主）；
- 发布：`engines.platform`/`clientAbi` 已由脚手架盖章，升级平台后按需调整范围。
