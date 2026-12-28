import {
  describeDynamicSource,
  type DatasourceManager,
} from "../manager";
import { isDbType, type DynamicSourceConfig } from "../config";
import {
  FILE_SOURCE_MAX_BYTES,
  isSupportedUpload,
  type FileSourceUpload,
} from "../connectors/file/fileStore";
import {
  getDefaultCrossSourceRegistry,
  validateMappings,
  type CrossSourceRegistry,
} from "../crossSource";
import { getDistinctValues } from "../distinctValues";
import {
  normalizeProfileDepth,
  primeProfileDepth,
  resolveProfileDepthForSource,
  type SchemaProfileDepth,
} from "../schema/card";

/**
 * 数据源能力 HTTP 面工厂（单一应用模型迁移 Phase 3，§4.1）。
 *
 * 宿主 `/api/datasources/*` 与 `/api/cross-source/*` 路由坍缩为薄壳挂载：
 * 业务校验与编排全部在本工厂（数据源能力语义归属 L2，原宿主路由内联实现
 * 与 analytics 的跨源厚路由一并收回）。鉴权由宿主 middleware 统一拦截 /api/*。
 *
 * 形态对齐 app-sdk 计划中的 httpHandlers 接缝（method + pattern + handler）：
 * Phase 5 接缝落地时本工厂可直接改造为 handlers 清单供应商。
 *
 * 路由面（subpath 相对命名空间根）：
 *   GET    /                          全部源 + 健康 + features（crossSource 能力开关）
 *   POST   /                          新建（校验 400 / id 重复 409 / 成功 201）
 *   PATCH  /:id                       部分更新（成功后关闭旧连接重建）
 *   DELETE /:id                       删除（file 源顺带清理灌库文件）
 *   GET    /:id/schema-card           结构卡详情（未建卡 404 + pending 语义；响应透出 profileMode/coverage）
 *   POST   /:id/schema-card/refresh   手动重建（202 后台串行链；可选 body.profileDepth 三档画像；
 *                                     响应体带 jobId+jobStatus+job 快照——TASK-128）
 *   GET    /:id/schema-card/job       当前/最近一次 refresh job 状态（TASK-128；无记录 404）
 *   POST   /:id/schema-card/job/cancel 取消进行中的 refresh job（可选 body.jobId 定点取消；
 *                                     AbortSignal 打断在飞 statement + 停后续队列——TASK-128）
 *   GET    /:id/distinct?field&table  字段去重值（筛选器选项，TTL 缓存）
 *   POST   /:id/file                  文件源上传灌库（multipart，覆盖语义）
 *   GET    /:id/file                  文件源 manifest
 *   GET    /cross-source（handleCrossSource）跨源映射清单 + 激活态
 *   PUT    /cross-source（handleCrossSource）整份替换映射清单
 */

export interface DatasourceHttpDeps {
  /** 数据源管理器（宿主组合根单例注入；安装/CLI 形态自建注入） */
  datasources: DatasourceManager;
  /** 跨源映射注册表（缺省默认单例，随存储根解析配置） */
  crossSourceRegistry?: CrossSourceRegistry;
}

export interface DatasourceHttpHandlers {
  /**
   * `/api/datasources` 命名空间挂载：method + subpath（相对命名空间根，
   * 如 ""、"/{id}"、"/{id}/file"）+ 原始 Request（query/body 原样消费；
   * 无请求体的方法可省略）。
   */
  handleDatasources(
    method: string,
    subpath: string,
    request?: Request
  ): Promise<Response>;
  /** `/api/cross-source` 命名空间挂载（GET / PUT） */
  handleCrossSource(method: string, request?: Request): Promise<Response>;
}

