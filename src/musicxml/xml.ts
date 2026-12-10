/**
 * 极简 XML 解析器：把文本解析成 `{ name, attrs, children, text }` 树，只服务 MusicXML 导入。
 *
 * 为什么不用 `DOMParser`：测试跑在 Node 环境（没有 DOM），而导入逻辑必须能在测试里直接跑，
 * 与手写的 SMF 解析器（`midi/smf.ts`）同一个思路。
 *
 * 支持：元素、属性（单 / 双引号）、自闭合标签、预定义实体与数字字符引用、CDATA。
 * 跳过：注释、处理指令（`<?xml …?>`）、DOCTYPE（含内部子集）。
 * 宽松处理：结束标签对不上时向上找最近的同名元素关闭；文件末尾还没关的元素自动关闭。
 * 不做：命名空间解析（MusicXML 不用命名空间）、DTD 校验、自定义实体展开（原样保留）。
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** 直接子文本（不含子元素里的文本），已解码实体，未去空白 */
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

const ATTR_RE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** 找标签结束的 `>`，跳过引号里的 `>`（属性值里合法出现） */
function findTagEnd(src: string, from: number): number {
  let quote = '';
  for (let i = from; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}

/** 跳过 DOCTYPE：内部子集 `[...]` 里可能有 `>`，要找到配对的 `]` 之后的那个 `>` */
function skipDoctype(src: string, from: number): number {
  let depth = 0;
  for (let i = from; i < src.length; i += 1) {
    const c = src[i];
    if (c === '[') depth += 1;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === '>' && depth === 0) return i + 1;
  }
  return src.length;
}

/**
 * 解析 XML 文本，返回根元素。没有任何元素时抛中文错误（交给 UI 层 toast）。
 */
export function parseXml(source: string): XmlElement {
  const src = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const docRoot: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [docRoot];
  let i = 0;

  const appendText = (raw: string): void => {
    if (raw.length === 0) return;
    stack[stack.length - 1].text += raw;
  };

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      appendText(decodeEntities(src.slice(i)));
      break;
    }
    if (lt > i) appendText(decodeEntities(src.slice(i, lt)));

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      appendText(src.slice(lt + 9, end < 0 ? src.length : end));
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      i = skipDoctype(src, lt + 2);
      continue;
    }

    const end = findTagEnd(src, lt + 1);
    if (end < 0) throw new Error('XML 文件不完整：标签没有结束');
    const body = src.slice(lt + 1, end);
    i = end + 1;

    if (body[0] === '/') {
      const name = body.slice(1).trim();
      // 宽松关闭：向上找最近的同名元素；找不到就当这个结束标签不存在
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = body.endsWith('/');
    const inner = selfClosing ? body.slice(0, -1) : body;
    const nameMatch = /^\s*([^\s/>]+)/.exec(inner);
    if (!nameMatch) continue;
    const el: XmlElement = { name: nameMatch[1], attrs: {}, children: [], text: '' };
    ATTR_RE.lastIndex = nameMatch[0].length;
    const attrSrc = inner;
    let m: RegExpExecArray | null;
    while ((m = ATTR_RE.exec(attrSrc)) !== null) {
      el.attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
    }
    stack[stack.length - 1].children.push(el);
    if (!selfClosing) stack.push(el);
  }

  const root = docRoot.children[0];
  if (!root) throw new Error('不是有效的 XML 文件：找不到任何元素');
  return root;
}

// ---------- 查询助手 ----------

export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  if (!el) return undefined;
  for (const c of el.children) if (c.name === name) return c;
  return undefined;
}

export function childrenNamed(el: XmlElement | undefined, name: string): XmlElement[] {
  if (!el) return [];
  return el.children.filter((c) => c.name === name);
}

/** 第一个同名子元素的文本（去首尾空白）；没有就返回空串 */
export function childText(el: XmlElement | undefined, name: string): string {
  return child(el, name)?.text.trim() ?? '';
}

/** 第一个同名子元素文本解析成数字；没有或不是数字返回 undefined */
export function childNumber(el: XmlElement | undefined, name: string): number | undefined {
  const raw = childText(el, name);
  if (raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// ---------- 字节解码 ----------

/**
 * 把文件字节解码成字符串：BOM（UTF-8 / UTF-16LE / UTF-16BE）优先；
 * 无 BOM 时看前两个字节是不是 UTF-16 的 `<`；再看 XML 声明里的 `encoding`，
 * 浏览器 / Node 认得的编码就照它解，否则按 UTF-8（不抛异常，坏字节变成 U+FFFD）。
 */
export function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0x3c && bytes[1] === 0x00) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0x00 && bytes[1] === 0x3c) return new TextDecoder('utf-16be').decode(bytes);

  let head = '';
  for (let k = 0; k < Math.min(bytes.length, 200); k += 1) head += String.fromCharCode(bytes[k]);
  const declared = /^<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head.trimStart())?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(bytes);
    } catch {
      // 不认识的编码名：退回 UTF-8
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}
