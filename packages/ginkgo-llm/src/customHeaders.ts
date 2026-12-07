import { normalizeHeaderEntries } from "@ginkgolab/harness-core";

/**
 * 禁止客户端自定义的请求头（大小写不敏感）。
 *
 * 这些头决定「请求发到哪、以谁的身份、用什么编码」——由 SDK/运行时掌控。
 * 允许客户端覆盖会造成：
 *   - Authorization：绕过 apiKey 凭证护栏，把环境凭证改投到别处；
 *   - Content-Type/Content-Length/Transfer-Encoding：破坏请求体编码；
 *   - Host/Connection/Upgrade：请求走私与连接劫持面；
 *   - Cookie/Set-Cookie：把平台会话凭证带给第三方端点。
 * `user-agent` 刻意不在列表内——OpenCode Go 等网关要求客户端自报身份。
 */
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "host",
  "cookie",
  "set-cookie",
]);

/** RFC 7230 token 形式：1*tchar */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const MAX_CUSTOM_HEADERS = 20;
const MAX_HEADER_VALUE_LEN = 4096;

/**
 * 归一化并校验客户端自定义请求头。
 *
 * 接受两种形态：`Record<string, string>` 或 `{ name, value }[]`（设置页用数组编辑）。
 * 非法条目静默丢弃（不因个别坏行让整次对话失败），但敏感头一律拒绝。
 */
export function normalizeCustomHeaders(raw: unknown): Record<string, string> | undefined {
  // 基础形态归一化复用 models 包（与客户端同一份实现，避免两套规则漂移）；
  // 安全判定**只能在这里**做——客户端代码可被绕过
  const base = normalizeHeaderEntries(raw);
  if (!base) return undefined;

  const out: Record<string, string> = {};
  let count = 0;
  for (const [name, value] of Object.entries(base)) {
    if (count >= MAX_CUSTOM_HEADERS) break;
    if (!HEADER_NAME_RE.test(name)) continue;
    if (FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) continue;
    // 头值不得含换行（防 header 注入）
    if (/[\r\n]/.test(value) || value.length > MAX_HEADER_VALUE_LEN) continue;
    out[name] = value;
    count++;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

