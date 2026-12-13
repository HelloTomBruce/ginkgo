/**
 * 环境变量文件解析（CLI 专用，零依赖）。
 *
 * 为什么 CLI 需要自己解析：`@ginkgolab/cli` 拉起的是 Next.js standalone 运行时，
 * 其 `server.js` **不会**加载 `.env`（无 loadEnvConfig），因此环境变量必须在
 * fork 之前由启动器读入并合并进子进程 env。
 *
 * 语法对齐 dotenv 的常用子集：
 *   - 空行与 `#` 开头为注释；
 *   - 支持 `KEY=VALUE` 与 `export KEY=VALUE`；
 *   - 值可用单/双引号包裹（双引号内 `\n` 转义为换行）；
 *   - **不剥离行尾 `#`**：令牌里含 `#` 很常见，宁可原样保留。
 */

import fs from "node:fs/promises";

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 解析环境变量文件内容。
 * @param {string} content
 * @returns {{ values: Map<string, string>, warnings: string[] }}
 */
export function parseEnvFile(content) {
  /** @type {Map<string, string>} */
  const values = new Map();
  /** @type {string[]} */
  const warnings = [];

  const lines = String(content ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const text = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;

    const eq = text.indexOf("=");
    if (eq <= 0) {
      warnings.push(`第 ${i + 1} 行不是 KEY=VALUE 形式，已忽略`);
      continue;
    }

    const key = text.slice(0, eq).trim();
    if (!KEY_PATTERN.test(key)) {
      warnings.push(`第 ${i + 1} 行变量名非法（${key}），已忽略`);
      continue;
    }

    let value = text.slice(eq + 1).trim();
    if (
      value.length > 0 &&
      (value[0] === '"' || value[0] === "'") &&
      !value.endsWith(value[0])
    ) {
      warnings.push(
        `第 ${i + 1} 行引号未闭合（行尾 # 不视为注释，会连同引号一起成为变量值）`
      );
    }
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")));
    if (quoted) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
      }
    }
    values.set(key, value);
  }

  return { values, warnings };
}

/**
 * 读取环境变量文件。
 * @param {string} filePath
 * @returns {Promise<{ exists: boolean, values: Map<string, string>, warnings: string[] }>}
 */
export async function readEnvFile(filePath) {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    const { values, warnings } = parseEnvFile(content);
    // `.env` 里放的是 API key 与部署令牌：权限过宽时收紧到 0600（尽力而为，
    // Windows 无 POSIX 位则跳过），并留一条告警让用户知道发生过什么。
    try {
      const stat = await fs.stat(filePath);
      if ((stat.mode & 0o077) !== 0) {
        await fs.chmod(filePath, 0o600);
        warnings.push(
          `${filePath} 权限过宽（含 API key / 部署令牌），已收紧为 0600`
        );
      }
    } catch {
      // 无权限或平台不支持：不影响加载
    }
    return { exists: true, values, warnings };
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { exists: false, values: new Map(), warnings: [] };
    }
    throw err;
  }
}

/**
 * 环境变量文件模板（`ginkgo config` 展示，供用户复制）。
 * 只列本平台与安全相关的常用项，其余变量见 docs/guide/environment-variables.md。
 */
export const ENV_FILE_TEMPLATE = `# Ginkgo 环境变量（ginkgo start 启动时自动加载）
# 已有同名系统环境变量时以系统环境变量为准（shell 显式设置优先级更高）。

# 应用安装：高危能力（会执行安装包中的代码），默认关闭。
# 本机自用可只开开关（应用中心可正常安装）。
# GINKGO_ALLOW_APP_INSTALL=1
#
# 共享/公网部署请同时配置独立令牌；配置后 UI 安装入口不可用，
# 需改用带 x-ginkgo-install-token 头的 API 调用安装。
# GINKGO_APP_INSTALL_TOKEN=
#
# 允许从本地 tarball 安装应用（file: / 绝对路径 .tgz）
# GINKGO_ALLOW_LOCAL_APP_PACKAGE=1

# 部署鉴权（共享环境）：所有 /api 请求需带 Bearer 令牌
# GINKGO_API_AUTH_TOKEN=
`;
