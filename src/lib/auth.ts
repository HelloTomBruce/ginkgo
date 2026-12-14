/**
 * 部署鉴权访问令牌（对应服务端 `GINKGO_API_AUTH_TOKEN`）。
 * 本地开发未配置服务端 token 时留空即可。
 *
 * **存储位置（W3-L1，2026-12）**：令牌保存在 **sessionStorage**（会话级），不再用
 * localStorage。原因：第三方应用的客户端组件以 IIFE 在同源执行，localStorage 里
 * 的长期令牌对任何已装应用可读——部署令牌一旦泄漏等于把整台服务的 API 交出去。
 * sessionStorage 会话结束即清除，攻击窗口从"永久"缩到"当前标签页"；多标签/刷新
 * 不受影响（同一标签页内共享）。跨浏览器会话需要重新输入，属可接受的部署形态。
 */

export const ACCESS_TOKEN_STORAGE_KEY = "ginkgo_access_token";

/** 兼容一次性迁移：旧版把令牌存在 localStorage，读出后即清除（不回写） */
function takeLegacyToken(): string {
  try {
    const legacy = window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY) || "";
    if (legacy) window.localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    return legacy;
  } catch {
    return "";
  }
}

export function getAccessToken(): string {
  if (typeof window === "undefined") return "";
  try {
    const current = window.sessionStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
    if (current !== null) return current;
    // 首次访问（本版本）：接管旧 localStorage 里的令牌（会话内有效）
    const legacy = takeLegacyToken();
    if (legacy) window.sessionStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, legacy);
    return legacy;
  } catch {
    return "";
  }
}

export function setAccessToken(token: string): void {
  if (typeof window === "undefined") return;
  try {
    if (token) window.sessionStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
    else window.sessionStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    // 无论新旧，localStorage 里的副本一律清除（泄漏面收敛）
    window.localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    // 存储被禁用：令牌仅内存态，本会话内可用
  }
}

export function authHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/**
 * 带部署鉴权头的 fetch：宿主注入给应用插槽组件（设置分区等）的请求通道，
 * 语义同全局 fetch，自动附加访问令牌（已显式携带时以传入为准）。
 */
export function authedFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  const token = getAccessToken();
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return fetch(path, { ...init, headers });
}
