import path from "node:path";
import fs from "node:fs/promises";
import { toolFailure, type AppActionContext, type AppServerContext } from "@ginkgolab/app-sdk";
import type { Tool } from "ai";
import { createAppLogger } from "@ginkgolab/app-sdk/logger";
import { composeCapabilityTools } from "@ginkgolab/app-kit";
import { createBrowserTools } from "@ginkgolab/browser";
import type { BrowserToolsPackage } from "@ginkgolab/browser";
import { checkDiagramHealth } from "@ginkgolab/diagram";
import { createUseSkillTool } from "@ginkgolab/skills";
import { generalSkillsResolver } from "./skills";
import type { WebSearchConfig } from "@ginkgolab/web";
import type { AppHealthCheckResult } from "@ginkgolab/app-sdk";

/** S4 应用日志（NDJSON → logs/apps/general.log，10MB×5 轮转）：健康降级与动作分发留痕 */
const logger = createAppLogger({ appId: "general" });

/**
 * 通用助手的沙箱与浏览器工具装配（运行时实现，仅服务端经 `@ginkgolab/app-general/server`
 * 入口消费——宿主组合根 runtimeServers 注入；不得进应用包主入口，否则 Node
 * 内置模块泄漏进客户端 bundle）。
 *
 * 1. 消费平台 ginkgo-sandbox 能力包（默认五件套 = read/edit/write/bash + list_dir 目录浏览）。
 * 2. 消费平台 ginkgo-browser 能力包（基于 dsh-browser-view 的工业级 Playwright 自动化工具）。
 * 宿主经 ctx.workspace 注入沙箱目录；缺失时降级进程内默认沙箱。
 *
 * mode 联动权限（应用策略，能力包只提供档位）：plan 阶段收敛为只读
 * （沙箱禁止写文件/执行命令，浏览器仅支持打开/截图/探查无写副作用操作）；
 * 写入、命令执行与网页交互在方案经用户确认（execute/direct 请求）后解锁。
 */
/**
 * 工作区根目录（仅作 `ctx.workspace` 缺失时的兜底）。
 *
 * 存储根可能被显式配置或宿主引导（`GINKGO_RESOLVED_HOME`）外移；应用包禁止
 * import 宿主模块，故经环境变量契约对齐，避免兜底路径仍写 cwd 造成分裂存储。
 */
function resolveWorkspaceRoot(appDir: string): string {
  const explicit =
    process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
  if (explicit) return path.join(path.resolve(explicit), "data", "workspaces", appDir);
  const resolved = process.env.GINKGO_RESOLVED_HOME?.trim();
  if (resolved) return path.join(path.resolve(resolved), "data", "workspaces", appDir);
  return path.join(process.cwd(), "data", "workspaces", appDir);
}

/**
 * web 搜索后端配置（config/web.json，端点全配置驱动——数据源零硬编码红线；
 * 文件缺省不存在 → 只装配 web_fetch）。凭据不落文件：配置里只给 apiKeyEnv
 * 环境变量名，执行期从宿主环境读取（@ginkgolab/web 适配契约见其 README）。
 * 供 getGeneralTools（工具面）与 install 接缝（prompt 面的 hasSearch 同源）
 * 两处消费——评审 O2 同源化后「prompt 宣称的能力 = 实际装配的工具」。
 * 30s TTL memo：同请求内 prompt+tools 各读一次、多请求扇出不重复打盘；
 * 配置改动最迟 30s 生效（本就是可选态，不强求即时）。
 */
let webSearchMemo: { at: number; value: WebSearchConfig | undefined } | null = null;

export async function loadWebSearchConfig(): Promise<WebSearchConfig | undefined> {
  if (webSearchMemo && Date.now() - webSearchMemo.at < 30_000) {
    return webSearchMemo.value;
  }
  const explicit = process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
  const resolved = process.env.GINKGO_RESOLVED_HOME?.trim();
  const roots = [explicit, resolved, process.cwd()].filter(Boolean) as string[];
  let result: WebSearchConfig | undefined;
  for (const root of roots) {
    try {
      const raw = await fs.readFile(
        path.join(path.resolve(root), "config", "web.json"),
        "utf-8"
      );
      const parsed = JSON.parse(raw) as { search?: WebSearchConfig };
      if (parsed?.search?.endpoint) {
        result = parsed.search;
        break;
      }
    } catch {
      // 文件不存在/解析失败 → 视为未配置搜索后端（不静默吞错误日志：本就是可选态）
    }
  }
  webSearchMemo = { at: Date.now(), value: result };
  return result;
}

