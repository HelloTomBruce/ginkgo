import { createAppStorage } from "@ginkgolab/app-sdk/storage";
import type { AppMcpChannel, AppPermission, AppStorageChannel } from "@ginkgolab/app-sdk";
import { appRegistry } from "./registry";
import { readAppGrants } from "./appGrants";
import { getTrustExemption } from "./trustClass";
import { getMcpManager } from "@/lib/mcpStore";

/**
 * 应用运行时通道注入工厂（S2/S5，宿主组合根胶水；TASK-116 strict 化）。
 *
 * 注入语义（strict default deny，与工具门禁同哲学同判定源）：
 *   - third-party 通道：判定源 = **用户授权**（apps-state grants 权威，
 *     `readAppGrants` 唯一读取源，F6.1）——grants 含对应权限（或 fullAccess
 *     通配）才注入；缺省拒绝（fail-closed，不再读 manifest 声明）；
 *   - 信任通道（platform-seed / dev-workspace / dev-link）：grants 不参与剥离
 *     判定（F6.8——grants 管第三方授权面，trust 管信任通道豁免面），凭 manifest
 *     **显式声明**注入；未声明仍然拒绝（声明词汇沿用现状：app.storage / mcp.access）。
 *   - `app.storage` → ctx.storage（应用私有持久化，data/apps/<appId>/）
 *   - `mcp.access`  → ctx.mcp（只读目录：listTools 元数据，非连接句柄）
 *
 * 消费方：/api/analyze 装配（resolveAppPrompt / resolveAppTools）与
 * /api/apps/[appId]/action 网关——两处 ctx 形状一致，注入语义不漂移。
 */

async function channelAllowed(
  appId: string,
  permission: AppPermission
): Promise<boolean> {
  const { exemptFromPolicyStripping } = getTrustExemption(appId);
  if (exemptFromPolicyStripping) {
    // 信任通道（F6.8）：声明即注入（grants 对信任通道如实记录但不参与剥离判定）
    return Boolean(
      appRegistry.getEnabled(appId)?.manifest.permissions?.includes(permission)
    );
  }
  // third-party：grants 权威判定（缺省拒绝）
  const grants = await readAppGrants(appId);
  if (grants.fullAccess) return true;
  return grants.grantedPermissions.includes(permission);
}

/** 应用私有存储通道（未授权 app.storage → undefined） */
export async function storageChannelFor(
  appId: string
): Promise<AppStorageChannel | undefined> {
  if (!(await channelAllowed(appId, "app.storage"))) return undefined;
  return createAppStorage({ appId });
}

/** MCP 只读目录通道（未授权 mcp.access → undefined）；listTools 错误向上传播，由调用方处置 */
export async function mcpChannelFor(
  appId: string
): Promise<AppMcpChannel | undefined> {
  if (!(await channelAllowed(appId, "mcp.access"))) return undefined;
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

/** 按授权组装全部可选通道（ctx 展开用：`...await channelsFor(appId)`） */
export async function channelsFor(appId: string): Promise<{
  storage?: AppStorageChannel;
  mcp?: AppMcpChannel;
}> {
  const storage = await storageChannelFor(appId);
  const mcp = await mcpChannelFor(appId);
  return {
    ...(storage ? { storage } : {}),
    ...(mcp ? { mcp } : {}),
  };
}
