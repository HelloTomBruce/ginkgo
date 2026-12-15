# Ginkgo 应用模板

用本模板创建你自己的 Ginkgo 应用：

```bash
cp -r <本目录> my-app && cd my-app
# 修改 package.json：name（同时改 src/manifestMeta.ts 的 package/id）、去掉 private
pnpm install
pnpm build
ginkgo dev ./my-app    # 平台自动加载；配合 pnpm dev（watch）热迭代
```

## 结构

```text
src/
├── manifestMeta.ts    manifest（id/name/package/engines/clientEntry）
├── clientContract.ts  纯数据客户端契约（欢迎语/推荐问题，可 JSON 投影）
├── server.ts          服务端契约（prompt/dispatchAction；按注释扩展工具/产物/健康检查）
├── install.ts         安装根出口（defineApp 组装，宿主加载入口）
└── clientRuntime.ts   客户端 IIFE（WorkspaceComponent 示例）
tsup.config.ts        @ginkgolab/app-build 双入口预设
```

## 下一步

- 领域 System Prompt：改 `src/server.ts` 的 `buildSystemPrompt`；
- 应用工具：`getTools` + `@ginkgolab/harness-core` 的 `zodTool`；
- 工作台 UI：扩展 `src/clientRuntime.ts`（React 经 shim 用宿主实例）；
- 发布：`engines.platform`/`clientAbi` 声明、`npm pack`、在应用中心或 `POST /api/apps/install` 安装验证。

完整契约：仓库 `docs/app-integration-guide.md`；本地开发：`docs/cli-local-dev-plan.md`。
