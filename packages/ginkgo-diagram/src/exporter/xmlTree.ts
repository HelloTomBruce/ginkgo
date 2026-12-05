/**
 * @ginkgolab/diagram - 轻量 XML 树解析器（零依赖）
 *
 * 语义对齐 Python `xml.etree.ElementTree.fromstring`（底层 expat，`namespace_separator="}"`）：
 *   - 元素标签：默认 `xmlns` 在作用域内时为 `{uri}local`，否则为裸 `local`；
 *   - 属性名：带前缀且已绑定时展开为 `{uri}name`，未绑定前缀（元素或属性）直接报错；
 *   - `xmlns` / `xmlns:p` 声明被消费，不进 attrib；无前缀属性不受默认 xmlns 影响；
 *   - 属性值：字面 `\t\n\r` 规范化为空格（`\r\n` 算一个），实体引用随后展开；
 *   - 注释里禁止 `--`；文本里禁止字面 `]]>`；`&nbsp;` 等非 XML 五实体 → undefined entity；
 *   - 数字引用必须是合法 XML 字符（`&#0;` / 代理区 → invalid character number，
 *     注意这与 HTML 语义不同——`&#128;` 在 expat 下是**合法**的原始 C1 码点）；
 *   - PI 目标以前三个字符 `xml`（任意大小写）开头即保留字（`xml-stylesheet` 同样被拒）；
 *   - 根前后只允许空白/注释/PI/DOCTYPE，多余的文本是 junk。
 *
 * 注释与 PI 不进元素树（对齐 ET 默认 parser 丢弃非元素的策略），
 * 但**参与元素计数对齐**：`normalize_rgba_presentation_attrs` 用「文档序元素列表」
 * 与「注释/CDATA 之外的开始标签游标」一一对应，两者都跳过注释与 CDATA。
 *
 * 用途：`normalize_rgba_presentation_attrs` 的树查询 + 导出终检的 well-formedness 门禁。
 */

export interface XmlElement {
  /** ET 风格：默认 xmlns 在作用域内时为 `{uri}local`，否则裸 `local` */
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** 全部后代（不含自身，文档序）；解析完成时填充 */
  descendants: XmlElement[];
}

export class XmlParseError extends Error {}

const XML_NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** XML 1.0 Char 产生式（数字引用的合法性判据） */
function isXmlCharCode(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function isNameStartChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return /[A-Za-z_:]/.test(char) || code >= 0x80;
}

function isNameChar(char: string): boolean {
  return isNameStartChar(char) || /[0-9.-]/.test(char);
}

interface NsScope {
  default?: string;
  prefixes: Record<string, string>;
}