/**
 * 工具集规格（S1 app-kit 切换）：与 prompt.ts 的能力段声明保持同一组合
 * （sandbox/browser/web/diagram 全开；权限档跟随会话模式，kit 内 permissionForMode）。
 * prompt.ts 是 client-safe 面（不 import kit），同源性由「同一 spec 常量语义 +
 * 同一批包 prompt 构建器」保障；web_search 可用性经 install 接缝注入
 * prompt（评审 O2 同源化——本函数的 extras 与 prompt 的 hasSearch 同一来源）。
 */
export async function getGeneralTools(ctx: AppServerContext) {
  // 沙箱兜底（ctx.workspace 缺失时降级进程内默认沙箱——kit 会校验 spec/声明失配，
  // 兜底保证历史行为不回退）
  const workspace = ctx.workspace ?? {
    appId: ctx.appId ?? "general",
    sessionId: ctx.sessionId,
    sandboxDir: path.join(resolveWorkspaceRoot("general"), ctx.sessionId || "default"),
  };
  const webSearchConfig = await loadWebSearchConfig();
  const kit = await composeCapabilityTools(
    { ...ctx, workspace },
    { sandbox: "full", browser: "core", web: true, diagram: true },
    webSearchConfig ? { webSearch: webSearchConfig } : {}
  );
  // 技能取用工具（docs/skills-mechanism-plan.md）：与 prompt 目录段同一
  // resolver 实例（可见面/正文口径一致）；与 kit 工具平铺合并
  const useSkill = createUseSkillTool({ resolver: generalSkillsResolver() });
  const tools: Record<string, Tool> = { ...kit.tools, use_skill: useSkill };
  return tools;
}

/**
 * 通用助手健康自检（diagram 能力就绪度上报）。
 *
 * diagram 的完整能力边界依赖运行时探测：python3（图源导入增强）与 sharp
 * （PNG 光栅化）。宿主不做外部命令探测，这里经能力包 `checkDiagramHealth`
 * 把探测结果映射为平台健康契约；python 不可用只降级导入（healthy 保持 true）。
 */
export async function checkGeneralHealth(): Promise<AppHealthCheckResult> {
  const health = await checkDiagramHealth();
  if (!health.ok) {
    logger.warn("diagram 能力缺失", { detail: health.detail ?? null });
    return {
      healthy: false,
      status: "missing_deps",
      missingCapabilities: ["diagram"],
      remediationGuide: health.detail ?? "图表能力包资产缺失，请重新安装 @ginkgolab/diagram",
    };
  }
  const notes: string[] = [];
  if (!health.pythonImport) {
    notes.push("未检测到 python3：图源导入（Mermaid/draw.io/Excalidraw/PlantUML → IR）已停用，核心画图与校验不受影响");
  }
  if (!health.pngRasterizer) {
    notes.push("未检测到 sharp：PNG 导出不可用，可先导出 SVG");
  }
  const status = notes.length > 0 ? "degraded" : "ready";
  if (status === "degraded") {
    logger.info("健康降级", { notes });
  }
  return {
    healthy: true,
    status,
    message: notes.length > 0 ? notes.join("；") : undefined,
  };
}

/**
 * 动作分发场景的浏览器工具装配缓存（key = sessionId:workspaceDir）。
 * 三层兜底关系：
 * 1. 本缓存避免重复装配轻量工具定义集合；
 * 2. 底层 dsh-browser 按 session 作用域复用并自持浏览器实例（空闲驱逐）；
 * 3. 会话销毁时宿主经 AppServerContract.onSessionEnd 触发
 *    releaseGeneralSessionResources 显式 dispose + 缓存淘汰。
 * 注意：getGeneralTools（每次 LLM 请求）刻意不 dispose——同一会话跨请求
 * 复用浏览器是有意行为（请求 1 开页、请求 2 截图共享同一实例）。
 */
