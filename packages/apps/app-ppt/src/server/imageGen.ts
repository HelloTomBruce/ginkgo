import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { zodTool } from "@ginkgolab/harness-core";
import { toolFailure } from "@ginkgolab/app-sdk";
import { assertSafePath } from "@ginkgolab/sandbox";
import { loadSharp } from "./sharpRuntime";

/**
 * generate_image：矢量描述 → PNG 配图（零外部环境依赖）。
 *
 * agent 编写 SVG（声明式矢量绘图，模型擅长的格式），本工具用 sharp（libvips
 * 预编译二进制）栅格化为 PNG 落盘 assets/ —— 用户无需安装 Python 或任何系统
 * 库；SVG 中文文本渲染依赖系统 CJK 字体（本平台本地优先部署，桌面端均具备）。
 * 与 run_command + Python（matplotlib/PIL 高级路线）并存。
 *
 * 仅 full 权限档装配（写沙箱文件），与 prompt 宣称同源。
 */

const ASSETS_DIR = "assets";

export function buildGenerateImageTool(sandboxDir: string) {
  return zodTool({
    description:
      "把 SVG 矢量描述渲染为 PNG 配图并保存到沙箱 assets/ 目录（供幻灯片 spec 配图页引用）。" +
      "适合绘制图示/插画/装饰图形：用 SVG 元素（rect/circle/path/text/gradient）描述构图，" +
      "根元素需声明 width/height。生成后引用该路径并重新编译。",
    inputSchema: z.object({
      name: z
        .string()
        .describe('图片文件名（不含扩展名），如 "arch-diagram"；重名会覆盖'),
      svg: z.string().describe("完整的 SVG 标记（以 <svg ...> 开头，根元素含 width/height 属性）"),
      width: z
        .number()
        .optional()
        .describe("输出宽度（像素，缺省按 SVG 声明尺寸渲染，文字矢量清晰）"),
    }),
    execute: async ({ name, svg, width }) => {
      try {
        if (!svg.includes("<svg")) {
          return toolFailure("generate_image", "svg 参数必须以 <svg> 开头的完整标记");
        }
        const slug =
          name.replace(/[^\w\u4e00-\u9fff-]+/g, "-").replace(/-{2,}/g, "-") || "image";
        const relPath = `${ASSETS_DIR}/${slug}.png`;
        const target = assertSafePath(sandboxDir, relPath);
        await fs.mkdir(path.join(sandboxDir, ASSETS_DIR), { recursive: true });
        // SVG 无固有时按 72dpi 栅格；width 参数经密度放大保持文字/线条清晰
        const density = width ? Math.max(72, Math.round((width / 1280) * 144)) : 144;
        const out = await (await loadSharp())(Buffer.from(svg), { density })
          .resize(width || undefined, undefined, { fit: "inside" })
          .png()
          .toBuffer();
        await fs.writeFile(target, out);
        return {
          success: true,
          path: relPath,
          bytes: out.byteLength,
          hint: `在 spec 配图页引用：{ "layout": "image", "image": { "src": "${relPath}" } }，然后调用 compile_deck 重新生成产物`,
        };
      } catch (err) {
        // AbortError 必须透传（取消语义优先于错误收敛）
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "generate_image",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}
