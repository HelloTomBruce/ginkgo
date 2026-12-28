import { resolveCapabilityCatalog } from "./sdk-runtime.mjs";

/**
 * CONTRACT.md 生成（模板自文档，docs/cli-create-app-plan.md §4.3 投影二）。
 *
 * 数据源 = 运行时解析到的 app-sdk CAPABILITY_CATALOG（与运行平台版本一致）；
 * catalog 不可用时生成降级版（明确标注，不留空文件假装有目录）。
 */

/** basic 模板用到的条目 id（「本模板已用」标注；catalog id 变更时此处同改） */
export const TEMPLATE_USED_IDS = [
  // manifest 声明面
  "manifest.id",
  "manifest.name",
  "manifest.description",
  "manifest.icon",
  "manifest.version",
  "manifest.engines",
  "manifest.clientAbi",
  "manifest.package",
  "manifest.clientEntry",
  "manifest.bundledDeps",
  "manifest.permissions",
  // client 纯数据契约
  "client.welcomeMessage",
  "client.presetQueries",
  // client 组件插槽（IIFE）
  "client.WorkspaceComponent",
  // server 接缝（双面 conformance 四接缝）
  "server.buildSystemPrompt",
  "server.getTools",
  "server.dispatchAction",
  "server.httpHandlers",
  // 权限/执行策略声明面（与 manifest.permissions 成对）
  "server.toolPermissions",
  "server.actionPolicies",
  // 运行时注入
  "runtime.__GINKGO_RUNTIME__",
  "runtime.clientEntryRoute",
  "runtime.actionGateway",
];

/** 加载能力目录（sdk-runtime 共享桥，与 capabilities 命令同一取数） */
export async function loadContractCatalog(cliPkgRoot) {
  return resolveCapabilityCatalog(cliPkgRoot);
}

/**
 * 渲染 CONTRACT.md 全文。
 * @param {{
 *   catalog: readonly[] | null,
 *   cliVersion: string,
 *   platformRange: string,
 *   clientAbi: number|string,
 *   usedIds?: readonly string[],
 * }} args
 */
export function renderContractDoc({ catalog, cliVersion, platformRange, clientAbi, usedIds = TEMPLATE_USED_IDS }) {
  const lines = [];
  lines.push("# 能力契约速查（CONTRACT.md）");
  lines.push("");
  lines.push(
    `> 由 \`ginkgo create\` 按当前平台生成并盖章：CLI v${cliVersion} · ` +
      `engines.platform \`${platformRange}\` · clientAbi \`${clientAbi}\`。`
  );
  lines.push("> 升级平台后重跑 `ginkgo app validate` 校验兼容声明是否仍成立。");
  lines.push("");

  if (!catalog || catalog.length === 0) {
    lines.push("> ⚠️ 未能从当前平台解析能力目录（CAPABILITY_CATALOG 不可用）。");
    lines.push("> 请升级 CLI 或在完整安装上重跑 `ginkgo create`；");
    lines.push("> 完整契约以 `docs/app-integration-guide.md` 为准。");
    lines.push("");
    return lines.join("\n");
  }

  const usedSet = new Set(usedIds);
  const used = catalog.filter((entry) => usedSet.has(entry.id));
  const unknownUsed = [...usedSet].filter((id) => !catalog.some((e) => e.id === id));

  lines.push(`本模板已用到的扩展点（${used.length} 项，★ 标注）：`);
  lines.push("");
  for (const entry of used) {
    lines.push(`- ★ \`${entry.id}\` — ${entry.summary}（${entry.guideRef}）`);
    if (entry.signature) lines.push(`  - 签名：\`${entry.signature}\``);
  }
  lines.push("");
  lines.push(
    "全部可注入能力与可开发扩展点：运行 `ginkgo capabilities`（`--json` 供工具消费，" +
      "`ginkgo capabilities <条目id>` 看单条详情）。"
  );
  lines.push("");

  if (unknownUsed.length > 0) {
    lines.push(
      `> ⚠️ 以下「模板已用」id 在当前平台目录中不存在（模板与平台版本漂移，请上报）：` +
        unknownUsed.join("、")
    );
    lines.push("");
  }

  lines.push("## 本项目的声明与文件映射");
  lines.push("");
  lines.push("| 项目 | 位置 | 说明 |");
  lines.push("| --- | --- | --- |");
  lines.push("| manifest | `src/manifestMeta.ts` | id/package/engines/clientAbi/clientEntry/bundledDeps |");
  lines.push("| 纯数据 client 契约 | `src/clientContract.ts` | welcomeMessage / presetQueries（可 JSON 投影） |");
  lines.push("| 客户端组件插槽 | `src/clientRuntime.tsx` | IIFE（`__GINKGO_PLUGIN__`），标准 React/JSX（shim 共用宿主实例） |");
  lines.push("| 服务端契约 | `src/server.ts` | buildSystemPrompt / getTools / dispatchAction / httpHandlers（四接缝最小实现 + toolPermissions/actionPolicies/policy 声明示例） |");
  lines.push("| 安装根出口 | `src/install.ts` | defineApp 组装，宿主加载入口 |");
  lines.push("");
  lines.push("发布前检查：`ginkgo app validate ./本目录`。");
  return lines.join("\n");
}
