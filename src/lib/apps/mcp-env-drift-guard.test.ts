import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * A2-b 环境白名单漂移守卫（详设 security-track-a-plan.md §2；guards-manifest 登记）：
 * harness-core 的 MCP_STDIO_ENV_BASE_KEYS 与 sandbox 的 SAFE_ENV_KEYS **语义同源、
 * 有意各持一份**（harness-core→sandbox 逆向依赖禁令）——两份清单的键集差必须
 * 被守卫盯住：任何一侧增删键而另一侧未同步，此测试直接红，提示开发者做出
 * 「是有意分叉（本测试同步更新注释说明）还是漏同步」的显式裁决。
 */

const REPO_ROOT = path.resolve(__dirname, "../../.."); // src/lib/apps → 仓库根

function extractStringArrayKeys(file: string, anchor: string): string[] {
  const src = readFileSync(path.resolve(REPO_ROOT, file), "utf-8");
  const anchorAt = src.indexOf(anchor);
  if (anchorAt < 0) {
    throw new Error(`锚点未找到（${file} 的 ${anchor}）——声明被重命名时同步更新本守卫`);
  }
  // 数组开括号在赋值号之后找（锚后可能先出现 "string[]" 这类带 [] 的类型标注）
  const assignAt = src.indexOf("=", anchorAt + anchor.length);
  const openAt = src.indexOf("[", assignAt);
  const end = src.indexOf("]", openAt);
  const block = src.slice(anchorAt, end);
  return [...block.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
}

describe("MCP/Sandbox 环境白名单漂移守卫（语义同源的两份清单）", () => {
  it("sandbox 键集 ⊆ MCP 键集（MCP 侧仅允许已登记的 Windows 平台键分叉）", () => {
    const sandboxKeys = extractStringArrayKeys(
      "packages/ginkgo-sandbox/src/tools.ts",
      "const SAFE_ENV_KEYS = ["
    );
    const mcpKeys = extractStringArrayKeys(
      "packages/ginkgo-harness-core/src/mcp/envWhitelist.ts",
      "MCP_STDIO_ENV_BASE_KEYS"
    );

    // 方向 1（硬）：sandbox 侧键必须被 MCP 覆盖——沙箱加键而 MCP 未同步 = 直接红
    const onlyInSandbox = sandboxKeys.filter((k) => !mcpKeys.includes(k));
    expect(
      onlyInSandbox,
      "sandbox 新增/改名了 SAFE_ENV_KEYS 键但 MCP 白名单未同步——请同步键集或在两处注释与本守卫中记录分叉理由"
    ).toEqual([]);

    // 方向 2（软清单）：MCP 侧的额外键必须逐一登记（当前仅 Windows 平台键）
    const MCP_DOCUMENTED_EXTRAS = ["SystemRoot", "COMSPEC", "windir"];
    const onlyInMcp = mcpKeys.filter((k) => !sandboxKeys.includes(k));
    const undocumented = onlyInMcp.filter((k) => !MCP_DOCUMENTED_EXTRAS.includes(k));
    expect(
      undocumented,
      "MCP 白名单出现未登记的分叉键——请同步回 sandbox，或把键加入 MCP_DOCUMENTED_EXTRAS 并在两处注释说明理由"
    ).toEqual([]);
  });
});
