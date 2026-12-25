import type { Checkpoint } from "./types";

/**
 * 状态检查点持久化接口（对标 LangGraph Checkpointer）
 */
export interface Checkpointer<TState = Record<string, unknown>> {
  save(checkpoint: Checkpoint<TState>): Promise<void>;
  load(checkpointId: string): Promise<Checkpoint<TState> | undefined>;
  loadLatest(sessionId: string): Promise<Checkpoint<TState> | undefined>;
  list(sessionId: string): Promise<Checkpoint<TState>[]>;
}

/**
 * 内存检查点存储实现（开发与单测默认）
 *
 * 状态快照用 structuredClone 做深拷贝隔离（存取互不共享引用）——
 * 原 JSON.parse(JSON.stringify()) 会静默丢 Map/Set/Date/undefined 等类型。
 */
export class InMemoryCheckpointer<TState = Record<string, unknown>>
  implements Checkpointer<TState>
{
  private readonly checkpoints = new Map<string, Checkpoint<TState>>();

  /**
   * 保存检查点。**state 必须可 structuredClone**：含函数、Symbol、DOM 节点、
   * 类实例（带私有槽位或 prototype 方法）等不可克隆值时 save 直接抛
   * DataCloneError（快照隔离以克隆为前提，静默降级会掩盖状态损坏）。
   * 不可克隆值请在进入图状态前序列化，或改为可克隆的引用句柄。
   */
  async save(checkpoint: Checkpoint<TState>): Promise<void> {
    this.checkpoints.set(checkpoint.id, {
      ...checkpoint,
      state: structuredClone(checkpoint.state),
    });
  }

  async load(checkpointId: string): Promise<Checkpoint<TState> | undefined> {
    const cp = this.checkpoints.get(checkpointId);
    return cp ? structuredClone(cp) : undefined;
  }

  async loadLatest(sessionId: string): Promise<Checkpoint<TState> | undefined> {
    const list = await this.list(sessionId);
    return list[list.length - 1];
  }

  async list(sessionId: string): Promise<Checkpoint<TState>[]> {
    const matched: Checkpoint<TState>[] = [];
    for (const cp of this.checkpoints.values()) {
      if (cp.sessionId === sessionId) {
        matched.push(structuredClone(cp));
      }
    }
    return matched.sort((a, b) => a.createdAt - b.createdAt);
  }
}
