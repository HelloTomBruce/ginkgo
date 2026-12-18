import { resolveCapabilityCatalog } from "./sdk-runtime.mjs";

/**
 * ginkgo capabilities（能力目录自省）CLI 侧实现——纯函数封装。
 *
 * 数据源：CLI 捆绑/运行时解析到的 app-sdk CAPABILITY_CATALOG
 * （docs/cli-create-app-plan.md §4.3 投影一）。kind 分组清单 / --json /
 * 单条详情三种形态；未知 id 给相近候选（前缀/包含匹配）。
 */

/** kind 的展示顺序（capability-matrix 渲染共用同一顺序） */
export const KIND_ORDER = [
  "client-slot",
  "server-seam",
  "lifecycle",
  "manifest-field",
  "platform-capability",
  "permission",
  "runtime-injection",
];

/** kind → 人读标题（顺序由 KIND_ORDER 决定，此处只持文案） */
const KIND_TITLES = {
  "client-slot": "客户端插槽（client.*）——界面能力扩展点",
  "server-seam": "服务端接缝（server.*）——运行时能力扩展点",
  lifecycle: "生命周期钩子（lifecycle.*）",
  "manifest-field": "manifest 声明面（manifest.*）",
  "platform-capability": "平台底层能力（cap.*，requiredCapabilities 词表）",
  permission: "权限词表（perm.*，manifest.permissions 取值）",
  "runtime-injection": "运行时注入（runtime.*，宿主面服务与上下文）",
};

export const KIND_PRESENTATION = KIND_ORDER.map((kind) => [kind, KIND_TITLES[kind]]);

/** 加载能力目录（resolveCapabilityCatalog 内含 requireSymbols 陈旧副本跳过） */
export async function loadCapabilityCatalog(cliPkgRoot) {
  const catalog = await resolveCapabilityCatalog(cliPkgRoot);
  if (!catalog) {
    return {
      catalog: null,
      warning:
        "未能从当前平台解析 CAPABILITY_CATALOG——请确认 CLI 安装完整（或升级 CLI）",
    };
  }
  return { catalog, warning: null };
}

/** 解析 capabilities 子命令参数：{ id?, json, error? } */
export function parseCapabilitiesArgs(args) {
  let json = false;
  let id;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("-")) {
      return { error: `未知选项：${arg}` };
    } else if (id !== undefined) {
      return { error: "用法: ginkgo capabilities [条目id] [--json]" };
    } else {
      id = arg;
    }
  }
  return { id, json };
}

/** 按 kind 分组渲染人读清单 */
export function renderCatalogList(catalog) {
  const lines = [];
  lines.push("Ginkgo 应用能力目录（开发时可注入的能力与可开发的扩展点）");
  lines.push("");
  for (const [kind, title] of KIND_PRESENTATION) {
    const entries = catalog.filter((entry) => entry.kind === kind);
    if (entries.length === 0) continue;
    lines.push(`${title}（${entries.length}）`);
    for (const entry of entries) {
      const tags = [];
      if (entry.platformProvided) tags.push("宿主内置");
      if (entry.stability === "experimental") tags.push("实验");
      const tagText = tags.length > 0 ? `  [${tags.join("·")}]` : "";
      lines.push(`  ${entry.id}${tagText}`);
      lines.push(`      ${entry.summary}`);
    }
    lines.push("");
  }
  lines.push("详情：ginkgo capabilities <条目id>（如 ginkgo capabilities server.getTools）");
  return lines.join("\n");
}

/** 单条详情渲染 */
export function renderCatalogEntry(entry) {
  const lines = [];
  lines.push(`${entry.id}（${entry.kind} · ${entry.stability}${entry.since ? ` · 自 ${entry.since}` : ""}）`);
  lines.push(`  ${entry.summary}`);
  if (entry.signature) lines.push(`  签名：${entry.signature}`);
  if (entry.example) lines.push(`  示例：${entry.example}`);
  if (entry.platformProvided !== undefined) {
    lines.push(`  宿主内置判定：${entry.platformProvided ? "是" : "否（由应用 healthCheck 探测）"}`);
  }
  lines.push(`  规范：${entry.guideRef}（docs/app-integration-guide.md）`);
  return lines.join("\n");
}

/** 未知 id 的相近候选（前缀优先，其次包含；最多 5 条） */
export function suggestCatalogIds(catalog, id) {
  const lower = id.toLowerCase();
  const prefix = catalog
    .filter((entry) => entry.id.toLowerCase().startsWith(lower))
    .map((entry) => entry.id);
  const contains = catalog
    .filter(
      (entry) =>
        !entry.id.toLowerCase().startsWith(lower) &&
        entry.id.toLowerCase().includes(lower)
    )
    .map((entry) => entry.id);
  return [...prefix, ...contains].slice(0, 5);
}