const actionBrowserToolsCache = new Map<string, BrowserToolsPackage>();

/**
 * 会话终止：释放该会话关联的全部浏览器工具装配（供宿主 onSessionEnd 触发）
 */
export async function releaseGeneralSessionResources(sessionId: string): Promise<void> {
  for (const [key, pkg] of actionBrowserToolsCache) {
    if (!key.startsWith(`${sessionId}:`)) continue;
    actionBrowserToolsCache.delete(key);
    try {
      await pkg.dispose();
    } catch {
      // 释放失败不阻塞会话删除；dsh 空闲驱逐兜底
    }
  }
}

/**
 * AppServerContract.onSessionEnd 组合根接线（宿主 DELETE 会话时触发）
 */
export const onSessionEnd = releaseGeneralSessionResources;

function getActionBrowserTools(sessionId: string, workspaceDir: string): BrowserToolsPackage {
  const key = `${sessionId}:${workspaceDir}`;
  let pkg = actionBrowserToolsCache.get(key);
  if (!pkg) {
    pkg = createBrowserTools({
      sessionId,
      workspaceDir,
      permissionLevel: "full",
      toolset: "core",
      headless: true,
    });
    actionBrowserToolsCache.set(key, pkg);
  }
  return pkg;
}

/**
 * 通用助手自治动作分发网关实现（承接 /api/apps/general/action）
 */
export async function dispatchGeneralAction(
  action: string,
  _payload: Record<string, unknown>,
  ctx: AppActionContext
): Promise<unknown> {
  const workspaceDir = ctx.workspaceDir;
  logger.info("action", { action, sessionId: ctx.sessionId });

  if (action === "browser_status") {
    const screenshotsDir = path.join(workspaceDir, "screenshots");
    const downloadsDir = path.join(workspaceDir, "downloads");

    let screenshots: Array<{ name: string; path: string; updatedAt: number }> = [];
    try {
      const files = await fs.readdir(screenshotsDir, { withFileTypes: true });
      screenshots = await Promise.all(
        files
          .filter((f) => f.isFile() && /\.(png|jpg|jpeg|webp)$/i.test(f.name))
          .map(async (f) => {
            const stat = await fs.stat(path.join(screenshotsDir, f.name));
            return {
              name: f.name,
              path: `screenshots/${f.name}`,
              updatedAt: stat.mtimeMs,
            };
          })
      );
      screenshots.sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      // 目录不存在时静默跳过
    }

    let downloads: Array<{ name: string; path: string; size: number; updatedAt: number }> = [];
    try {
      const files = await fs.readdir(downloadsDir, { withFileTypes: true });
      downloads = await Promise.all(
        files
          .filter((f) => f.isFile())
          .map(async (f) => {
            const stat = await fs.stat(path.join(downloadsDir, f.name));
            return {
              name: f.name,
              path: `downloads/${f.name}`,
              size: stat.size,
              updatedAt: stat.mtimeMs,
            };
          })
      );
      downloads.sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      // 目录不存在时静默跳过
    }

    return {
      status: "ready",
      screenshots,
      downloads,
      hasScreenshots: screenshots.length > 0,
      hasDownloads: downloads.length > 0,
    };
  }

  if (action === "browser_capture_screenshot") {
    try {
      const browserPkg = getActionBrowserTools(ctx.sessionId || "default", workspaceDir);

      const shotTool = browserPkg.tools.browser_screenshot;
      if (!shotTool || typeof shotTool.execute !== "function") {
        throw new Error("未加载 browser_screenshot 工具能力");
      }

      const shotResult = (await shotTool.execute(
        {},
        { messages: [], toolCallId: `manual-shot-${Date.now()}` }
      )) as Record<string, unknown>;

      const rawPath = String(shotResult.path || shotResult.filePath || "");
      const fileName = path.basename(rawPath);
      const relPath = `screenshots/${fileName}`;

      return {
        success: true,
        screenshot: {
          name: fileName,
          path: relPath,
          updatedAt: Date.now(),
        },
      };
    } catch (err) {
      logger.error("browser_capture_screenshot 失败", {
        message: err instanceof Error ? err.message : String(err),
      });
      return toolFailure(null, err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(`Unknown general action: ${action}`);
}
