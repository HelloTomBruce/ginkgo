/**
 * 将扩展片段填入对话输入框的纯函数（领域中立）。
 *
 * - append=false（默认）：全量覆盖，适用于完整推荐场景语句；
 * - append=true：保留用户已经输入的主题文本，追加新片段；
 *   若指定 replacePrefix 且已有文本中存在该前缀起始的独立段落，
 *   则就地替换该段落，避免连续切换选项导致提示词堆叠。
 */
export function mergePromptIntoInput(
  currentInput: string,
  fragment: string,
  options?: { append?: boolean; replacePrefix?: string }
): string {
  if (!options?.append) return fragment;
  const trimmedCurrent = currentInput.trim();
  if (!trimmedCurrent) return fragment;

  const prefix = options.replacePrefix;
  if (prefix) {
    const paragraphs = currentInput.split(/\n{2,}/);
    const hitIndex = paragraphs.findIndex((p) => p.trimStart().startsWith(prefix));
    if (hitIndex !== -1) {
      const next = [...paragraphs];
      next[hitIndex] = fragment;
      return next.join("\n\n");
    }
  }

  return `${currentInput.replace(/\s+$/, "")}\n\n${fragment}`;
}
