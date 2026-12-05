/**
 * @ginkgolab/diagram - 能力健康探测
 *
 * 宿主不做外部命令探测（capabilityNegotiator 红线）：由消费本包的应用在
 * `server.healthCheck` 中调用 `checkDiagramHealth()`，把就绪度作为应用数据上报。
 *
 * 三项探测：
 *   - 核心校验链路（TS 实现）：只要求资产目录可定位 —— 平台自带，永远可用；
 *   - python3（diagram_import 可选增强）：真跑一次 `-c "import sys"`，缺了只降级导入；
 *   - PNG 光栅化（可选 sharp）：动态 import 探测，缺了退化为仅导出 .svg/.html。
 */

import fs from "node:fs";
import path from "node:path";
import { resolveDiagramAssetRoot, readTemplateMotion } from "./assetResolver";
import { isPythonAvailable } from "./pythonRunner";
import { extractCanonicalController } from "./checks/selfCheck";

export interface DiagramHealth {
  /** 核心链路（规范检索 / 校验 / SVG 导出）就绪 —— 资产齐全即 true */
  ok: boolean;
  /** python3 可用（diagram_import 增强）；false 时导入工具不装配 */
  pythonImport: boolean;
  /** PNG 光栅化可用（可选依赖 sharp）；false 时退化为仅 svg/html */
  pngRasterizer: boolean;
  /** 规范控制器已随资产就绪（script 契约校验依赖它） */
  canonicalControllerReady: boolean;
  /** 资产定位策略（诊断用） */
  strategy?: string;
  /** 不就绪时的修复建议 */
  detail?: string;
}

async function sharpAvailable(): Promise<boolean> {
  try {
    await import("sharp");
    return true;
  } catch {
    return false;
  }
}

export async function checkDiagramHealth(options: { pythonBin?: string } = {}): Promise<DiagramHealth> {
  try {
    const { root, strategy } = resolveDiagramAssetRoot();
    const templates = ["template.html", "template-dark.html", "template-full.html", "template-motion.html", "template-terminal.html", "icons.html"];
    const missing = templates.filter((name) => !fs.existsSync(path.join(root, "assets", name)));
    if (missing.length > 0) {
      return {
        ok: false,
        pythonImport: false,
        pngRasterizer: false,
        canonicalControllerReady: false,
        strategy,
        detail: `assets/ 缺少 ${missing.join(", ")}；发布产物被裁剪，请重跑资产同步`,
      };
    }
    let canonicalControllerReady = false;
    try {
      extractCanonicalController(readTemplateMotion());
      canonicalControllerReady = true;
    } catch {
      canonicalControllerReady = false;
    }
    const [pythonImport, pngRasterizer] = await Promise.all([
      isPythonAvailable(options.pythonBin),
      sharpAvailable(),
    ]);
    return { ok: canonicalControllerReady, pythonImport, pngRasterizer, canonicalControllerReady, strategy };
  } catch (error) {
    return {
      ok: false,
      pythonImport: false,
      pngRasterizer: false,
      canonicalControllerReady: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
