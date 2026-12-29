"use client";

import { toCsvContent, downloadCsv } from "@ginkgolab/components";
import { toast } from "@ginkgolab/components/ui/toast";

/**
 * 看板客户端本地工具集合 (Client Tool Provider)
 * 允许生成的看板界面直接调用浏览器端本地 API，无需往返服务端
 */
export const clientTools: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
  /**
   * 1. 客户端直接导出 CSV 文件
   */
  export_csv: async (rawArgs: Record<string, unknown>) => {
    const filename = typeof rawArgs.filename === "string" ? rawArgs.filename : "export.csv";
    const data = rawArgs.data;
    const headers = rawArgs.headers as Array<{ key: string; header: string }> | string[] | undefined;

    let rows: Array<Record<string, unknown>> = [];
    if (typeof data === "string") {
      try {
        rows = JSON.parse(data);
      } catch {
        rows = [];
      }
    } else if (Array.isArray(data)) {
      rows = data as Array<Record<string, unknown>>;
    }

    if (rows.length === 0) {
      toast("没有可导出的数据行", "error");
      return { success: false, message: "No data" };
    }

    const firstRow = rows[0];
    const columnKeys = headers
      ? Array.isArray(headers) && typeof headers[0] === "object"
        ? (headers as Array<{ key: string }>).map((h) => h.key)
        : (headers as string[])
      : Object.keys(firstRow);

    const headerLabels = headers
      ? Array.isArray(headers) && typeof headers[0] === "object"
        ? (headers as Array<{ header: string }>).map((h) => h.header)
        : (headers as string[])
      : columnKeys;

    // 转义 / 公式注入防护 / Blob 下载统一走共享工具
    const csvContent = toCsvContent(
      headerLabels,
      rows.map((row) => columnKeys.map((k) => row[k]))
    );
    downloadCsv(filename, csvContent);

    return { success: true, message: `已成功导出 ${rows.length} 条数据至 ${filename}` };
  },

  /**
   * 2. 复制内容到系统剪贴板
   */
  copy_to_clipboard: async (rawArgs: Record<string, unknown>) => {
    const text = typeof rawArgs.text === "string" ? rawArgs.text : JSON.stringify(rawArgs);
    const label = typeof rawArgs.label === "string" ? rawArgs.label : "内容";

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      toast(`已复制 ${label} 到剪贴板`, "success");
      return { success: true };
    }
    return { success: false, message: "Clipboard API not available" };
  },

  /**
   * 3. 触发浏览器打印/导出 PDF 预览
   */
  print_dashboard: async () => {
    if (typeof window !== "undefined") {
      window.print();
      return { success: true };
    }
    return { success: false };
  },

  /**
   * 4. 模拟服务端变异写入 (Mutation)
   */
  update_business_target: async (rawArgs: Record<string, unknown>) => {
    const metric = typeof rawArgs.metric === "string" ? rawArgs.metric : "指标";
    const newTarget = rawArgs.newTarget;
    console.log(`[UiSpec Mutation] 更新业务目标: ${metric} -> ${newTarget}`);
    toast(`已将「${metric}」目标调整为 ${newTarget}`, "success");
    return {
      success: true,
      updatedAt: new Date().toISOString(),
      message: `已成功将「${metric}」目标调整为 ${newTarget}`,
    };
  },
};
