import { createAppStorage } from "@ginkgolab/app-sdk/storage";
import type { AppMcpChannel, AppPermission, AppStorageChannel } from "@ginkgolab/app-sdk";
import { appRegistry } from "./registry";
import { getMcpManager } from "@/lib/mcpStore";

/**
 * 应用运行时通道注入工厂（S2/S5，宿主组合根胶水）。
 *
 * 注入语义（default deny，与 toolPermissions 同哲学）：仅当应用
 * `manifest.permissions` **显式声明**对应权限时，`AppServerContext` /
 * `AppActionContext` 才携带该通道；未声明 = 通道缺席。
 *   - `app.storage` → ctx.storage（应用私有持久化，data/apps/<appId>/）
 *   - `mcp.access`  → ctx.mcp（只读目录：listTools 元数据，非连接句柄）
 *
 * 消费方：/api/analyze 装配（resolveAppPrompt / resolveAppTools）与
 * /api/apps/[appId]/action 网关——两处 ctx 形状一致，注入语义不漂移。
 */

function declaresPermission(appId: string, permission: AppPermission): boolean {
  return Boolean(
    appRegistry.getEnabled(appId)?.manifest.permissions?.includes(permission)
  );
}

/** 应用私有存储通道（未声明 app.storage → undefined） */
export function storageChannelFor(appId: string): AppStorageChannel | undefined {
  return declaresPermission(appId, "app.storage")
    ? createAppStorage({ appId })
    : undefined;
}

/** MCP 只读目录通道（未声明 mcp.access → undefined）；listTools 错误向上传播，由调用方处置 */
export function mcpChannelFor(appId: string): AppMcpChannel | undefined {
  if (!declaresPermission(appId, "mcp.access")) return undefined;
  return {
    async listTools(sourceId: string) {
      const tools = await getMcpManager().listTools(sourceId);
      return tools.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema !== undefined
          ? { inputSchema: tool.inputSchema }
          : {}),
      }));
    },
  };
}

/** 按声明组装全部可选通道（ctx 展开用：`...channelsFor(appId)`） */
export function channelsFor(appId: string): {
  storage?: AppStorageChannel;
  mcp?: AppMcpChannel;
} {
  const storage = storageChannelFor(appId);
  const mcp = mcpChannelFor(appId);
  return {
    ...(storage ? { storage } : {}),
    ...(mcp ? { mcp } : {}),
  };
}
