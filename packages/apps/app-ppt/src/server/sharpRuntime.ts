/**
 * sharp 运行时助手（应用内唯一实现）。
 *
 * 为什么惰性加载：静态 import 会让缺平台二进制的安装态（CLI 种子离线预装、
 * `--omit=optional`、平台不匹配）在**整个 install bundle 加载期**就失败，宿主
 * 于是连"这个应用的其它工具"都用不了；改为执行期动态加载后，只有真正需要
 * 光栅化的工具失败，且失败带可执行的修复指引。
 *
 * 为什么集中一处：此前三个调用方（compileDeck / deckPptx / imageGen）各抄一份，
 * 只有 imageGen 那份带修复指引——模型在"编译 deck"路径上只能看到裸错误。
 *
 * **诚实边界**：这不是"降级"而是"带指引的失败"（PPTX 需要 PNG 位图才能嵌入，
 * 缺 sharp 时无法产出 PPTX）。HTML 导出路径不依赖 sharp，仍可用。
 */
export const SHARP_UNAVAILABLE_HINT =
  "请在有完整平台依赖的环境重跑（或改用 SVG/HTML 直接交付：HTML 导出不依赖 sharp）。";

export async function loadSharp(): Promise<
  typeof import("sharp").default
> {
  try {
    return (await import("sharp")).default;
  } catch (err: unknown) {
    throw new Error(
      `sharp（图像光栅化）在当前安装态不可用：${
        err instanceof Error ? err.message : String(err)
      }。${SHARP_UNAVAILABLE_HINT}`
    );
  }
}
