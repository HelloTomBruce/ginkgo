/**
 * web_fetch 内核：护栏 + 正文提取（领域中立，零厂商语义）。
 *
 * 护栏（全部缺省开启）：
 * 1. 协议白名单：仅 http/https；
 * 2. 私有地址拒绝：localhost/.local 及 IPv4 私有/环回段、IPv6 环回/链路本地/
 *    ULA —— 工具结果是不可信数据，恶意页面可指使模型抓内网端点（SSRF），
 *    平台面板/本地服务必须默认隔绝（不做 DNS rebinding 防护，见 README 局限）；
 * 3. 内容类型白名单：文本类（html/plain/json/xml）——二进制拒绝；
 * 4. 体积上限：Content-Length 预检 + 流式读取硬截断（不整包进内存）；
 * 5. 超时：AbortSignal.timeout。
 *
 * 正文提取：剥 script/style/noscript/template → 块级标签转行 → 去标签 →
 * 实体解码 → 空白折叠。标题取 <title>。
 */

export interface FetchPageOptions {
  /** 超时毫秒（缺省 15000） */
  timeoutMs?: number;
  /** 响应体字节上限（缺省 2MB；Content-Length 预检 + 流式硬截断） */
  maxBytes?: number;
  /** 提取正文后的字符上限（缺省 20000；超出置 truncated） */
  maxChars?: number;
  /** 放行私有/环回地址（缺省 false；仅限用户显式授权的内网抓取场景） */
  allowPrivateHosts?: boolean;
  /** fetch 实现（测试/代理注入；缺省全局 fetch） */
  fetchImpl?: typeof fetch;
}

export interface FetchPageResult {
  /** 最终 URL（跟随重定向后） */
  url: string;
  status: number;
  contentType: string;
  title: string;
  /** 提取正文（已按 maxChars 截断） */
  text: string;
  /** 正文是否被 maxChars 截断 */
  truncated: boolean;
  /** 实际读取字节数 */
  bytes: number;
}

export type FetchPageErrorCode =
  | "INVALID_URL"
  | "PRIVATE_HOST"
  | "TIMEOUT"
  | "FETCH_FAILED"
  | "HTTP_STATUS"
  | "UNSUPPORTED_CONTENT"
  | "TOO_LARGE"
  | "TOO_MANY_REDIRECTS";

export class FetchPageError extends Error {
  constructor(
    readonly code: FetchPageErrorCode,
    message: string
  ) {
    super(message);
    this.name = "FetchPageError";
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 20_000;

const ALLOWED_CONTENT_TYPE_RE =
  /^(text\/(html|plain|xml)|application\/(json|xml|xhtml\+xml))\b/i;

/** 私有/环回地址判定（仅字面量与保留主机名；不追 DNS 解析，见 README 局限） */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host.includes(":")) {
    // IPv6：环回、链路本地 fe80::/10、ULA fc00::/7、未指定 ::
    const bare = host.replace(/^\[|\]$/g, "").replace(/^\./, "");
    if (bare === "::1" || bare === "::") return true;
    if (/^fe[89ab][0-9a-f]:/i.test(bare) || /^f[cd][0-9a-f]{2}:/i.test(bare)) return true;
    // IPv4-mapped IPv6（::ffff:0:0/96）——research S2 新缺口：URL 解析器
    // 保留十六进制形态（[::ffff:7f00:1] 不折叠为点分），字符串匹配会漏
    const mapped = bare.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
    if (mapped) return isPrivateIPv4(mapped.slice(1).map(Number));
    const hexMapped = bare.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      return isPrivateIPv4([hi >>> 8, hi & 0xff, parseInt(hexMapped[2], 16) >>> 8, parseInt(hexMapped[2], 16) & 0xff]);
    }
    return false;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    return isPrivateIPv4(m.slice(1).map(Number));
  }
  return false;
}

/** IPv4 私有/保留段判定（含 research S2 补充：CGNAT 之外补 192.0.0.0/24、
 *  198.18.0.0/15、224/4 组播、240/4 保留、有限广播） */
function isPrivateIPv4(octets: number[]): boolean {
  const [a, b, c, dd] = octets;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a >= 224) return true; // 组播 224/4 + 保留 240/4 + 广播
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

