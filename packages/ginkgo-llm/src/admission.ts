/**
 * 进程级并发准入闸门。
 *
 * 背景：准入原本是「先查 runningCount() 再 registerAndConsume()」——两步之间
 * 所有并发请求都会读到同一个旧值，齐发首波因此全部放行。
 *
 * 修复：把「读计数 + 占位」收进同一个串行临界区，并维护 reserved 占位计数。
 * 获取成功返回**租约**（而不是布尔）：释放责任与获取动作绑定在同一个对象上，
 * 调用方只需 `lease.release()`，无需知道名额存在哪个模块；租约幂等，重复释放
 * 不会误减别人的名额。
 *
 * 生命周期：占位从准入通过持有到任务注册成功（此后 runningCount 已包含它），
 * 由调用方 release；请求异常/提前返回时必须释放。
 */
export interface AdmissionLease {
  /** 释放名额；幂等（重复调用无副作用） */
  release(): void;
}

export interface AdmissionGate {
  /** 尝试占用一个名额；null 表示已达上限（调用方应返回 429） */
  tryAcquire(): Promise<AdmissionLease | null>;
  /** 当前占位数（观测/测试用，不是业务 API） */
  reservedCount(): number;
}

export interface AdmissionGateOptions {
  /** 进程级上限（clamp 后的 maxConcurrentTasks） */
  limit: number;
  /** 读取存储层真实 running 计数（可能跨实例） */
  runningCount: () => Promise<number>;
}

export function createAdmissionGate(opts: AdmissionGateOptions): AdmissionGate {
  let chain: Promise<unknown> = Promise.resolve();
  let reserved = 0;

  /** 串行化：同进程内的准入判定按到达顺序执行，杜绝 check-then-act 竞态 */
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    // 链上错误不得毒化后续请求
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  return {
    tryAcquire: () =>
      withLock(async (): Promise<AdmissionLease | null> => {
        const running = await opts.runningCount();
        if (running + reserved >= opts.limit) return null;
        reserved += 1;
        let released = false;
        return {
          release() {
            if (released) return;
            released = true;
            reserved = Math.max(0, reserved - 1);
          },
        };
      }),
    reservedCount: () => reserved,
  };
}
