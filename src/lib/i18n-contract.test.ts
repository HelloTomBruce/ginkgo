import { describe, it, expect } from "vitest";
import { zh } from "@/i18n/zh-CN";
import { en } from "@/i18n/en-US";

/**
 * 词条表契约守卫（docs/i18n-plan.md §7）。
 *
 * tsc 已保证英文表的键集合与中文表同形，这里补四道运行期兜底——守护的是
 * 「用 `as any` 绕过类型」与「复制中文占位冒充翻译」这两类漂移：
 *
 * 1. 键集合双向相等（tsc 之外的冗余保险）；
 * 2. 英文值不得含 CJK（直译未做 / 粘贴漏改）；
 * 3. 词条不得为空串；
 * 4. 占位符两侧一致（漏插值会导致 UI 出现 `{count}` 字面量）。
 *
 * 新增文案只改 src/i18n/zh-CN.ts，英文表漏键时本用例与 tsc 会一起报错。
 */

const PLACEHOLDER = /\{(\w+)\}/g;

function placeholdersOf(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();
}

describe("界面词条表契约", () => {
  it("中英词条键集合双向相等", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();

    const missingInEn = zhKeys.filter((k) => !(k in en));
    const missingInZh = enKeys.filter((k) => !(k in zh));

    expect(
      { missingInEn, missingInZh },
      `词条键集合漂移：英文表缺 ${missingInEn.join(", ") || "无"}；中文表缺 ${missingInZh.join(", ") || "无"}`
    ).toEqual({ missingInEn: [], missingInZh: [] });
  });

  it("英文词条不含中文字符（防复制中文占位）", () => {
    const offenders = Object.entries(en)
      .filter(([, value]) => /[\u4e00-\u9fa5]/.test(value))
      .map(([key, value]) => `${key}: ${value}`);

    expect(offenders, `英文词条仍含中文：\n${offenders.join("\n")}`).toEqual([]);
  });

  it("词条值非空（中文表是事实来源，英文表同步）", () => {
    const empty = [
      ...Object.entries(zh).map(([k, v]) => ["zh-CN", k, v] as const),
      ...Object.entries(en).map(([k, v]) => ["en-US", k, v] as const),
    ]
      .filter(([, , value]) => value.trim().length === 0)
      .map(([locale, key]) => `${locale}/${key}`);

    expect(empty, `空词条：${empty.join(", ")}`).toEqual([]);
  });

  it("占位符两侧一致", () => {
    const drifted = Object.keys(zh)
      .filter((key) => {
        const a = placeholdersOf(zh[key as keyof typeof zh]).join(",");
        const b = placeholdersOf(en[key as keyof typeof en]).join(",");
        return a !== b;
      })
      .map((key) => key);

    expect(drifted, `占位符不一致：${drifted.join(", ")}`).toEqual([]);
  });
});
