/**
 * web_search 后端适配器：端点/key 全配置驱动，代码零厂商语义
 * （平台「数据源零硬编码」红线同构——未配置即不装配 web_search）。
 *
 * 适配契约（自建代理/SearXNG 包装层等实现同一形状即可接入）：
 *   POST { endpoint }
 *   body: { query: string, maxResults: number }
 *   200 JSON: { results: [{ title: string, url: string, snippet?: string }] }
 * key 不落配置文件：配置给环境变量名（apiKeyEnv），执行期从宿主环境读取。
 */

export interface SearchBackendConfig {
  /** 满足上述适配契约的 HTTP(S) 端点 */
  endpoint: string;
  /** 承载后端凭据的环境变量名（凭据不落盘；缺省无鉴权） */
  apiKeyEnv?: string;
  /** 附加请求头（如 X-Api-Key 直填场景；与 apiKeyEnv 互斥使用亦可共存） */
  headers?: Record<string, string>;
  /** 缺省返回条数（缺省 8，上限 20） */
  defaultMaxResults?: number;
  /** 响应中结果数组的字段路径（缺省 "results"，适配非标后端） */
  resultsPath?: string;
  /** 超时毫秒（缺省 12000） */
  timeoutMs?: number;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export class SearchBackendError extends Error {
  constructor(
    readonly code: "MISSING_KEY" | "TIMEOUT" | "BAD_RESPONSE" | "FETCH_FAILED",
    message: string
  ) {
    super(message);
    this.name = "SearchBackendError";
  }
}

const DEFAULT_MAX_RESULTS = 8;
const MAX_RESULTS_CAP = 20;
const DEFAULT_TIMEOUT_MS = 12_000;

function readResultsPath(payload: unknown, path: string): unknown {
  let cur: unknown = payload;
  for (const key of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function normalizeHits(raw: unknown): SearchHit[] {
  if (!Array.isArray(raw)) return [];
  const hits: SearchHit[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === "string" ? rec.url : "";
    if (!url) continue;
    hits.push({
      title: typeof rec.title === "string" ? rec.title : url,
      url,
      snippet: typeof rec.snippet === "string" ? rec.snippet : "",
    });
  }
  return hits;
}

export async function searchWeb(
  query: string,
  config: SearchBackendConfig,
  fetchImpl: typeof fetch = fetch
): Promise<SearchHit[]> {
  const maxResults = Math.min(config.defaultMaxResults ?? DEFAULT_MAX_RESULTS, MAX_RESULTS_CAP);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(config.headers ?? {}),
  };
  if (config.apiKeyEnv) {
    const key = process.env[config.apiKeyEnv];
    if (!key) {
      throw new SearchBackendError(
        "MISSING_KEY",
        `搜索后端凭据缺失：环境变量 ${config.apiKeyEnv} 未设置（凭据按约定只存宿主环境，不落配置文件）`
      );
    }
    headers.authorization = `Bearer ${key}`;
  }

  let res: Response;
  try {
    res = await fetchImpl(config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, maxResults }),
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new SearchBackendError("TIMEOUT", `搜索后端超时（>${config.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms）`);
    }
    throw new SearchBackendError(
      "FETCH_FAILED",
      `搜索后端网络错误：${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (res.status >= 400) {
    throw new SearchBackendError("BAD_RESPONSE", `搜索后端 HTTP ${res.status}`);
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new SearchBackendError("BAD_RESPONSE", "搜索后端响应不是合法 JSON");
  }
  const raw = readResultsPath(payload, config.resultsPath ?? "results");
  return normalizeHits(raw);
}
