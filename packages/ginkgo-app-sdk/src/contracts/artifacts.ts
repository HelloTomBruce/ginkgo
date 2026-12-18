/**
 * @ginkgolab/app-sdk · 产物域
 * AppArtifactItem 与活产物刷新裁决（AppArtifactRefreshVerdict）。
 */

/**
 * 产物元数据抽象（不限格式，由应用自治解释与展示）
 */
export interface AppArtifactItem {
  id: string;
  name: string;
  /** 产物类型：平台约定值 "dashboard" | "file" | "document" | "script"，应用可自定义 */
  type: string;
  path?: string;
  sizeBytes?: number;
  updatedAt: number;
}

/**
 * 产物刷新裁决（活产物协议）：应用按自身语义重算产物数据（如重放取数查询），
 * 平台路由负责持久化。compute-only——不落盘。
 */
export type AppArtifactRefreshVerdict =
  | {
      ok: true;
      /** 刷新后的产物载荷（如回填后的新 DSL 全文） */
      payload: string;
      /** 部分成功的组件/区块 id（保留旧数据） */
      stale?: string[];
      /** 新数据时间戳（全部成功时由应用给出） */
      dataUpdatedAt?: number;
    }
  | {
      ok: false;
      /** 归一失败原因：readonly | not-found | unsupported | source-unavailable | replay-failed | dsl-invalid | 应用自定义 */
      reason: string;
      error?: string;
    };
