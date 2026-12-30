/**
 * @ginkgolab/app-sdk
 *
 * UiSpec 平台应用规范协议底座。
 * 遵循「外层暴露插槽 (Slots)，应用声明扩展点；能力归属于应用」的设计哲学。
 *
 * 契约按域物理拆分（docs/package-structure-remediation-plan.md P1-②）：
 *   manifest / client / server / workspace / artifacts / turn
 * 本文件仅做 barrel 再导出——类型名与语义零变化，外部 import 路径不受影响。
 */

export * from "./contracts/manifest";
export * from "./contracts/client";
export * from "./contracts/server";
export * from "./contracts/workspace";
export * from "./contracts/artifacts";
export * from "./contracts/turn";
export * from "./contracts/kit";
export * from "./contracts/storage";
export * from "./contracts/mcp";
export * from "./contracts/datasource";
export * from "./contracts/execution";
export * from "./contracts/approval";
export * from "./contracts/context";
export * from "./contracts/interaction";
export * from "./contracts/skills";

export * from "./contracts/tools";
