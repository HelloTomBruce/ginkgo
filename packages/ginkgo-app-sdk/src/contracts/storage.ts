/**
 * @ginkgolab/app-sdk · 应用私有存储契约（S2，docs/iteration-plan-v0.5.md §4.2）
 *
 * 类型面（client-safe，进主入口）；Node 实现在子出口 `./storage`
 * （与 `./secrets` 同款纪律：import node:fs 的模块不进主入口）。
 *
 * 路径监狱：`<GINKGO_HOME>/data/apps/<appId>/<collection>.json`——appId 与
 * collection 名严格校验，拒绝路径符。权限门控：`manifest.permissions` 声明
 * `app.storage` 时宿主才注入 `ctx.storage`（default deny；直接 createAppStorage
 * 的 httpHandlers 场景由应用自持声明——应用谎报自己 = 无意义）。
 */

/**
 * 单文档 JSON collection：原子写、读改写收敛（jsonCollectionStore 模式）。
 * **单进程互斥**：同一 channel 的并发写经实例级 Promise 链串行；多副本共享
 * 存储根需外置锁（与宿主 appConfigServer 同一边界）。
 */
export interface AppJsonCollection<T = unknown> {
  get(): Promise<T | undefined>;
  set(value: T): Promise<void>;
  /** 读-改-写收敛（fn 抛错则本次不落盘） */
  update(fn: (prev: T | undefined) => T): Promise<T>;
}

/** 应用私有存储通道（按 appId 命名空间隔离） */
export interface AppStorageChannel {
  collection<T = unknown>(name: string): AppJsonCollection<T>;
}
