import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExecutionTrustClass } from "@ginkgolab/app-sdk";

/**
 * Trust class 显式化（TASK-115，RFC-2 F4.4 / F6.8 / DEC-1798179612172-6b8f5e）。
 *
 * 宿主装配层的「装载通道 → 信任等级」标注存储：每个已注册应用的 trust class
 * 由**装载通道在注册时赋予**（F4.4「推导来源可证明，非字段缺省」），标注随
 * bootstrap 注册表重建逐通道重放。宿主内部形状不进 L0——词汇类型复用
 * `@ginkgolab/app-sdk` 的 `ExecutionTrustClass`（F6.6 逐字冻结，单一事实来源），
 * 本模块只持有标注与豁免判定。
 *
 * **F6.8 防伪造执法点**：豁免判定（`getTrustExemption`）**只读本标注，绝不读
 * manifest 字段**——应用自称 trusted / platform-seed 等任何声明一律无效。
 * 赋值唯一入口是 `recordTrustClass`，只允许 bootstrap 装配通道代码调用。
 *
 * **只写语义（RFC-2 §2 执法矩阵）**：本卡只完成「注册时赋予 + 守卫」；
 * 豁免的实际消费点在执行策略层（TASK-116 起读 `getTrustExemption`）。
 *
 * 平台种子豁免的推导来源（F4.4 platform-seed 行）：
 *   - 首选：种子清单（`GINKGO_SEEDS_DIR/manifest.json`）条目命中 + tarball
 *     sha256 逐字再校验（可证明的来源证明；内容被篡改 → 豁免失效，fail-closed）；
 *   - 清单不可用（dev 仓库形态等非安装态）：以 seedInstaller 在安装期 sha256
 *     校验**通过后**写入 config 的 `seeded` 标记为持久化来源证明（该标记是
 *     平台写入的溯源记录，不是应用 manifest 自声明）。
 */

/** 四通道信任词汇（= L0 `ExecutionTrustClass`，F6.6 冻结；编译期对齐校验） */
export type TrustClass = ExecutionTrustClass;

/** 词汇表形状（守卫断言四值互异且完备）；字面量漂移会被编译期 satisfies 拦截 */
export const TRUST_CLASSES = [
  "platform-seed",
  "dev-workspace",
  "dev-link",
  "third-party",
] as const satisfies readonly TrustClass[];

/**
 * F4.1 阶梯第 5 级的适用通道：仅三个非第三方通道豁免 policy-missing /
 * policy-invalid 两级**剥离**。third-party（npm 安装通道，含旧已安装包）
 * 无任何豁免——未声明 = 空 grants = 全剥（D1）。
 */
export function isTrustExemptChannel(trustClass: TrustClass): boolean {
  return trustClass !== "third-party";
}

// ---------- 标注存储（globalThis 单例） ----------

/** 遵循仓库 globalThis 单例惯例（registry/devLinks 同款）：Turbopack 下
    instrumentation 与 route 是独立模块图，模块级 Map 会在 route 图里读不到
    bootstrap 写入的标注——豁免判定必须跨图可见。 */
const trustAnnotations = ((globalThis as unknown as {
  __ginkgo_trust_class__?: Map<string, TrustClass>;
}).__ginkgo_trust_class__ ??= new Map<string, TrustClass>());

/** 注册时标注（唯一写点；仅装载通道装配代码调用，同 id 后写覆盖先写） */
export function recordTrustClass(appId: string, trustClass: TrustClass): void {
  trustAnnotations.set(appId, trustClass);
}

/** 该 id 是否已被某装载通道显式标注（标注 pass 跳过已标注通道用） */
export function hasTrustAnnotation(appId: string): boolean {
  return trustAnnotations.has(appId);
}

/**
 * 读取标注；**未标注 id 一律 third-party**（fail-closed：不可证明 = 无豁免）。
 * 运行期安装通道（install API）不显式标注——缺省即 third-party，语义等价。
 */
export function getTrustClass(appId: string): TrustClass {
  return trustAnnotations.get(appId) ?? "third-party";
}

/** 清空标注（bootstrap 每次重建注册表时重放；测试亦用） */
export function clearTrustAnnotations(): void {
  trustAnnotations.clear();
}

/**
 * F6.8 豁免判定唯一入口：只读标注，绝不读 manifest 字段。
 * trust 豁免的是阶梯第 2/3 级（missing/invalid 的剥离）；**不豁免 plan 档
 * 资格**（modeScopes/plan-safe 验证对四通道一致执法，F6.8）——后者归执行
 * 策略层，与本判定无关。
 */
export function getTrustExemption(appId: string): {
  trustClass: TrustClass;
  exemptFromPolicyStripping: boolean;
} {
  const trustClass = getTrustClass(appId);
  return {
    trustClass,
    exemptFromPolicyStripping: isTrustExemptChannel(trustClass),
  };
}

// ---------- 种子来源证明（F4.4 platform-seed 推导） ----------

/** 种子清单条目（seeds/apps/manifest.json，与 seedInstaller 的清单同源同形） */
export interface SeedCatalogEntry {
  id: string;
  name?: string;
  package?: string;
  version?: string;
  /** 相对 seeds/apps/ 的 tarball 文件名 */
  file: string;
  sha256: string;
  private?: boolean;
}

/**
 * 读取种子清单条目（只读证明来源，不做预装）。目录未设置 / 清单缺失或损坏 /
 * 形态非法 → null（调用方走持久化来源证明路径，与 seedInstaller「清单不可读
 * 跳过预装」同一宽容语义）。
 */
