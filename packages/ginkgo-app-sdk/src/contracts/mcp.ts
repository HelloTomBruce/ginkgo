/**
 * @ginkgolab/app-sdk · MCP 只读目录契约（S5，docs/iteration-plan-v0.5.md §4.5）。
 *
 * 类型面（client-safe，进主入口）。宿主注入语义：仅当 manifest.permissions
 * 声明 "mcp.access" 时 `ctx.mcp` 存在（default deny）。**只读**——工具元数据
 * 目录（prompt 精确渲染用），不含连接句柄与工具执行面。
 */

/** MCP 工具元数据（AI SDK Tool 形状的只读投影） */
export interface AppMcpToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** MCP 只读目录通道（按源 id 查询工具元数据） */
export interface AppMcpChannel {
  /**
   * 列出指定源的已装载工具元数据。源 id 来自 `ctx.activeSources[].id`。
   * 源不存在/连接失败 → 错误向上传播（调用方处置；契约不做静默兜底）。
   */
  listTools(sourceId: string): Promise<AppMcpToolInfo[]>;
}
