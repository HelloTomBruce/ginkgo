/**
 * 能力速查矩阵渲染（docs/cli-create-app-plan.md §4.3 投影三）。
 *
 * 单一实现，两处消费：
 *   1. 文档生成（一次性，把渲染结果写入两份接入指南的标记区）；
 *   2. 同步守卫（src/lib/capability-matrix-guard.test.ts：指南标记区与
 *      CAPABILITY_CATALOG 重渲染逐字符比对，漂移即 CI 失败）。
 *
 * 表格为**纯数据矩阵**（id/类别/说明/规范锚点），两份语言版本的标记区内容
 * 一致——说明文案以 catalog（中文）为准，en 镜像在标记区外用英文框注说明。
 */
import { KIND_ORDER } from "./capabilities.mjs";

/** kind → 人读短标签（表格「类别」列） */
const KIND_LABELS = {
  "client-slot": "客户端插槽",
  "server-seam": "服务端接缝",
  lifecycle: "生命周期",
  "manifest-field": "manifest 声明",
  "platform-capability": "平台能力",
  permission: "权限",
  "runtime-injection": "运行时注入",
};

function escapeCell(text) {
  return String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** 渲染速查矩阵（确定性：固定 KIND_ORDER + catalog 既有顺序） */
export function renderCapabilityMatrix(catalog) {
  const lines = [];
  lines.push("| 条目 id | 类别 | 说明 | 规范 |");
  lines.push("| --- | --- | --- | --- |");
  for (const kind of KIND_ORDER) {
    for (const entry of catalog.filter((item) => item.kind === kind)) {
      const summary = entry.platformProvided
        ? `${entry.summary}（宿主内置）`
        : entry.summary;
      lines.push(
        `| \`${entry.id}\` | ${KIND_LABELS[kind]} | ${escapeCell(summary)} | ${escapeCell(entry.guideRef)} |`
      );
    }
  }
  return lines.join("\n");
}
