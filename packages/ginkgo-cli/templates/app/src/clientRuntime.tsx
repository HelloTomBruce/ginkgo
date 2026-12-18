import * as React from "react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";

/**
 * 客户端 IIFE 入口（globalName __GINKGO_PLUGIN__）。
 * catalog: client.WorkspaceComponent —— 可导出的运行期插槽集合见
 * AppClientRuntimeExports（app-sdk contracts/client）。
 *
 * 标准 React/JSX 写法：直接 import react + JSX 即可。构建期 shim
 * （@ginkgolab/app-build 的 clientRuntimeBuild 预设）会把 react /
 * react/jsx-runtime 改写到 window.__GINKGO_RUNTIME__（宿主注入的同一实例）——
 * 产物 IIFE 不携带第二份 React，hooks 与宿主同源可用。
 * 红线：不要 import react-dom/client（挂载归宿主）；react 只进 devDependencies。
 *
 * **导出约定（防静默降级，勿改）**：宿主 useAppClientEntry 平铺读取
 * `window.__GINKGO_PLUGIN__` 的**顶层键**——named export 名即插槽键
 * （与官方应用同构：`export { X as WorkspaceComponent }`）。
 * 切勿包一层 `const __GINKGO_PLUGIN__ = {...}` 再导出（会嵌套一层，
 * 宿主取不到插槽并静默回落通用视图）。
 */
function AppWorkspace(props: AppWorkspaceProps) {
  const [count, setCount] = React.useState(0);
  return (
    <div data-testid="app-workspace" style={{ padding: 16, fontFamily: "sans-serif" }}>
      <p>应用工作台 · sessionId={String(props.sessionId ?? "")}</p>
      <button type="button" onClick={() => setCount((c) => c + 1)}>
        点我试试（{count}）
      </button>
    </div>
  );
}

export { AppWorkspace as WorkspaceComponent };