/** HTML → 纯文本正文（剥脚本/样式、块级转行、去标签、实体解码）。
 * 换行归一：相邻块标签产生的两连换行折叠为单行（同流换行）；
 * 源码空行产生的三连及以上换行保留为一个空行（段落分隔）。 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|li|tr|h[1-6]|blockquote|pre|table|ul|ol|dl|br|hr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((line) => decodeEntities(line).trim())
    .join("\n")
    .replace(/\n{2,}/g, (run) => (run.length >= 3 ? "\n\n" : "\n"))
    .trim();
}

function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

/** 流式读取响应体，超过 maxBytes 硬截断（不整包进内存） */
async function readBodyCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!body) return { bytes: new Uint8Array(0), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      const keep = maxBytes - (total - value.byteLength);
      if (keep > 0) chunks.push(value.slice(0, keep));
      truncated = true;
      void reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out, truncated };
}

export async function fetchPage(
  rawUrl: string,
  options: FetchPageOptions = {}
): Promise<FetchPageResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const doFetch = options.fetchImpl ?? fetch;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FetchPageError("INVALID_URL", `URL 无法解析：${rawUrl}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchPageError(
      "INVALID_URL",
      `仅支持 http/https 协议，收到 ${url.protocol.replace(":", "")}`
    );
  }
  if (!options.allowPrivateHosts && isPrivateHost(url.hostname)) {
    throw new FetchPageError(
      "PRIVATE_HOST",
      `私有/环回地址被拒绝：${url.hostname}（web_fetch 仅访问公网资源）`
    );
  }

  // 逐跳重定向（research S2）：redirect: "manual" + 每跳完整复用守卫
  // （协议/私网校验）——follow 委托 undici 内部跟随，重定向目标不过守卫，
  // 公网 URL 30x → 内网端点即穿透（首跳校验形同虚设）
  const MAX_REDIRECTS = 5;
  let current = url;
  let res: Response;
  try {
    let hop = 0;
    for (;;) {
      if (current.protocol !== "http:" && current.protocol !== "https:") {
        throw new FetchPageError(
          "INVALID_URL",
          `仅支持 http/https 协议，收到 ${current.protocol.replace(":", "")}（重定向链第 ${hop} 跳）`
        );
      }
      if (!options.allowPrivateHosts && isPrivateHost(current.hostname)) {
        throw new FetchPageError(
          "PRIVATE_HOST",
          `私有/环回地址被拒绝：${current.hostname}（重定向链第 ${hop} 跳，web_fetch 仅访问公网资源）`
        );
      }
      if (hop > MAX_REDIRECTS) {
        throw new FetchPageError("TOO_MANY_REDIRECTS", `重定向超过 ${MAX_REDIRECTS} 跳：${current.toString()}`);
      }
      res = await doFetch(current.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) break; // 无 Location 的 3xx：按终态处理
        void res.body?.cancel().catch(() => {});
        current = new URL(location, current);
        hop += 1;
        continue;
      }
      break;
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new FetchPageError("TIMEOUT", `抓取超时（>${timeoutMs}ms）：${current.hostname}`);
    }
    throw new FetchPageError(
      "FETCH_FAILED",
      `网络错误：${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (res.status >= 400) {
    throw new FetchPageError("HTTP_STATUS", `HTTP ${res.status}（${current.hostname}）`);
  }

  const contentType = (res.headers.get("content-type") ?? "").trim();
  const mime = contentType.split(";")[0].trim();
  if (mime && !ALLOWED_CONTENT_TYPE_RE.test(mime)) {
    throw new FetchPageError(
      "UNSUPPORTED_CONTENT",
      `不支持的内容类型：${mime}（仅文本类：html/plain/json/xml）`
    );
  }
  const declaredLength = Number(res.headers.get("content-length") ?? "0");
  if (declaredLength > maxBytes) {
    throw new FetchPageError(
      "TOO_LARGE",
      `响应超过体积上限（Content-Length ${Math.round(declaredLength / 1024)}KB > ${Math.round(maxBytes / 1024)}KB）`
    );
  }

  const { bytes, truncated: byteTruncated } = await readBodyCapped(res.body, maxBytes);
  const charsetMatch = /charset=([\w-]+)/i.exec(contentType);
  const charset = (charsetMatch?.[1] ?? "utf-8").toLowerCase();
  let html: string;
  try {
    html = new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    html = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }

  const title = extractTitle(html);
  let text = mime === "application/json" ? html.trim() : htmlToText(html);
  let truncated = byteTruncated;
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}…`;
    truncated = true;
  }

  return {
    url: current.toString(), // 逐跳循环的最终 URL（manual 模式下 res.url 不可靠）
    status: res.status,
    contentType: contentType || mime,
    title,
    text,
    truncated,
    bytes: bytes.byteLength,
  };
}
