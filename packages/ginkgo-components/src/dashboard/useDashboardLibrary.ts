"use client";
/**
 * 看板收藏库客户端状态（headless，自宿主 src/hooks/useDashboards 下沉）：
 * 列表 / 收藏 / 重命名 / 删除 / 活看板刷新 / 模板互转的纯数据 CRUD。
 *
 * 为什么独立子出口（./dashboard-library）：本钩子依赖 React 与 fetch——
 * `./dashboard` 主出口是刻意零 node/零 React（服务端 dashboardStore 链消费，
 * 并入会把 React 拉进服务端 bundle）。与 ./dashboard-capture 同款隔离先例。
 *
 * 依赖注入（零宿主 import，依赖单向）：宿主是唯一的组合根——
 * - `baseUrl`：看板产物 REST 宿主地址（宿主经 `dashboardToolbar` 声明解析 +
 *   收敛重试后注入；null = 看板能力整体不可用，全部请求短路）；
 * - `authHeaders`：部署令牌头（宿主 proxy 统一校验）；
 * - `appId`：收藏归属过滤（各应用收藏互不可见）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { setPreviewQueryUrl } from "../charts/chartServices";
import type {
  DashboardQuery,
  DashboardRecord,
  DashboardSummary,
} from "./dashboardTypes";
import type { TransformSpec } from "./transforms";

export interface FavoriteDashboardInput {
  dsl: string;
  /** 产物归属应用 id（缺省由服务端补默认应用） */
  appId?: string;
  title?: string;
  prompt?: string;
  sourceNames?: string[];
  origin?: { sessionId?: string; messageId?: string };
  /** 活看板（P2-A）：生成期捕获的直取数查询与组件绑定；缺省 = 纯快照收藏 */
  queries?: DashboardQuery[];
  bindings?: Record<string, string>;
  /** 派生变换绑定（transform 推测 + 一致性验证通过）；键必 ⊆ bindings 键 */
  transforms?: Record<string, TransformSpec>;
}

export type FavoriteResult = { ok: true } | { ok: false; error: string };

/** 活看板刷新结果：成功附最新摘要与 stale 组件列表；失败附归一文案 */
export type DashboardRefreshResult =
  | { ok: true; summary: DashboardSummary; stale: string[] }
  | { ok: false; error: string };

export interface DashboardLibraryDeps {
  /** 看板 REST 宿主基址；null = 看板功能整体不可用（全部请求短路） */
  baseUrl: string | null;
  /** 收藏归属过滤 */
  appId?: string;
  /** 部署令牌请求头（宿主注入） */
  authHeaders: () => Record<string, string>;
}

/** 错误体归一：优先展开服务端 errors 数组，其次单条 error 文案，兜底状态码文案 */
async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (Array.isArray(errors) && errors.every((e) => typeof e === "string")) {
    return errors.join("；");
  }
  const single = (body as { error?: unknown } | null)?.error;
  if (typeof single === "string" && single.length > 0) return single;
  return `${fallback}（${res.status}）`;
}

