#!/usr/bin/env node
/**
 * Tier B 基线固化（详设 docs/track-b-plan.md §1.3③）：
 * 把最近一次评测的指标（data/evals/tier-b-latest.json）复制为基线
 * （tier-b-baselines.json）。基线对比在评测汇总阶段自动打印（人工裁决）。
 * data/evals/ 不进 git（运行目录；仓库红线：源码不得 import 运行期目录）。
 *
 * 评审 C2 防腐化：固化前校验 latest 形态（metrics 数组、条数、非全零退化），
 * 覆盖旧基线前留 .bak 备份——防 Key 失效轮的垃圾指标静默覆盖好基线。
 */
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const dir = path.resolve(process.cwd(), "data/evals");
const latest = path.join(dir, "tier-b-latest.json");
const baseline = path.join(dir, "tier-b-baselines.json");

if (!existsSync(latest)) {
  console.error("[eval:baseline] 未找到 data/evals/tier-b-latest.json——先跑 pnpm eval:tier-b");
  process.exit(1);
}

let parsed;
try {
  parsed = JSON.parse(readFileSync(latest, "utf-8"));
} catch (err) {
  console.error(
    `[eval:baseline] latest.json 不是合法 JSON（${err instanceof Error ? err.message : err}）——拒绝固化。` +
      "重新跑 pnpm eval:tier-b 修复该文件。"
  );
  process.exit(1);
}

const metrics = parsed?.metrics;
if (!Array.isArray(metrics) || metrics.length === 0) {
  console.error("[eval:baseline] latest.json 缺少非空 metrics 数组——拒绝固化。");
  process.exit(1);
}
const degenerate = metrics.every(
  (m) => (m?.tokens ?? 0) === 0 && (m?.toolsCalled?.length ?? 0) === 0 && !String(m?.error ?? "").startsWith("skipped")
);
if (degenerate) {
  console.error(
    "[eval:baseline] 退化运行（全部 case 零 token 零工具调用）——Key/端点很可能失效，拒绝固化为基线。"
  );
  process.exit(1);
}
if (existsSync(baseline)) {
  copyFileSync(baseline, `${baseline}.bak`);
  console.log("[eval:baseline] 旧基线已备份为 tier-b-baselines.json.bak");
}
copyFileSync(latest, baseline);
console.log(
  `[eval:baseline] 基线已固化：${metrics.length} case → data/evals/tier-b-baselines.json\n` +
    "下次 pnpm eval:tier-b 将自动与该基线对比（增量/回归打印在汇总段）。"
);
