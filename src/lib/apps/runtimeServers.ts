import { appRegistry } from "./registry";
import type { AppServerContract } from "@ginkgolab/app-sdk";

/**
 * 运行时服务端解析（宿主组合根统一出口）——**注册表透传**。
 *
 * 单一应用模型迁移 Phase 4 坍缩（§6）：此前的 analytics 组合根注入与
 * general/design 「组合根补运行时实现」appId 分支全部消亡。注册表中的每个
 * 应用（无论 dev 源码通道的合并形态还是安装形态）都携带**全量 server 契约**
 * （工具装配/动作分发/健康检查/产物协议/收尾钩子随应用定义自带），宿主零 appId 语义。
 * 守卫断言：本文件不得出现任何具体应用 id 字面量（architecture-guards）。
 *
 * 类型即 `AppServerContract` 本体（`onTaskFinish` 等接缝已在 app-sdk 声明）——
 * 宿主不再自定义交叉类型或手抄事件形状，杜绝契约漂移。
 */
export type ResolvedRuntimeServer = AppServerContract;

export function resolveRuntimeServer(appId: string): ResolvedRuntimeServer | undefined {
  return appRegistry.getEnabled(appId)?.server;
}
