# @ginkgolab/app-build

Ginkgo 应用包构建工具链：把「npm 安装形态应用」所需的构建约定收敛成一个零依赖包，
官方应用（本仓库）与外仓应用共用同一份实现，杜绝 shim/配置副本漂移。

## 包含什么

| 内容 | 说明 |
| --- | --- |
| `createRuntimeShimPlugin()` | esbuild 插件：把 `react` / `react/jsx-runtime` / `@openuidev/react-lang` 改写到 `window.__GINKGO_RUNTIME__`（插件与宿主共用同一 React 实例） |
| `serverInstallBuild()` | tsup 预设：安装根出口（ESM、`@ginkgolab/*` + zod 内联、createRequire banner） |
| `clientRuntimeBuild()` | tsup 预设：客户端 IIFE（`__GINKGO_PLUGIN__`，自动注入 runtime shim 插件） |
| `bundledDeps.mjs`（`./bundledDeps`） | 构建期一致性断言 `assertBundledDeps`：manifest.bundledDeps 必须与产物实际内联面逐项一致，不一致即构建失败（`serverInstallBuild` 已默认挂 onSuccess） |
| `shims/` | 运行时 shim 源文件（随包分发，符号面与宿主 `clientRuntimeBridge` 同源） |
| [template/](template/) | 最小应用模板（复制即用，见下） |

## 快速开始（外仓开发一个应用）

```bash
# 1. 复制模板到你的项目（或从 GitHub 下载本包 template/ 目录）
cp -r node_modules/@ginkgolab/app-build/README.md .   # 文档
# 模板在仓库 packages/ginkgo-app-build/template/（GitHub），复制后：
cd my-app
pnpm install

# 2. 修改 src/manifestMeta.ts：id / name / package（=package.json name）

# 3. 构建 + 本地调试
pnpm build                                        # 产出 dist/install.mjs + dist/client-runtime.global.js
ginkgo dev ./my-app                               # 平台自动加载，产物变化自动重启
```

契约要点（详见 [应用接入规范](https://github.com/HelloTomBruce/ginkgo/blob/main/docs/app-integration-guide.md)）：

- `package.json` `"type": "module"`，根出口 `publishConfig.exports["."]` → `./dist/install.mjs`（`import` + `default` 双条件）；
- manifest 的 `package` 与包名一致；声明 `engines.platform` 与 `clientAbi`；客户端插槽声明 `clientEntry: "dist/client-runtime.global.js"`；
- 服务端产物**单文件 ESM**（预设已固定 `splitting: false`）；
- 运行期真正的外部依赖写进 `dependencies`；`@ginkgolab/*` 与 zod 由预设内联；
- manifest 声明 `bundledDeps`（server/install 产物已内联的依赖名）——由构建期断言锁死：
  与产物实际内联面（dist 外部 import 扫描）不一致即构建失败，报错会给出应填清单；
  依赖归类：契约白名单包与重依赖（dsh-browser-view / playwright-core）保持 external 由 runtime 供给，
  其余轻量纯 JS 内联进产物（tsup `noExternal`）并写进 `bundledDeps`。

## shim 符号面同步（三处，G2a 模式）

新增 shim 导出符号时必须同步：

1. 宿主 `src/lib/apps/clientRuntimeBridge.ts` 暴露到 `__GINKGO_RUNTIME__`；
2. 本包 `shims/` 对应文件增加同名导出；
3. 宿主 ABI（`CLIENT_RUNTIME_ABI_VERSION`）按需升级——缺一端 IIFE 构建即失败，不会静默漂移。
