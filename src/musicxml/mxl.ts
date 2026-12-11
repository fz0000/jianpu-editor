/**
 * 压缩 MusicXML（`.mxl`）读取：.mxl 就是一个 zip 包，MuseScore 默认导出这种格式。
 *
 * 不引入 zip 库（项目零运行时依赖）：读中央目录 → 找 `META-INF/container.xml` 指明的根文件
 * → 用 `DecompressionStream('deflate-raw')` 解压（浏览器与 Node 22+ 都有）。
 * 只支持「存储（0）」与「deflate（8）」两种压缩方式；加密、ZIP64 明确报错。
 */
import { child, childrenNamed, decodeXmlBytes, parseXml } from './xml';

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

/** 前 4 个字节是 `PK\x03\x04`（zip 本地文件头）就当作 .mxl */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function listEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 中央目录结束记录在文件尾部，后面最多跟 65535 字节的注释
  let eocd = -1;
  const stop = Math.max(0, bytes.length - 22 - 0xffff);
  for (let p = bytes.length - 22; p >= stop; p -= 1) {
    if (view.getUint32(p, true) === SIG_EOCD) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new Error('MXL 文件损坏：找不到 zip 目录');
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('不支持 ZIP64 格式的 MXL 文件');

  const utf8 = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let k = 0; k < count; k += 1) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== SIG_CENTRAL) {
      throw new Error('MXL 文件损坏：zip 目录项不完整');
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (flags & 1) throw new Error('不支持加密的 MXL 文件');
    entries.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  // 不能先 await 写入再读：流有背压，写满缓冲区后会一直等读端，形成死锁
  void writer.write(data as Uint8Array<ArrayBuffer>).catch(() => undefined);
  void writer.close().catch(() => undefined);
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buffer);
}

async function readEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = entry.localOffset;
  if (p + 30 > bytes.length || view.getUint32(p, true) !== SIG_LOCAL) {
    throw new Error(`MXL 文件损坏：${entry.name} 的文件头不对`);
  }
  const start = p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    try {
      return await inflateRaw(data);
    } catch {
      throw new Error(`MXL 文件损坏：${entry.name} 解压失败`);
    }
  }
  throw new Error(`不支持的 zip 压缩方式（${entry.method}）`);
}

/** 解出 .mxl 里的 MusicXML 根文件文本 */
export async function readMxl(bytes: Uint8Array): Promise<string> {
  const entries = listEntries(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));

  let rootPath: string | undefined;
  const container = byName.get('META-INF/container.xml');
  if (container) {
    const root = parseXml(decodeXmlBytes(await readEntry(bytes, container)));
    const rootfiles = childrenNamed(child(root, 'rootfiles'), 'rootfile');
    // 一个包里可能附带 PDF 等其它根文件：只要 MusicXML（没写 media-type 的按 MusicXML 算）
    const pick =
      rootfiles.find((r) => !r.attrs['media-type'] || /musicxml/.test(r.attrs['media-type'])) ?? rootfiles[0];
    rootPath = pick?.attrs['full-path'];
  }
  let entry = rootPath ? byName.get(rootPath) : undefined;
  if (!entry) {
    entry = entries.find((e) => !e.name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(e.name));
  }
  if (!entry) throw new Error('MXL 包里找不到 MusicXML 文件');
  return decodeXmlBytes(await readEntry(bytes, entry));
}

/** 文件字节 → MusicXML 文本：zip 走 .mxl，否则按纯文本解码 */
export async function readMusicXmlBytes(data: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return isZip(bytes) ? readMxl(bytes) : decodeXmlBytes(bytes);
}