export function parseXmlElementTree(source: string): XmlElement[] {
  const elements: XmlElement[] = [];
  const stack: XmlElement[] = [];
  const scopes: NsScope[] = [];
  let pos = 0;

  const fail = (message: string): never => {
    throw new XmlParseError(`${message}: line 1, column ${pos + 1}`);
  };

  const skipWhitespace = (): void => {
    while (pos < source.length && /\s/.test(source[pos])) pos += 1;
  };

  const readName = (): string => {
    const start = pos;
    const first = source[pos];
    if (first === undefined || !isNameStartChar(first)) fail("syntax error");
    pos += 1;
    while (pos < source.length && isNameChar(source[pos])) pos += 1;
    return source.slice(start, pos);
  };

  /** 解析并跳过一个实体引用（文本或属性值共用），返回解码后的文本 */
  const readReference = (): string => {
    // pos 指向 '&'
    if (source[pos + 1] === "#") {
      const hashEnd = source[pos + 2] === "x" || source[pos + 2] === "X" ? pos + 3 : pos + 2;
      const radix = hashEnd === pos + 3 ? 16 : 10;
      let digitsEnd = hashEnd;
      const digitPattern = radix === 16 ? /[0-9a-fA-F]/ : /[0-9]/;
      while (digitsEnd < source.length && digitPattern.test(source[digitsEnd])) digitsEnd += 1;
      if (digitsEnd === hashEnd || source[digitsEnd] !== ";") fail("syntax error");
      const body = source.slice(hashEnd, digitsEnd);
      const code = Number.parseInt(body, radix);
      if (!Number.isFinite(code) || !isXmlCharCode(code)) {
        fail("reference to invalid character number");
      }
      pos = digitsEnd + 1;
      return String.fromCodePoint(code);
    }
    let end = pos + 1;
    while (end < source.length && /[A-Za-z0-9._-]/.test(source[end])) end += 1;
    if (source[end] !== ";") fail("syntax error");
    const name = source.slice(pos + 1, end);
    const decoded = XML_NAMED_ENTITIES[name];
    if (decoded === undefined) fail("undefined entity");
    pos = end + 1;
    return decoded;
  };

  const skipComment = (): void => {
    // pos 指向 '<!--' 起始
    const scan = pos + 4;
    for (;;) {
      const next = source.indexOf("--", scan);
      if (next === -1) fail("unclosed token");
      if (source[next + 2] === ">") {
        pos = next + 3;
        return;
      }
      fail("not well-formed (invalid token)");
    }
  };

  const skipProcessingInstruction = (): void => {
    // pos 指向 '<?'
    const name = readName();
    if (name.slice(0, 3).toLowerCase() === "xml") fail("reserved prefix (xml)");
    const close = source.indexOf("?>", pos);
    if (close === -1) fail("unclosed token");
    pos = close + 2;
  };

  const skipDoctype = (): void => {
    // pos 指向 '<!DOCTYPE'
    let depth = 0;
    let scan = pos + "<!DOCTYPE".length;
    while (scan < source.length) {
      const char = source[scan];
      if (char === "[") depth += 1;
      else if (char === "]") depth -= 1;
      else if (char === ">" && depth === 0) {
        pos = scan + 1;
        return;
      }
      scan += 1;
    }
    fail("unclosed token");
  };

  const readAttributeValue = (quote: string): string => {
    // pos 指向引号
    let out = "";
    pos += 1;
    for (;;) {
      if (pos >= source.length) fail("unclosed token");
      const char = source[pos];
      if (char === quote) {
        pos += 1;
        return out;
      }
      if (char === "<") fail("not well-formed (invalid token)");
      if (char === "&") {
        out += readReference();
        continue;
      }
      if (char === "\r") {
        // 行尾规范化 \r\n → 一个空格；\r 与 \n 各自 → 一个空格
        out += " ";
        pos += source[pos + 1] === "\n" ? 2 : 1;
        continue;
      }
      if (char === "\n" || char === "\t") {
        out += " ";
        pos += 1;
        continue;
      }
      out += char;
      pos += 1;
    }
  };

  const parseStartTag = (): { element: XmlElement; selfClosing: boolean } => {
    // pos 指向 '<' 且下一字符是名称起始
    pos += 1;
    const name = readName();
    const parentScope = scopes[scopes.length - 1];
    const scope: NsScope = {
      default: parentScope?.default,
      prefixes: parentScope ? { ...parentScope.prefixes } : {},
    };
    const attrs: Record<string, string> = {};
    let selfClosing = false;
    // 属性循环
    for (;;) {
      const hadSpace = (() => {
        const before = pos;
        skipWhitespace();
        return pos > before;
      })();
      const char = source[pos];
      if (char === ">") {
        pos += 1;
        break;
      }
      if (char === "/" && source[pos + 1] === ">") {
        pos += 2;
        selfClosing = true;
        break;
      }
      if (char === undefined) fail("no element found");
      if (!hadSpace) fail("syntax error");
      const attrName = readName();
      skipWhitespace();
      if (source[pos] !== "=") fail("syntax error");
      pos += 1;
      skipWhitespace();
      const quote = source[pos];
      if (quote !== '"' && quote !== "'") fail("attribute value not quoted");
      const value = readAttributeValue(quote);
      if (attrName in attrs) fail("duplicate attribute");
      if (attrName === "xmlns") {
        scope.default = value;
      } else if (attrName.startsWith("xmlns:")) {
        scope.prefixes[attrName.slice("xmlns:".length)] = value;
      } else if (attrName.includes(":")) {
        const [prefix, local] = attrName.split(":", 2);
        const uri = scope.prefixes[prefix];
        if (uri === undefined) fail("unbound prefix");
        attrs[`{${uri}}${local}`] = value;
      } else {
        attrs[attrName] = value;
      }
    }
    scopes.push(scope);
    let tag: string;
    if (name.includes(":")) {
      const [prefix, local] = name.split(":", 2);
      const uri = scope.prefixes[prefix];
      if (uri === undefined) fail("unbound prefix");
      tag = `{${uri}}${local}`;
    } else {
      tag = scope.default ? `{${scope.default}}${name}` : name;
    }
    const element: XmlElement = { tag, attrs, children: [], descendants: [] };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(element);
    elements.push(element);
    return { element, selfClosing };
  };

  const finalize = (element: XmlElement): void => {
    const descendants: XmlElement[] = [];
    for (const child of element.children) {
      descendants.push(child, ...child.descendants);
    }
    element.descendants = descendants;
  };

  const parseContent = (element: XmlElement): void => {
    stack.push(element);
    for (;;) {
      if (pos >= source.length) fail("no element found");
      if (source.startsWith("</", pos)) {
        pos += 2;
        const name = readName();
        skipWhitespace();
        if (source[pos] !== ">") fail("syntax error");
        pos += 1;
        // 闭合标签的作用域仍是元素自身的 scope（尚未弹出）
        const scope = scopes[scopes.length - 1];
        let expected: string;
        if (name.includes(":")) {
          const [prefix, local] = name.split(":", 2);
          const uri = scope?.prefixes[prefix];
          if (uri === undefined) fail("unbound prefix");
          expected = `{${uri}}${local}`;
        } else {
          expected = scope?.default ? `{${scope.default}}${name}` : name;
        }
        if (element.tag !== expected) fail("mismatched tag");
        stack.pop();
        scopes.pop();
        finalize(element);
        return;
      }
      const char = source[pos];
      if (char === "<") {
        if (source.startsWith("<!--", pos)) {
          skipComment();
        } else if (source.startsWith("<![CDATA[", pos)) {
          const close = source.indexOf("]]>", pos + 9);
          if (close === -1) fail("unclosed token");
          pos = close + 3;
        } else if (source.startsWith("<?", pos)) {
          skipProcessingInstruction();
        } else if (source.startsWith("<!", pos)) {
          fail("syntax error");
        } else {
          const { element: child, selfClosing } = parseStartTag();
          if (!selfClosing) parseContent(child);
        }
        continue;
      }
      if (char === "&") {
        readReference();
        continue;
      }
      if (char === "]" && source.startsWith("]]>", pos)) {
        fail("not well-formed (invalid token)");
      }
      pos += 1;
    }
  };

  // ---- prolog：BOM、XML 声明、注释、PI、DOCTYPE ----
  if (source.startsWith("\uFEFF")) pos = 1;
  for (;;) {
    skipWhitespace();
    if (source.startsWith("<!--", pos)) {
      skipComment();
    } else if (source.startsWith("<?", pos)) {
      // XML 声明也是 PI 形式；readName 对 "xml" 开头的保留字判定需放行声明本身
      if (/^<\?xml[\s?]/i.test(source.slice(pos))) {
        const close = source.indexOf("?>", pos);
        if (close === -1) fail("unclosed token");
        pos = close + 2;
      } else {
        skipProcessingInstruction();
      }
    } else if (source.startsWith("<!DOCTYPE", pos)) {
      skipDoctype();
    } else {
      break;
    }
  }

  // ---- 根元素 ----
  if (source[pos] !== "<" || source.startsWith("</", pos) || source.startsWith("<!", pos)) {
    fail(source.length <= pos ? "no element found" : "not well-formed (invalid token)");
  }
  const root = parseStartTag();
  if (!root.selfClosing) parseContent(root.element);

  // ---- epilog：空白、注释、PI ----
  for (;;) {
    skipWhitespace();
    if (source.startsWith("<!--", pos)) {
      skipComment();
    } else if (source.startsWith("<?", pos)) {
      skipProcessingInstruction();
    } else {
      break;
    }
  }
  if (pos < source.length) fail("junk after document element");
  return elements;
}

/** 导出终检：只关心 well-formedness（与上游 `ET.fromstring` 同判据） */
export function assertWellFormedXml(document: string): void {
  parseXmlElementTree(document);
}
