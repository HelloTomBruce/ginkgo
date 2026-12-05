/**
 * @ginkgolab/diagram - html.parser 等价 tokenizer（零依赖）
 *
 * 语义对齐 Python `html.parser.HTMLParser`（convert_charrefs=True，Python 3.9 行为）：
 *   - 标签/属性名小写；无值属性为 null；属性值去引号后做 `html.unescape`；
 *   - 同名属性全部上报（各检查器自行决定首胜/末胜）；
 *   - `script` / `style` 非自闭合进入 CDATA 模式：内部是原始文本（不做实体转换，
 *     不解析标记），直到 `</tag`；
 *   - 数据块 = 标记之间的最大文本段，整体做 `html.unescape`（legacy 无分号名也转换）；
 *   - `<title>` 内的标记按真实标记解析（3.9 无 RCDATA 模式）；
 *   - 自闭合 `<tag/>` → start + end 两个事件（默认 handle_startendtag 行为）；
 *   - 注释 / `<!...>` 声明 / `<?...>` PI / DOCTYPE 跳过（这些检查器都不消费）；
 *   - `<` 后不是合法标签起始 → 当作字面文本。
 */

import { htmlUnescape } from "../exporter/svg";

export interface HtmlTokenHandlers {
  onStartTag(tag: string, attrs: [string, string | null][], selfClosing: boolean): void;
  onEndTag(tag: string): void;
  /** cdata 为 true 时文本来自 script/style 内部（未做实体转换） */
  onData(text: string, cdata: boolean): void;
}

const NAME_START = /[a-zA-Z]/;
/** html.parser tagfind_tolerant：标签名不含空白、`/`、`>`、`\0` */
const TAG_NAME_STOP = /[\t\n\r\f />\0]/;
const ATTR_NAME_RE = /[^\s/>][^\s/=>]*/;

export function tokenizeHtml(source: string, handlers: HtmlTokenHandlers): void {
  let pos = 0;
  let cdataTag: string | null = null;

  const emitData = (raw: string): void => {
    if (raw.length > 0) handlers.onData(cdataTag ? raw : htmlUnescape(raw), cdataTag !== null);
  };

  const readEndTag = (): void => {
    // pos 指向 '</'
    pos += 2;
    let name = "";
    while (pos < source.length && !TAG_NAME_STOP.test(source[pos]) && source[pos] !== ">") {
      name += source[pos];
      pos += 1;
    }
    while (pos < source.length && source[pos] !== ">") pos += 1;
    if (pos < source.length) pos += 1; // 吃掉 '>'
    if (name) handlers.onEndTag(name.toLowerCase());
    if (cdataTag !== null && name.toLowerCase() === cdataTag) cdataTag = null;
  };

  const readStartTag = (): void => {
    // pos 指向 '<' 且下一字符是字母
    pos += 1;
    let name = "";
    while (pos < source.length && !TAG_NAME_STOP.test(source[pos])) {
      name += source[pos];
      pos += 1;
    }
    name = name.toLowerCase();
    const attrs: [string, string | null][] = [];
    let selfClosing = false;
    for (;;) {
      while (pos < source.length && /\s/.test(source[pos])) pos += 1;
      if (pos >= source.length) break;
      if (source[pos] === ">") {
        pos += 1;
        break;
      }
      if (source.startsWith("/>", pos)) {
        pos += 2;
        selfClosing = true;
        break;
      }
      if (source[pos] === "/") {
        pos += 1;
        continue;
      }
      const attrMatch = ATTR_NAME_RE.exec(source.slice(pos, source.indexOf(">", pos) === -1 ? source.length : source.indexOf(">", pos)));
      if (!attrMatch) {
        pos += 1;
        continue;
      }
      const attrName = attrMatch[0].toLowerCase();
      pos += attrMatch[0].length;
      // 可选的 = 值（允许 `==`）
      let value: string | null = null;
      let scan = pos;
      while (scan < source.length && /\s/.test(source[scan])) scan += 1;
      if (source[scan] === "=") {
        scan += 1;
        while (scan < source.length && /\s/.test(source[scan])) scan += 1;
        const quote = source[scan];
        if (quote === '"' || quote === "'") {
          const close = source.indexOf(quote, scan + 1);
          const end = close === -1 ? source.length : close;
          value = source.slice(scan + 1, end);
          pos = close === -1 ? source.length : close + 1;
        } else {
          const match = /^[^>\s]*/.exec(source.slice(scan));
          value = match ? match[0] : "";
          pos = scan + value.length;
        }
        value = htmlUnescape(value);
      }
      attrs.push([attrName, value]);
    }
    handlers.onStartTag(name, attrs, selfClosing);
    if (!selfClosing && (name === "script" || name === "style")) cdataTag = name;
  };

  while (pos < source.length) {
    if (cdataTag !== null) {
      // CDATA 模式：数据直到匹配的结束标签
      const closePattern = new RegExp(`</\\s*${cdataTag}`, "i");
      const rest = source.slice(pos);
      const match = closePattern.exec(rest);
      if (!match) {
        emitData(rest);
        pos = source.length;
        break;
      }
      emitData(rest.slice(0, match.index));
      pos += match.index;
      readEndTag();
      continue;
    }
    const lt = source.indexOf("<", pos);
    if (lt === -1) {
      emitData(source.slice(pos));
      break;
    }
    emitData(source.slice(pos, lt));
    pos = lt;
    if (source.startsWith("<!--", pos)) {
      const close = source.indexOf("-->", pos + 4);
      pos = close === -1 ? source.length : close + 3;
      continue;
    }
    if (source.startsWith("<!", pos)) {
      // DOCTYPE / 声明 / marked section：跳到最近的 '>'（内部子集里的 ']' 不常见，语料不涉及）
      const close = source.indexOf(">", pos);
      pos = close === -1 ? source.length : close + 1;
      continue;
    }
    if (source.startsWith("<?", pos)) {
      const close = source.indexOf(">", pos);
      pos = close === -1 ? source.length : close + 1;
      continue;
    }
    if (source.startsWith("</", pos)) {
      readEndTag();
      continue;
    }
    if (NAME_START.test(source[pos + 1] ?? "")) {
      readStartTag();
      continue;
    }
    // 字面 '<'
    emitData("<");
    pos += 1;
  }
}
