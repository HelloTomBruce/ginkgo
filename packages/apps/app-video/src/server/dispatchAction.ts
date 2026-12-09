import path from "node:path";
import {
  toolFailure,
  type AppActionContext,
} from "@ginkgolab/app-sdk";
import { runHyperframes } from "../cliBridge";
import {
  ensurePreviewLink,
  previewSessionOutputTail,
  stopPreviewSession,
} from "./previewSession";
import { resolveProjectDir, resolveSandboxDir, safeProjectDir } from "./tools";
import { getRenderStatus } from "./renderJobs";
import {
  listProjectVariables,
  saveProjectVariables,
  VariableSaveError,
  type VariableUpdate,
} from "./compositionVars";
import { buildSemanticLabels, listVideoRenders, listVideoSnapshots } from "./artifacts";
import { readProjectRegistry } from "./projectRegistry";

/**
 * 应用动作分发网关（宿主 POST /api/apps/video/action 校验后转发）。
 *
 * MVP 动作面：时间线结构查询、工程列表、渲染产物列表——工作台/对话侧的
 * 只读交互；写面动作（渲染触发的轮询/取消、preview 链接）随工作台组件
 * （TASK-043）扩展。命令分发模式：返回值直接 JSON 回包。
 */
export async function dispatchVideoAction(
  action: string,
  payload: Record<string, unknown>,
  ctx: AppActionContext
): Promise<unknown> {
  const sandboxDir = resolveSandboxDir(ctx);
  // 工程选择器透传（TASK-055）：工作台选中目标工程；缺省 undefined = 现有
  // 自动定位语义（最近修改优先），对话侧与旧客户端零感知
  const project =
    typeof payload?.project === "string" && payload.project.trim()
      ? payload.project.trim()
      : undefined;

  switch (action) {
    case "video_timeline": {
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const r = await runHyperframes(["timeline", "--json"], {
          cwd,
          timeoutMs: 120_000,
        });
        // 语义标签：文件名 → composition-id · 标题文案（工作台可视化 clip 命名）
        let labels: Record<string, string> = {};
        try {
          labels = buildSemanticLabels(cwd);
        } catch {
          // 标签构建失败不影响时间线本体
        }
        return { ok: true, cwd, labels, output: r.stdout };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "video_timeline",
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    case "video_list_projects": {
      // 工程清单 = projects.json 登记真相（LLM 语义化登记，TASK-056）：
      // 条目缺文件系统支撑时进 missing（UI 可提示），不在清单内
      const { projects, missing } = readProjectRegistry(sandboxDir);
      return {
        ok: true,
        projects: projects.map((p) => ({
          dir: p.dir,
          title: p.title ?? p.dir,
          ...(p.note ? { note: p.note } : {}),
        })),
        ...(missing.length > 0 ? { missing } : {}),
      };
    }

    case "video_list_renders": {
      const renders = listVideoRenders(sandboxDir);
      return {
        ok: true,
        // 工程选择器过滤：选中工程时只回该工程产物（path 为沙箱相对路径）
        renders: project ? renders.filter((r) => r.path?.startsWith(`${project}/`)) : renders,
      };
    }

    case "video_list_snapshots": {
      // 预览阶梯 L3 故事板数据源：关键帧 PNG（工作台「故事板」Tab 消费）
      const snapshots = listVideoSnapshots(sandboxDir);
      return {
        ok: true,
        snapshots: project
          ? snapshots.filter((s) => s.path?.startsWith(`${project}/`))
          : snapshots,
      };
    }

    case "video_preview_link": {
      // L4 活预览：会话级预览服务（复用既有实例）。cwd 必须是工程目录（含
      // index.html），否则 CLI 报 No composition found；project 由服务端解析
      //（工程真相归服务端，客户端不再自行拼 fragment）
      const cwd = safeProjectDir(sandboxDir, project);
      const link = await ensurePreviewLink(ctx.sessionId, cwd);
      if (link) return { ok: true, url: link.url, project: link.project };
      const tail = previewSessionOutputTail(ctx.sessionId);
      return {
        ok: false,
        error: `预览服务未产出链接${tail ? `：${tail}` : "（启动超时，30s 内 wrapper 未报告状态）"}`,
      };
    }

    case "video_preview_stop": {
      await stopPreviewSession(ctx.sessionId, resolveProjectDir(sandboxDir));
      return { ok: true, message: "预览服务已停止" };
    }

    case "video_check": {
      // cwd 必须是工程目录（含 index.html），与 timeline/preview 同源定位
      const cwd = safeProjectDir(sandboxDir, project);
      try {
        const r = await runHyperframes(["check", "--json"], {
          cwd,
          timeoutMs: 180_000,
        });
        return { ok: true, cwd, output: r.stdout };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        const e = err as { stdout?: string; message?: string };
        if (e?.stdout) return { ok: false, cwd, output: e.stdout };
        return toolFailure("video_check", e?.message ?? String(err));
      }
    }

    case "video_render_status": {
      const jobId = String(payload?.jobId ?? "");
      return getRenderStatus(ctx.sessionId, jobId);
    }

    case "video_list_variables": {
      // G2b 变量表单数据源：扫描工程 data-composition-variables 声明（只读）
      try {
        const cwd = safeProjectDir(sandboxDir, project);
        const { groups, warnings } = listProjectVariables(cwd);
        return { ok: true, project: path.basename(cwd), groups, warnings };
      } catch (err: unknown) {
        return toolFailure(
          "video_list_variables",
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    case "video_save_variables": {
      // G2b 确定性写回：改变量 default 零 LLM 往返；成功后自动对受影响合成
      // re-snapshot（新 PNG 拷入 storyboard/，故事板 Tab 同步刷新）
      const cwd = safeProjectDir(sandboxDir, project);
      const raw = payload?.updates;
      const updates: VariableUpdate[] = Array.isArray(raw) ? (raw as VariableUpdate[]) : [];
      try {
        const r = await saveProjectVariables({
          projectDir: cwd,
          project: path.basename(cwd),
          updates,
        });
        return { ok: true, ...r };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        const status = err instanceof VariableSaveError ? err.status : 500;
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message, status };
      }
    }

    default:
      return toolFailure(`video:${action}`, `未知动作: ${action}`);
  }
}
