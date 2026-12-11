# 插件 IIFE 运行时 shim（构建期共享源）

npm 安装形态的应用客户端产物是 **IIFE**，`react` / `react/jsx-runtime` /
`@openuidev/react-lang` 三个模块必须改写为读取 `window.__GINKGO_RUNTIME__` 的
本地实现（否则插件会打包出第二份 React，hooks 报 Invalid hook call）。

这些文件**不是运行期包**，只被各应用 `tsup.config.ts` 的 `runtimeShimPlugin`
alias 到（见 `packages/apps/*/tsup.config.ts`）。放在仓库共享目录而非每个应用
各存一份：此前 ppt / video / analytics 三份副本已经漂移（analytics 多两个导出），
而 shim 的符号面必须与宿主 `src/lib/apps/clientRuntimeBridge.ts` 严格同源。

**新增符号时的三处同步**（G2a 模式）：
1. 宿主 `clientRuntimeBridge.ts` 暴露到 `__GINKGO_RUNTIME__`；
2. 本目录 `reactLang.ts` 增加同名导出；
3. 消费方（应用 client 代码）按需使用。