export function createDatasourceHttpHandlers(
  deps: DatasourceHttpDeps
): DatasourceHttpHandlers {
  const { datasources } = deps;
  const registry = deps.crossSourceRegistry ?? getDefaultCrossSourceRegistry();

  return {
    async handleDatasources(method, subpath, request) {
      const path = subpath.replace(/\/+$/, "") || "/";
      const segments = path === "/" ? [] : path.slice(1).split("/");
      const req = request ?? new Request("http://ginkgo.local/datasources");
      try {
        switch (segments.length) {
          case 0:
            if (method === "GET") return listDatasources();
            if (method === "POST") return createDatasource(req);
            break;
          case 1: {
            const id = decodeURIComponent(segments[0]);
            if (method === "PATCH") return patchDatasource(id, req);
            if (method === "DELETE") return deleteDatasource(id);
            break;
          }
          case 2: {
            const id = decodeURIComponent(segments[0]);
            const leaf = segments[1];
            if (leaf === "schema-card" && method === "GET") {
              return getSchemaCard(id);
            }
            if (leaf === "distinct" && method === "GET") {
              return getDistinct(id, req);
            }
            if (leaf === "file") {
              if (method === "POST") return uploadFiles(id, req);
              if (method === "GET") return getFilesManifest(id);
            }
            break;
          }
          case 3: {
            const id = decodeURIComponent(segments[0]);
            if (segments[1] === "schema-card" && segments[2] === "refresh" && method === "POST") {
              return refreshSchemaCard(id, req);
            }
            if (segments[1] === "schema-card" && segments[2] === "job" && method === "GET") {
              return getRefreshJob(id);
            }
            break;
          }
          case 4: {
            const id = decodeURIComponent(segments[0]);
            if (
              segments[1] === "schema-card" &&
              segments[2] === "job" &&
              segments[3] === "cancel" &&
              method === "POST"
            ) {
              return cancelRefreshJob(id, req);
            }
            break;
          }
        }
        return Response.json(
          { error: `不支持的数据源路由: ${method} ${path}` },
          { status: 404 }
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 500 });
      }
    },

    async handleCrossSource(method, request) {
      try {
        if (method === "GET") return listCrossSource();
        if (method === "PUT") return replaceCrossSource(request ?? new Request("http://ginkgo.local/cross-source", { method: "PUT" }));
        return Response.json(
          { error: `不支持的跨源路由: ${method}` },
          { status: 404 }
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 500 });
      }
    },
  };

  // ---------- /api/datasources ----------

  /** GET / — 全部源 + 实时健康 + features（永不回传明文 token 与连接串密码） */
  async function listDatasources(): Promise<Response> {
    const sources = datasources.list();
    const entries = await Promise.all(
      sources.map(async (s) => {
        const conf = datasources.get(s.id);
        const health = conf
          ? await datasources.health(conf).catch(() => ({
              ok: false,
              latencyMs: 0,
              error: "probe crashed",
            }))
          : { ok: false, latencyMs: 0, error: "unknown datasource" };
        return [s.id, health] as const;
      })
    );
    const enabledIds = sources
      .filter((s) => s.enabled !== false)
      .map((s) => s.id);
    const features = {
      // 跨源联合分析：映射存在且双侧源当前激活才开启（数据驱动，零硬编码）
      crossSource: registry.resolveCrossSourcePairs(enabledIds).length > 0,
    };
    return Response.json({
      sources,
      health: Object.fromEntries(entries),
      features,
    });
  }

  /** POST / — 新建（db / file 源） */
  async function createDatasource(request: Request): Promise<Response> {
    const body = await request.json().catch(() => null);
    const verdict = datasources.validate(body);
    if (!verdict.ok) {
      return Response.json({ errors: verdict.errors }, { status: 400 });
    }
    if (datasources.get(verdict.config.id)) {
      return Response.json(
        { error: `id 已存在: ${verdict.config.id}` },
        { status: 409 }
      );
    }
    datasources.upsert(verdict.config);
    return Response.json(
      { source: describeDynamicSource(verdict.config) },
      { status: 201 }
    );
  }

  /** PATCH /:id — 部分更新（成功后关闭旧连接按新配置重建） */
  async function patchDatasource(id: string, request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    const existing = datasources.get(id);
    if (!existing) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }

    const merged: DynamicSourceConfig = {
      ...existing,
      ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(existing.kind === "db" &&
      typeof body.connectionString === "string"
        ? { connectionString: body.connectionString }
        : {}),
      ...(existing.kind === "db" && isDbType(body.dbType)
        ? { dbType: body.dbType }
        : {}),
    };

    const verdict = datasources.validate(merged);
    if (!verdict.ok) {
      return Response.json({ errors: verdict.errors }, { status: 400 });
    }
    datasources.upsert(verdict.config);
    await datasources.close(id).catch(() => {});
    return Response.json({ source: describeDynamicSource(verdict.config) });
  }

  /** DELETE /:id — 删除任意源并关闭其缓存连接 */
  async function deleteDatasource(id: string): Promise<Response> {
    const existing = datasources.get(id);
    if (!existing) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    datasources.delete(id);
    await datasources.close(id).catch(() => {});
    if (existing.kind === "file") {
      await datasources.removeFiles(id).catch(() => {});
    }
    return new Response(null, { status: 204 });
  }

  /** GET /:id/schema-card — 结构卡详情（未建卡 404 + pending 语义区分） */
  async function getSchemaCard(id: string): Promise<Response> {
    const source = datasources.get(id);
    if (!source) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    const got = await datasources.getSchemaCard(id);
    if (!got) {
      return Response.json(
        { error: `结构卡尚未生成: ${id}`, pending: true },
        { status: 404 }
      );
    }
    return Response.json({
      card: got.card,
      generatedAt: got.card.generatedAt,
      stale: got.stale,
      // 画像口径透出（TASK-127）：profileMode（legacy = v1 旧卡无分档字段）
      // 与 per-table coverage 均随 card 载荷下发（card.profileCoverage）
      profileMode: got.card.profileMode ?? "legacy",
      coverage: got.card.profileCoverage ?? [],
    });
  }

  /**
   * POST /:id/schema-card/refresh — 手动重建（202，后台串行链不阻塞响应）。
   * 可选 JSON body { profileDepth }（TASK-127）：metadata/bounded-sample/deep
   * 三档显式选择（deep 全量精确聚合只在此显式传入时执行）；缺省按源类型
   * 默认档（D4：远端 metadata / 本地 bounded-sample）。档位经 primed 通道
   * 穿线到采集器（manager.refreshSchemaCard 签名冻结，最小 diff 边界）。
   *
   * TASK-128：job 状态协议——refresh 同步创建 job（每源单飞 + 取代 pending），
   * 202 响应体带 jobId+jobStatus+job 快照；后续经 GET /:id/schema-card/job 轮询。
   */
  async function refreshSchemaCard(id: string, request?: Request): Promise<Response> {
    const source = datasources.get(id);
    if (!source) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    // 显式档位解析：body 缺省/无 JSON → null（按源默认档）；非法值 → 400
    const body = await request?.json().catch(() => null);
    const explicit: SchemaProfileDepth | null = normalizeProfileDepth(
      (body as Record<string, unknown> | null)?.profileDepth
    );
    const hasExplicit = body !== null && typeof body === "object" && "profileDepth" in body;
    if (hasExplicit && explicit === null) {
      return Response.json(
        { error: "非法 profileDepth（合法值：metadata | bounded-sample | deep）" },
        { status: 400 }
      );
    }
    if (explicit) {
      primeProfileDepth(id, explicit);
    }
    const effective = resolveProfileDepthForSource(source, explicit);
    // 后台重建：失败只进服务端日志（熔断状态由 manager 内部管理）。
    // job 在 refresh 调用内同步创建，返回后即时可读（202 不等构建）。
    datasources.refreshSchemaCard(id).catch((err: unknown) => {
      console.warn(
        `[schema-card] 手动刷新失败（${id}）:`,
        err instanceof Error ? err.message : err
      );
    });
    const job = datasources.getSchemaCardJob(id);
    return Response.json(
      {
        accepted: true,
        id,
        profileDepth: effective,
        jobId: job?.jobId ?? null,
        jobStatus: job?.status ?? null,
        job: job ?? null,
      },
      { status: 202 }
    );
  }

  /**
   * GET /:id/schema-card/job — 当前/最近一次 refresh job 状态（TASK-128）。
   * 内存态协议：进程重启后无记录 → 404 + noJob（UI 据此呈现 stale，不跨重启恢复）。
   */
  async function getRefreshJob(id: string): Promise<Response> {
    if (!datasources.get(id)) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    const job = datasources.getSchemaCardJob(id);
    if (!job) {
      return Response.json(
        { error: `无刷新作业记录: ${id}`, noJob: true },
        { status: 404 }
      );
    }
    return Response.json({ job });
  }

  /**
   * POST /:id/schema-card/job/cancel — 取消进行中的 refresh job（TASK-128）。
   * AbortSignal 传导 executor：取消覆盖正在执行的 statement 与后续队列；
   * 已完成表保留 coverage、未完成标 cancelled。可选 body.jobId 定点取消
   * （仅取消该 job；不匹配任何活动 job → 409）；缺省取消全部活动 job
   * （running + 后续队列）。无进行中 job → 404 + noActiveJob。
   */
  async function cancelRefreshJob(id: string, request?: Request): Promise<Response> {
    if (!datasources.get(id)) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    const body = await request?.json().catch(() => null);
    const requestedJobId =
      body !== null && typeof body === "object"
        ? (body as Record<string, unknown>).jobId
        : undefined;
    const current = datasources.getSchemaCardJob(id);
    const active =
      current !== null &&
      (current.status === "pending" || current.status === "running");
    if (!active || !current) {
      return Response.json(
        { error: `无进行中的刷新作业: ${id}`, noActiveJob: true },
        { status: 404 }
      );
    }
    const cancelled = datasources.cancelSchemaCardJob(
      id,
      typeof requestedJobId === "string" ? requestedJobId : undefined
    );
    if (!cancelled) {
      return Response.json(
        {
          error: `jobId 不匹配任何活动作业: ${String(requestedJobId)}（当前 ${current.jobId}）`,
          jobId: current.jobId,
        },
        { status: 409 }
      );
    }
    return Response.json({
      cancelled: true,
      job: datasources.getSchemaCardJob(id),
    });
  }

  /** GET /:id/distinct — 字段去重值（筛选器选项；400/404/422/502 语义映射） */
  async function getDistinct(id: string, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const field = url.searchParams.get("field") ?? "";
    const table = url.searchParams.get("table") ?? "";
    if (!field || !table) {
      return Response.json(
        { error: "缺少必填参数：field 与 table" },
        { status: 400 }
      );
    }

    const verdict = await getDistinctValues(datasources, id, field, table);
    if (!verdict.ok) {
      switch (verdict.reason) {
        case "invalid-params":
          return Response.json(
            { error: `参数形态不合法: ${verdict.detail ?? ""}` },
            { status: 400 }
          );
        case "source-unavailable":
          return Response.json(
            { error: `数据源不可用: ${verdict.detail ?? id}（不存在/停用/连接失败）` },
            { status: 404 }
          );
        case "unsupported":
          return Response.json({
            values: [],
            truncated: false,
            cached: false,
            note: verdict.detail,
          });
        case "query-failed":
          return Response.json(
            { error: `去重查询失败: ${verdict.detail ?? ""}` },
            { status: 502 }
          );
      }
    }

    return Response.json({
      values: verdict.values,
      truncated: verdict.truncated,
      cached: verdict.cached,
    });
  }

  /** POST /:id/file — 文件源上传灌库（multipart；完整覆盖语义，失败旧数据保留） */
  async function uploadFiles(id: string, request: Request): Promise<Response> {
    const source = datasources.get(id);
    if (!source) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    if (source.kind !== "file") {
      return Response.json(
        { error: `数据源 ${id} 不是文件类型，无法上传文件` },
        { status: 400 }
      );
    }

    const form = await request.formData().catch(() => null);
    if (!form) {
      return Response.json(
        { error: "请求必须是 multipart/form-data" },
        { status: 400 }
      );
    }
    const files = form.getAll("files").filter((f): f is File => f instanceof File);
    if (files.length === 0) {
      return Response.json(
        { error: "缺少上传文件（字段名 files）" },
        { status: 400 }
      );
    }

    const uploads: FileSourceUpload[] = [];
    for (const file of files) {
      if (!isSupportedUpload(file.name)) {
        return Response.json(
          {
            error: `不支持的文件类型: ${file.name}（仅 .csv / .xlsx / .parquet / .json / .ndjson）`,
          },
          { status: 400 }
        );
      }
      if (file.size > FILE_SOURCE_MAX_BYTES) {
        return Response.json(
          {
            error: `文件超过大小限制: ${file.name}（上限 ${FILE_SOURCE_MAX_BYTES / 1024 / 1024}MB）`,
          },
          { status: 413 }
        );
      }
      const data = Buffer.from(await file.arrayBuffer());
      const sniffError = sniffContent(file.name, data);
      if (sniffError) {
        return Response.json(
          { error: `${file.name}: ${sniffError}` },
          { status: 400 }
        );
      }
      uploads.push({ name: file.name, data });
    }

    // 灌库失败（坏文件等）：400 + 错误信息（旧数据保留——manager 覆盖语义保证）
    let manifest;
    try {
      manifest = await datasources.ingestFiles(id, uploads);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 400 });
    }
    return Response.json({ manifest }, { status: 201 });
  }

  /** GET /:id/file — 文件源 manifest（未上传过时 manifest 为 null） */
  async function getFilesManifest(id: string): Promise<Response> {
    if (!datasources.get(id)) {
      return Response.json({ error: `数据源不存在: ${id}` }, { status: 404 });
    }
    const manifest = await datasources.filesManifest(id);
    return Response.json({ manifest });
  }

  // ---------- /api/cross-source ----------

  /** 跨源设置分区取数载荷（与 /api/datasources 的 features.crossSource 同一判定） */
  function buildCrossSourcePayload(): Response {
    const sources = datasources.list();
    const enabledIds = sources
      .filter((s) => s.enabled)
      .map((s) => s.id);
    return Response.json({
      mappings: registry.listMappings(),
      sources: sources.map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
      })),
      active: registry.resolveCrossSourcePairs(enabledIds).length > 0,
    });
  }

  /** GET — 映射清单 + 源建议 + 激活态 */
  function listCrossSource(): Response {
    try {
      return buildCrossSourcePayload();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 500 });
    }
  }

  /** PUT — 整份替换映射清单（校验 400 / 落盘失败 500） */
  async function replaceCrossSource(request: Request): Promise<Response> {
    try {
      const body = (await request.json().catch(() => null)) as {
        mappings?: unknown;
      } | null;
      if (!body || typeof body !== "object" || !("mappings" in body)) {
        return Response.json(
          { errors: ["请求体必须包含 mappings 数组"] },
          { status: 400 }
        );
      }
      const verdict = validateMappings(body.mappings);
      if (!verdict.ok) {
        return Response.json({ errors: verdict.errors }, { status: 400 });
      }
      registry.replaceMappings(verdict.mappings);
      return buildCrossSourcePayload();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 500 });
    }
  }
}

