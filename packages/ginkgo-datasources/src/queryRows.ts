/**
 * 查询行提取（兼容再导出）。
 *
 * 唯一事实来源已上移 L0 协议层 `@ginkgolab/app-sdk`（`queryRows.ts`）——
 * 工具结果 → 行数组是工具结果协议的形状归一，与 toolFailure 同域；
 * 数据源能力包与看板组件包各自从 L0 消费，能力间互不 import。
 *
 * 本文件与 `./queryRows` 子出口保留一个版本供已发布消费方
 * （ginkgo-apps 的 analytics 应用历史构建产物）过渡，勿在新代码引用。
 *
 * @deprecated 请改从 `@ginkgolab/app-sdk` 导入 `extractQueryRows`
 */

export { extractQueryRows } from "@ginkgolab/app-sdk";