export async function readSeedCatalog(
  seedsDir: string | null
): Promise<SeedCatalogEntry[] | null> {
  if (!seedsDir) return null;
  try {
    const manifestFile = path.join(seedsDir, "manifest.json");
    const parsed = JSON.parse(await fs.readFile(manifestFile, "utf-8")) as {
      apps?: unknown;
    };
    if (!parsed || !Array.isArray(parsed.apps)) return null;
    return (parsed.apps as unknown[]).filter(
      (entry): entry is SeedCatalogEntry =>
        !!entry &&
        typeof (entry as SeedCatalogEntry).id === "string" &&
        typeof (entry as SeedCatalogEntry).file === "string" &&
        typeof (entry as SeedCatalogEntry).sha256 === "string"
    );
  } catch {
    return null;
  }
}

/** sha256 校验点（默认实现读 tarball；hashFile 可注入供守卫测试断言被调用） */
async function defaultSha256File(file: string): Promise<string> {
  return createHash("sha256").update(await fs.readFile(file)).digest("hex");
}

/**
 * 种子来源证明校验：清单条目的 tarball 必须真实存在且 sha256 逐字一致。
 * 路径包含防线（清单 file 参与 path.join，`../` 片段不得越出 seeds 目录）。
 * 失败（不存在 / 读不了 / 哈希不匹配）即来源证明失效 → 调用方 fail-closed。
 */
export async function verifySeedProvenance(
  entry: SeedCatalogEntry,
  opts: { seedsDir: string; hashFile?: (file: string) => Promise<string> }
): Promise<{ ok: boolean; reason?: string }> {
  const seedsDir = path.resolve(opts.seedsDir);
  const tgz = path.resolve(seedsDir, entry.file);
  if (tgz !== seedsDir && !tgz.startsWith(seedsDir + path.sep)) {
    return { ok: false, reason: `tarball 路径越界（${entry.file}）` };
  }
  try {
    const hash = opts.hashFile ?? defaultSha256File;
    const actual = await hash(tgz);
    if (actual.toLowerCase() !== entry.sha256.toLowerCase()) {
      return {
        ok: false,
        reason: `sha256 不匹配（期望 ${entry.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`,
      };
    }
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: `tarball 不可读: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** 种子条目（config/apps.json 声明面；seeded/builtin 是平台写入的溯源标记） */
export interface SeedTrustEntryInput {
  id: string;
  seeded?: boolean;
  builtin?: boolean;
}

export interface SeedTrustResolution {
  trustClass: TrustClass;
  /** trustClass 非 platform-seed 且清单可用时的降级原因（诊断/日志用） */
  downgradeReason?: string;
}

/**
 * 种子条目的 trust class 推导（仅对 `isSeededEntry` 为真的条目调用）：
 * - 清单可用：id 必须命中清单条目 **且** sha256 来源证明再校验通过 →
 *   platform-seed；任一不成立 → third-party（篡改/冒充 → 豁免失效）；
 * - 清单不可用（null）：seedInstaller 只在 sha256+版本断言通过后写 seeded
 *   标记——该平台写入标记即持久化来源证明 → platform-seed。
 */
export async function resolveSeedTrustClass(input: {
  entry: SeedTrustEntryInput;
  catalog: SeedCatalogEntry[] | null;
  seedsDir: string | null;
  hashFile?: (file: string) => Promise<string>;
}): Promise<SeedTrustResolution> {
  if (input.catalog === null) {
    // 清单不可用：安装期证明已固化为平台写入的 seeded 标记
    return { trustClass: "platform-seed" };
  }
  const catalogEntry = input.catalog.find((e) => e.id === input.entry.id);
  if (!catalogEntry) {
    return {
      trustClass: "third-party",
      downgradeReason: `id 不在种子清单（手写 seeded 标记不构成来源证明）`,
    };
  }
  if (!input.seedsDir) {
    return {
      trustClass: "third-party",
      downgradeReason: "种子目录缺失，无法校验来源证明",
    };
  }
  const proof = await verifySeedProvenance(catalogEntry, {
    seedsDir: input.seedsDir,
    ...(input.hashFile ? { hashFile: input.hashFile } : {}),
  });
  if (!proof.ok) {
    return {
      trustClass: "third-party",
      downgradeReason: `来源证明失效（${proof.reason ?? "未知原因"}）`,
    };
  }
  return { trustClass: "platform-seed" };
}

/**
 * G10 种子 id 保护区（DEC-1798179612172-6b8f5e：种子目录 id 受保护，不可被
 * dev-link 覆盖——种子身份不可冒充）。保护区 = 种子清单 id ∪ config 平台
 * 写入的 seeded 条目 id；**与豁免判定解耦**——即使某条目来源证明失效（豁免
 * 降级），其 id 仍受保护（身份保留 ≠ 豁免资格，放行覆盖恰是冒充窗口）。
 */
export function computeSeedProtectedIds(
  configApps: ReadonlyArray<SeedTrustEntryInput>,
  catalog: ReadonlyArray<SeedCatalogEntry> | null
): Set<string> {
  const ids = new Set<string>();
  for (const entry of configApps) {
    if (entry?.id && (entry.seeded === true || entry.builtin === true)) {
      ids.add(entry.id);
    }
  }
  for (const entry of catalog ?? []) {
    ids.add(entry.id);
  }
  return ids;
}