/** 内容嗅探：xlsx=ZIP 头（PK）、parquet=PAR1 魔数、json/ndjson=首个非空白字符 [/{ 且无 NUL、csv=文本无 NUL */
function sniffContent(name: string, data: Buffer): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) {
      return "内容不是合法的 xlsx（缺少 ZIP 文件头）";
    }
    return null;
  }
  if (lower.endsWith(".parquet")) {
    // Parquet 魔数 PAR1（0x50 0x41 0x52 0x31）
    if (
      data.length < 4 ||
      data[0] !== 0x50 ||
      data[1] !== 0x41 ||
      data[2] !== 0x52 ||
      data[3] !== 0x31
    ) {
      return "内容不是合法的 parquet（缺少 PAR1 魔数）";
    }
    return null;
  }
  if (lower.endsWith(".json") || lower.endsWith(".ndjson")) {
    const head = data.subarray(0, 8192);
    if (head.includes(0)) {
      return "内容不是合法 JSON 文本（检测到二进制字节）";
    }
    const first = head.toString("utf-8").trimStart().charAt(0);
    if (first !== "[" && first !== "{") {
      return "内容不是合法 JSON（首个非空白字符应为 [ 或 {）";
    }
    return null;
  }
  if (lower.endsWith(".csv")) {
    const head = data.subarray(0, 8192);
    if (head.includes(0)) {
      return "内容不是合法 CSV 文本（检测到二进制字节）";
    }
    return null;
  }
  return null;
}