export function useDashboardLibrary({ baseUrl, appId, authHeaders }: DashboardLibraryDeps) {
  const [summaries, setSummaries] = useState<DashboardSummary[]>([]);
  // toggleTemplate 的当前形态判定用（state 读取的稳定引用）
  const summariesRef = useRef<DashboardSummary[]>([]);
  useEffect(() => {
    summariesRef.current = summaries;
  }, [summaries]);
  const [loaded, setLoaded] = useState(false);

  // 筛选联动物化端点注入（图表组件包消费；宿主解析就绪后生效）
  useEffect(() => {
    if (!baseUrl) return;
    setPreviewQueryUrl(`${baseUrl}/preview-query`);
  }, [baseUrl]);

  /** 拉取收藏列表（可按归属应用过滤）；失败返回 null（调用方静默降级） */
  const fetchSummaries = useCallback(
    async (callAppId?: string): Promise<DashboardSummary[] | null> => {
      if (!baseUrl) return null;
      try {
        const query = callAppId ? `?appId=${encodeURIComponent(callAppId)}` : "";
        const res = await fetch(`${baseUrl}${query}`, {
          headers: { ...authHeaders() },
          cache: "no-store",
        });
        if (!res.ok) return null;
        const body = await res.json().catch(() => null);
        const list = (body as { dashboards?: unknown } | null)?.dashboards;
        return Array.isArray(list) ? (list as DashboardSummary[]) : null;
      } catch {
        return null;
      }
    },
    [baseUrl, authHeaders]
  );

  // 初始加载/应用切换/宿主就绪：setState 只发生在 promise 回调中，避免
  // effect 内同步 setState 级联渲染。baseUrl 从 null 收敛为 URL 时重拉
  // （挂载时 registry 尚无第三方投影 → 首拉必空，宿主就绪后补拉）
  useEffect(() => {
    let cancelled = false;
    fetchSummaries(appId).then((data) => {
      if (cancelled) return;
      if (data) setSummaries(data);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [appId, baseUrl, fetchSummaries]);

  const refresh = useCallback(async () => {
    const data = await fetchSummaries(appId);
    if (data) setSummaries(data);
    setLoaded(true);
  }, [appId, fetchSummaries]);

  /** 拉取单条完整记录（含 dsl，预览用）；未知/失败返回 null */
  const get = useCallback(
    async (id: string): Promise<DashboardRecord | null> => {
      if (!baseUrl) return null;
      try {
        const res = await fetch(`${baseUrl}/${encodeURIComponent(id)}`, {
          headers: { ...authHeaders() },
          cache: "no-store",
        });
        if (!res.ok) return null;
        const body = await res.json().catch(() => null);
        const record = (body as { dashboard?: unknown } | null)?.dashboard;
        return record !== null &&
          typeof record === "object" &&
          typeof (record as DashboardRecord).dsl === "string"
          ? (record as DashboardRecord)
          : null;
      } catch {
        return null;
      }
    },
    [baseUrl, authHeaders]
  );

  /** 收藏/覆盖收藏；成功后自动刷新列表 */
  const favorite = useCallback(
    async (input: FavoriteDashboardInput): Promise<FavoriteResult> => {
      try {
        if (!baseUrl) return { ok: false, error: "看板功能不可用" };
        const res = await fetch(baseUrl, {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders() },
          body: JSON.stringify(input),
        });
        if (res.status === 201) {
          void refresh();
          return { ok: true };
        }
        return {
          ok: false,
          error: await readErrorMessage(res, "收藏失败"),
        };
      } catch {
        return { ok: false, error: "收藏失败：网络错误" };
      }
    },
    [refresh, baseUrl, authHeaders]
  );

  /** 重命名；成功返回 true 并刷新 */
  const rename = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      if (!baseUrl) return false;
      try {
        const res = await fetch(`${baseUrl}/${encodeURIComponent(id)}`, {
          method: "PUT",
          headers: { "content-type": "application/json", ...authHeaders() },
          body: JSON.stringify({ title }),
        });
        if (!res.ok) return false;
        void refresh();
        return true;
      } catch {
        return false;
      }
    },
    [refresh, baseUrl, authHeaders]
  );

  /** 删除；成功返回 true 并刷新 */
  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      if (!baseUrl) return false;
      try {
        const res = await fetch(`${baseUrl}/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: { ...authHeaders() },
        });
        if (!res.ok) return false;
        void refresh();
        return true;
      } catch {
        return false;
      }
    },
    [refresh, baseUrl, authHeaders]
  );

  /**
   * 活看板数据刷新（P2-A）：POST :id/refresh（零 LLM）。
   * 成功回填摘要（dataUpdatedAt 已由服务端更新）并同步列表；stale 为保留旧数据的
   * 组件 statementId 列表（部分过期）。失败：400 静态快照 / 502 数据源不可用 / 其他。
   */
  const refreshOne = useCallback(
    async (id: string): Promise<DashboardRefreshResult> => {
      if (!baseUrl) return { ok: false, error: "看板功能不可用" };
      try {
        const res = await fetch(`${baseUrl}/${encodeURIComponent(id)}/refresh`, {
          method: "POST",
          headers: { ...authHeaders() },
        });
        if (!res.ok) {
          return { ok: false, error: await readErrorMessage(res, "刷新失败") };
        }
        const body = (await res.json().catch(() => null)) as {
          dashboard?: DashboardSummary;
          stale?: unknown;
        } | null;
        if (!body || !body.dashboard) {
          return { ok: false, error: "刷新失败：响应缺少看板摘要" };
        }
        const stale = Array.isArray(body.stale)
          ? body.stale.filter((s): s is string => typeof s === "string")
          : [];
        const fresh = body.dashboard;
        setSummaries((prev) => prev.map((s) => (s.id === fresh.id ? fresh : s)));
        return { ok: true, summary: fresh, stale };
      } catch {
        return { ok: false, error: "刷新失败：网络错误" };
      }
    },
    [baseUrl, authHeaders]
  );

  /**
   * 存为模板 / 取消模板（M3-4）：save-as-template 切 template；取消走 update kind=favorite。
   * 成功后原位替换摘要（含 kind/templateMeta）。
   */
  const toggleTemplate = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      if (!baseUrl) return { ok: false, error: "看板功能不可用" };
      const current = summariesRef.current.find((s) => s.id === id);
      try {
        const isTemplate = current?.kind === "template";
        const url = isTemplate
          ? `${baseUrl}/${encodeURIComponent(id)}`
          : `${baseUrl}/${encodeURIComponent(id)}/save-as-template`;
        const res = await fetch(url, {
          // 取消模板走 PUT 合并 update（kind=favorite 即显式清空 templateMeta）
          method: isTemplate ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          ...(isTemplate ? { body: JSON.stringify({ kind: "favorite" }) } : { body: "{}" }),
        });
        const body = (await res.json().catch(() => null)) as {
          dashboard?: DashboardSummary;
          error?: string;
          errors?: string[];
        } | null;
        if (!res.ok || !body?.dashboard) {
          return { ok: false, error: body?.error ?? body?.errors?.join("；") ?? "操作失败" };
        }
        setSummaries((prev) => prev.map((s) => (s.id === id ? body.dashboard! : s)));
        return { ok: true };
      } catch {
        return { ok: false, error: "网络错误" };
      }
    },
    [baseUrl, authHeaders]
  );

  /** 用模板新建（M3-4）：from-template 换源重绑定 → 新看板入列表头部 */
  const createFromTemplate = useCallback(
    async (
      templateId: string,
      targetSourceId: string
    ): Promise<{ ok: boolean; error?: string; newId?: string }> => {
      if (!baseUrl) return { ok: false, error: "看板功能不可用" };
      try {
        const res = await fetch(`${baseUrl}/from-template`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ templateId, targetSourceId }),
        });
        const body = (await res.json().catch(() => null)) as {
          dashboard?: DashboardSummary;
          error?: string;
        } | null;
        if (!res.ok || !body?.dashboard) {
          return { ok: false, error: body?.error ?? "用模板新建失败" };
        }
        setSummaries((prev) => [body.dashboard!, ...prev]);
        return { ok: true, newId: body.dashboard.id };
      } catch {
        return { ok: false, error: "网络错误" };
      }
    },
    [baseUrl, authHeaders]
  );

  return {
    summaries,
    loaded,
    refresh,
    get,
    favorite,
    rename,
    remove,
    refreshOne,
    toggleTemplate,
    createFromTemplate,
  };
}
