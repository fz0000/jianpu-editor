/**
 * MusicXML → 简谱。
 *
 * 与 MIDI 导入不同，MusicXML 已经分好小节、写明了时值与音名，所以这里**不做量化猜测**：
 * 一个 `<measure>` 就是一个 `Bar`，时间轴照 `<duration>` / `<backup>` / `<forward>` 走。
 * 取舍（都会进 `warnings` 由 UI 提示）：
 *
 * - 只取选中声部（part）的第 1 谱表、第一个出现的声部（voice）；和弦取最高音（与 MIDI 导入
 *   「取最高声部」一致）；倚音、提示音（cue）、无音高打击乐跳过。
 * - 移调乐器按 `<transpose>` 换成实际音高（调号同理）。
 * - 小调按关系大调写 1=（简谱习惯：A 小调写 1=C）。
 * - 模型只有一个全局拍号 / 调号 / 速度：取第一个，中途变化只提示不保留。
 * - 三连音（3:2）按**记号时值 + 三连音标记**写入（模型里的三连音目前只是显示记号，
 *   `noteBeats` 不按 2/3 计，所以含三连音的小节拍数会比拍号多，与编辑器里手工标三连音一致）；
 *   其它连音（五连音等）按实际时值就近取整，不加标记。
 * - 弱起小节在前面补休止符补满；其它不满的小节在后面补休止符。
 * - 乐谱里的换行 / 换页（`<print new-system / new-page>`）默认只认本应用导出的文件：别的打谱软件会把
 *   **每一行**都写进去（五线谱一行 5 小节），照搬到简谱上就是「4 小节、1 小节、4 小节、1 小节」的碎行。
 * - 反复记号（`|:` `:|`）保留；跳房子（volta）、D.C. / D.S. / Coda 等跳转不保留。
 *
 * 时间统一换算成「拍」（四分音符 = 1 拍），再按 32 分音符网格（`MUSICXML_GRID`）取整**绝对位置**
 * （不取整时值），连续的音取整后仍然首尾相接，误差不累积。
 */
import {
  ALL_TONICS,
  formatTonic,
  isFlatKey,
  parseTonic,
  tonicFromPc,
} from '../core/constants';
import {
  makeBar,
  makeDash,
  makeNote,
  makeRest,
  makeScore,
  measureBeats,
  type Bar,
  type BarBreak,
  type Duration,
  type NoteEvent,
  type Score,
  type TimeSignature,
  type Tonic,
} from '../core/model';
import { compactRestRuns } from '../core/rest-compact';
import { EPS, bestSpelling, isMultiple, representDuration, type Segment } from '../core/spelling';
import { compactTieChains } from '../core/tie-compact';
import { countLyricNotes } from '../midi/import';
import { isStep, shiftStep, spellMidi, xmlPitchToMidi, type Step } from './pitch';
import { child, childNumber, childText, childrenNamed, parseXml, type XmlElement } from './xml';

/** 导入网格：32 分音符（模型能写出的最短时值） */
export const MUSICXML_GRID = 0.125;

const TYPE_DURATION: Record<string, Duration> = {
  whole: 1,
  half: 2,
  quarter: 4,
  eighth: 8,
  '16th': 16,
  '32nd': 32,
};

/** 节拍器单位 → 拍数（四分音符 = 1 拍），用于把 `<metronome>` 换算成四分音符 BPM */
const UNIT_BEATS: Record<string, number> = {
  breve: 8,
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
};

const DEFAULT_TEMPO = 120;

// ---------- 原始数据（按 MusicXML 读出来，未做取舍） ----------

interface RawNote {
  /** 相对小节开头的拍位 */
  start: number;
  /** 拍数；倚音为 0 */
  dur: number;
  rest: boolean;
  unpitched: boolean;
  /** 实际音高（移调乐器已换算），休止 / 无音高为 NaN */
  midi: number;
  /** 实际音高的音名字母（换算移调后）；不知道写法时为 null */
  letter: Step | null;
  voice: string;
  staff: string;
  chord: boolean;
  grace: boolean;
  cue: boolean;
  tieStart: boolean;
  tieStop: boolean;
  slurStarts: string[];
  slurStops: string[];
  /** 歌词：段号 → 文本 */
  lyrics: Map<string, string>;
  tuplet: { actual: number; normal: number } | null;
  type: string;
  dots: number;
  velocity: number | null;
}

interface RawMeasure {
  number: string;
  implicit: boolean;
  /** 时间轴走到的最远拍位（全部声部） */
  length: number;
  timeSig: TimeSignature;
  notes: RawNote[];
  repeatForward: boolean;
  repeatBackward: boolean;
  ending: boolean;
  breakBefore: BarBreak | null;
}

interface RawPart {
  id: string;
  name: string;
  measures: RawMeasure[];
  /** 第一个调号（已按移调换算成实际音高），没有写调号为 null */
  fifths: number | null;
  mode: string;
  keyChanges: number;
  timeChanges: number;
  firstTimeSig: TimeSignature | null;
  tempo: number | null;
  tempoChanges: number;
  jumps: number;
}

// ---------- 公开接口 ----------

export interface MusicXmlPartInfo {
  id: string;
  name: string;
  measureCount: number;
  /** 有音高的音符数（全部声部，不含倚音） */
  noteCount: number;
  minMidi: number;
  maxMidi: number;
  /** 出现过的歌词段号（升序） */
  verses: string[];
  /** 每段歌词的音节数 */
  lyricCounts: Record<string, number>;
  chordCount: number;
  voiceCount: number;
  /** 按这个声部的调号给出的 1=（`ALL_TONICS` 的写法） */
  tonic: string;
  hasNotes: boolean;
}

export interface MusicXmlAnalysis {
  title: string;
  subtitle: string;
  singer: string;
  composer: string;
  lyricist: string;
  tempo: number;
  timeSig: TimeSignature;
  parts: MusicXmlPartInfo[];
  suggestedPart: string;
  /** 调号是小调时为 true（谱面按关系大调写 1=） */
  minor: boolean;
  /** 乐谱里写明的换行 / 换页数 */
  breakCount: number;
  /** 换行 / 换页默认是否保留：本应用导出的文件里只有手动加的，其它软件的多半是自动排版的结果 */
  keepBreaks: boolean;
}

export interface MusicXmlImportOptions {
  /** 要导入的声部 id；不给就用 `suggestedPart` */
  partId?: string;
  /** 1= 的调名（`ALL_TONICS` 写法）；不给或空串就按乐谱调号 */
  tonic?: string;
  /** 歌词段号；不给取第一段，`null` 表示不导入歌词 */
  verse?: string | null;
  title?: string;
  tempo?: number;
  /** 保留乐谱里的换行 / 换页；不给就用 `keepBreaks` */
  breaks?: boolean;
}

export interface MusicXmlImportResult {
  score: Score;
  /** 导入时丢掉或改动的内容（中文，逐条给 UI 显示） */
  warnings: string[];
}

/** 解析 MusicXML 文本并检查根元素 */
export function parseMusicXml(text: string): XmlElement {
  const root = parseXml(text);
  if (root.name !== 'score-partwise' && root.name !== 'score-timewise') {
    throw new Error(`不是 MusicXML 文件（根元素是 <${root.name}>）`);
  }
  return root;
}

function toRoot(src: string | XmlElement): XmlElement {
  return typeof src === 'string' ? parseMusicXml(src) : src;
}

interface RawDocument {
  header: Pick<MusicXmlAnalysis, 'title' | 'subtitle' | 'singer' | 'composer' | 'lyricist'>;
  parts: RawPart[];
  /** 换行 / 换页：小节下标 → 断点。是整个总谱的属性，有的软件只写在第一个声部里，所以各声部取并集 */
  breaks: Map<number, BarBreak>;
  /** 本应用导出的文件 */
  own: boolean;
}

/**
 * 同一棵 XML 树只读一遍：对话框每改一个选项就重建一次预览，大总谱（几十个声部、几 MB）
 * 每次都把全部声部重读一遍会卡到上百毫秒。读出来的 RawPart 构建时只读不写，可以共享。
 */
const documentCache = new WeakMap<XmlElement, RawDocument>();

function readDocument(root: XmlElement): RawDocument {
  const cached = documentCache.get(root);
  if (cached) return cached;
  const parts = readPartList(root).map(({ id, name }) => readPart(root, id, name));
  if (parts.length === 0) throw new Error('MusicXML 里没有任何声部');
  const breaks = new Map<number, BarBreak>();
  for (const part of parts) {
    part.measures.forEach((m, i) => {
      if (i > 0 && m.breakBefore && breaks.get(i) !== 'page') breaks.set(i, m.breakBefore);
    });
  }
  const software = childText(child(child(root, 'identification'), 'encoding'), 'software');
  const doc = { header: readHeader(root), parts, breaks, own: software.includes('jianpu-editor') };
  documentCache.set(root, doc);
  return doc;
}

export function analyzeMusicXml(src: string | XmlElement): MusicXmlAnalysis {
  return analyzeDocument(readDocument(toRoot(src)));
}

function analyzeDocument({ header, parts, breaks, own }: RawDocument): MusicXmlAnalysis {
  const infos = parts.map(partInfo);
  const withNotes = infos.filter((p) => p.hasNotes);
  // 主旋律启发式：有歌词的声部优先（人声），否则第一个有音符的声部（总谱习惯把旋律放最上面）
  const suggested =
    withNotes.find((p) => p.verses.length > 0) ?? withNotes[0] ?? infos[0];
  const suggestedRaw = parts.find((p) => p.id === suggested.id) ?? parts[0];

  return {
    ...header,
    tempo: roundTempo(firstTempo(parts, suggestedRaw)),
    timeSig: suggestedRaw.firstTimeSig ?? parts.find((p) => p.firstTimeSig)?.firstTimeSig ?? { num: 4, den: 4 },
    parts: infos,
    suggestedPart: suggested.id,
    minor: suggestedRaw.mode === 'minor',
    breakCount: breaks.size,
    keepBreaks: own,
  };
}

export function buildScoreFromMusicXml(
  src: string | XmlElement,
  opts: MusicXmlImportOptions = {},
): MusicXmlImportResult {
  const doc = readDocument(toRoot(src));
  const analysis = analyzeDocument(doc);
  const partId = opts.partId ?? analysis.suggestedPart;
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) throw new Error(`找不到声部 ${partId}`);

  const tonic = opts.tonic ? parseTonic(opts.tonic) : fifthsToTonic(part.fifths ?? 0);
  const timeSig = part.firstTimeSig ?? analysis.timeSig;
  const verse =
    opts.verse === null ? null : (opts.verse ?? analysis.parts.find((p) => p.id === partId)?.verses[0] ?? null);
  const tempo = opts.tempo ?? roundTempo(firstTempo(doc.parts, part));

  const builder = new BarBuilder(tonic, verse);
  const bars = builder.build(part);
  const keepBreaks = opts.breaks ?? analysis.keepBreaks;
  if (keepBreaks) {
    for (const [i, kind] of doc.breaks) if (bars[i]) bars[i].breakBefore = kind;
  }

  const tied = compactTieChains(bars, { grid: MUSICXML_GRID });
  const rested = compactRestRuns(tied.bars, { grid: MUSICXML_GRID });

  const score = makeScore(
    {
      title: opts.title ?? analysis.title,
      subtitle: analysis.subtitle,
      singer: analysis.singer,
      composer: analysis.composer,
      lyricist: analysis.lyricist,
      tonic,
      timeSig,
      tempo,
      showLyrics: countLyricNotes(rested.bars) > 0,
    },
    rested.bars,
  );

  const warnings = builder.warnings(part, opts.tonic ? null : part.mode);
  if (!keepBreaks && doc.breaks.size > 0) {
    warnings.push(`乐谱里的 ${doc.breaks.size} 处换行 / 换页未保留（简谱自动换行）`);
  }
  return { score, warnings };
}

// ---------- 读取：页眉 / 声部表 / 声部 ----------

function readHeader(root: XmlElement): Pick<MusicXmlAnalysis, 'title' | 'subtitle' | 'singer' | 'composer' | 'lyricist'> {
  const credits: Record<string, string> = {};
  for (const credit of childrenNamed(root, 'credit')) {
    const type = childText(credit, 'credit-type');
    let prevRaw = '';
    // 换行保留（副标题第二行可能是演唱），其余空白压成一个空格。MuseScore 重存时把多行 credit 拆成
    // 几个 `<credit-words>`，换行留在前一段末尾，所以段与段之间看两侧有没有换行决定用换行还是空格接
    let words = '';
    for (const w of childrenNamed(credit, 'credit-words')) {
      const raw = w.text.replace(/\r\n?/g, '\n');
      const text = raw.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/[ \t]+/g, ' ').trim();
      if (!text) {
        if (raw.includes('\n') && words) words += '\n';
        continue;
      }
      const sep = !words || words.endsWith('\n') ? '' : /\n\s*$/.test(prevRaw) || /^\s*\n/.test(raw) ? '\n' : ' ';
      words += sep + text;
      prevRaw = raw;
    }
    words = words.trim();
    if (type && words && !credits[type]) credits[type] = words;
  }
  const identification = child(root, 'identification');
  const creator = (types: string[]): string =>
    childrenNamed(identification, 'creator')
      .find((c) => types.includes(c.attrs.type ?? ''))
      ?.text.trim() ?? '';

  const workTitle = childText(child(root, 'work'), 'work-title');
  const movementTitle = childText(root, 'movement-title');
  const title = workTitle || movementTitle || credits.title || '';
  // 演唱没有标准字段：本应用导出时写成副标题 credit 里「演唱 ×××」那一行，这里拆回来
  const subtitleLines = (credits.subtitle ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const singerLine = subtitleLines.find((l) => /^演唱[:：]?\s*\S/.test(l));
  const subtitle =
    subtitleLines.filter((l) => l !== singerLine).join(' ') ||
    (workTitle && movementTitle && movementTitle !== workTitle ? movementTitle : '');
  return {
    title,
    subtitle,
    singer: singerLine ? singerLine.replace(/^演唱[:：]?\s*/, '') : '',
    composer: creator(['composer']) || credits.composer || '',
    lyricist: creator(['lyricist', 'poet']) || credits.lyricist || credits.poet || '',
  };
}

function readPartList(root: XmlElement): { id: string; name: string }[] {
  const scoreParts = childrenNamed(child(root, 'part-list'), 'score-part');
  if (scoreParts.length > 0) {
    return scoreParts.map((sp, i) => ({
      id: sp.attrs.id ?? `P${i + 1}`,
      name: childText(sp, 'part-name') || childText(sp, 'part-abbreviation') || `声部 ${i + 1}`,
    }));
  }
  // 没有 part-list 的不规范文件：直接按 <part> 的 id 列
  const ids = new Set<string>();
  if (root.name === 'score-partwise') {
    for (const p of childrenNamed(root, 'part')) ids.add(p.attrs.id ?? '');
  } else {
    for (const m of childrenNamed(root, 'measure')) for (const p of childrenNamed(m, 'part')) ids.add(p.attrs.id ?? '');
  }
  return [...ids].map((id, i) => ({ id, name: `声部 ${i + 1}` }));
}

/** 声部的小节元素序列；score-timewise（小节套声部）转成与 partwise 一样的形状 */
function partMeasureElements(root: XmlElement, partId: string): XmlElement[] {
  if (root.name === 'score-partwise') {
    const part = childrenNamed(root, 'part').find((p) => (p.attrs.id ?? '') === partId);
    return childrenNamed(part, 'measure');
  }
  return childrenNamed(root, 'measure').map((m) => ({
    name: 'measure',
    attrs: m.attrs,
    text: '',
    children: childrenNamed(m, 'part').find((p) => (p.attrs.id ?? '') === partId)?.children ?? [],
  }));
}

const JUMP_WORDS = /\b(D\.?\s?C\.?|D\.?\s?S\.?|Fine|Coda|To\s+Coda|Segno|da\s+capo|dal\s+segno)\b/i;

function readPart(root: XmlElement, id: string, name: string): RawPart {
  const part: RawPart = {
    id,
    name,
    measures: [],
    fifths: null,
    mode: 'major',
    keyChanges: 0,
    timeChanges: 0,
    firstTimeSig: null,
    tempo: null,
    tempoChanges: 0,
    jumps: 0,
  };
  let divisions = 1;
  let timeSig: TimeSignature = { num: 4, den: 4 };
  let chromatic = 0;
  let diatonic = 0;
  let octaveChange = 0;
  let transposed = false;
  let writtenFifths: number | null = null;

  const noteTempo = (bpm: number | undefined): void => {
    if (bpm === undefined || !(bpm > 0)) return;
    if (part.tempo === null) part.tempo = bpm;
    else if (Math.abs(bpm - part.tempo) > 0.5) part.tempoChanges += 1;
  };
  const noteSound = (sound: XmlElement | undefined): void => {
    if (!sound) return;
    if (sound.attrs.tempo !== undefined) noteTempo(Number(sound.attrs.tempo));
    for (const attr of ['dacapo', 'dalsegno', 'tocoda', 'fine', 'segno', 'coda']) {
      if (sound.attrs[attr] !== undefined) {
        part.jumps += 1;
        break;
      }
    }
  };

  for (const measureEl of partMeasureElements(root, id)) {
    const measure: RawMeasure = {
      number: measureEl.attrs.number ?? String(part.measures.length + 1),
      implicit: measureEl.attrs.implicit === 'yes',
      length: 0,
      timeSig,
      notes: [],
      repeatForward: false,
      repeatBackward: false,
      ending: false,
      breakBefore: null,
    };
    let pos = 0;
    let lastStart = 0;

    for (const el of measureEl.children) {
      switch (el.name) {
        case 'attributes': {
          const div = childNumber(el, 'divisions');
          if (div !== undefined && div > 0) divisions = div;
          const transpose = child(el, 'transpose');
          if (transpose) {
            chromatic = childNumber(transpose, 'chromatic') ?? 0;
            diatonic = childNumber(transpose, 'diatonic') ?? 0;
            octaveChange = childNumber(transpose, 'octave-change') ?? 0;
            transposed = chromatic !== 0 || octaveChange !== 0;
          }
          const key = child(el, 'key');
          const fifths = childNumber(key, 'fifths');
          if (fifths !== undefined) {
            if (writtenFifths === null) {
              writtenFifths = fifths;
              part.fifths = transposed ? concertFifths(fifths, chromatic) : fifths;
              part.mode = childText(key, 'mode') || 'major';
            } else if (fifths !== writtenFifths) {
              part.keyChanges += 1;
              writtenFifths = fifths;
            }
          }
          const time = child(el, 'time');
          if (time && !child(time, 'senza-misura')) {
            const num = String(childText(time, 'beats'))
              .split('+')
              .reduce((acc, s) => acc + (Number(s) || 0), 0);
            const den = childNumber(time, 'beat-type') ?? 4;
            if (num > 0 && den > 0) {
              const next = { num, den };
              if (!part.firstTimeSig) part.firstTimeSig = next;
              else if (next.num !== timeSig.num || next.den !== timeSig.den) part.timeChanges += 1;
              timeSig = next;
              measure.timeSig = next;
            }
          }
          break;
        }
        case 'note': {
          const note = readNote(el, divisions, { chromatic, diatonic, octaveChange, transposed });
          if (note.chord) {
            note.start = lastStart;
          } else {
            note.start = pos;
            lastStart = pos;
            if (!note.grace) pos += note.dur;
          }
          measure.length = Math.max(measure.length, pos);
          measure.notes.push(note);
          break;
        }
        case 'backup':
          pos = Math.max(0, pos - (childNumber(el, 'duration') ?? 0) / divisions);
          break;
        case 'forward':
          pos += (childNumber(el, 'duration') ?? 0) / divisions;
          measure.length = Math.max(measure.length, pos);
          break;
        case 'direction': {
          noteSound(child(el, 'sound'));
          for (const dt of childrenNamed(el, 'direction-type')) {
            const metronome = child(dt, 'metronome');
            if (metronome) noteTempo(metronomeBpm(metronome));
            if (child(dt, 'segno') || child(dt, 'coda')) part.jumps += 1;
            for (const w of childrenNamed(dt, 'words')) if (JUMP_WORDS.test(w.text)) part.jumps += 1;
          }
          break;
        }
        case 'sound':
          noteSound(el);
          break;
        case 'print':
          if (el.attrs['new-page'] === 'yes') measure.breakBefore = 'page';
          else if (el.attrs['new-system'] === 'yes') measure.breakBefore ??= 'line';
          break;
        case 'barline': {
          const repeat = child(el, 'repeat');
          if (repeat?.attrs.direction === 'forward') measure.repeatForward = true;
          if (repeat?.attrs.direction === 'backward') measure.repeatBackward = true;
          if (child(el, 'ending')) measure.ending = true;
          if (child(el, 'segno') || child(el, 'coda')) part.jumps += 1;
          break;
        }
        default:
          break;
      }
    }
    part.measures.push(measure);
  }
  return part;
}

interface TransposeState {
  chromatic: number;
  diatonic: number;
  octaveChange: number;
  transposed: boolean;
}

function readNote(el: XmlElement, divisions: number, tr: TransposeState): RawNote {
  const pitchEl = child(el, 'pitch');
  let midi = Number.NaN;
  let letter: Step | null = null;
  if (pitchEl) {
    const step = childText(pitchEl, 'step').toUpperCase();
    const octave = childNumber(pitchEl, 'octave');
    if (isStep(step) && octave !== undefined) {
      const written = xmlPitchToMidi({ step, alter: childNumber(pitchEl, 'alter') ?? 0, octave });
      midi = written + (tr.transposed ? tr.chromatic + 12 * tr.octaveChange : 0);
      // 移调乐器没写 <diatonic> 时不知道实际音高怎么拼，交给 pitchToMapping 按调号猜
      letter = !tr.transposed ? step : tr.chromatic === 0 || tr.diatonic !== 0 ? shiftStep(step, tr.diatonic) : null;
    }
  }

  const ties = childrenNamed(el, 'tie').map((t) => t.attrs.type);
  const notations = childrenNamed(el, 'notations');
  const tied = notations.flatMap((n) => childrenNamed(n, 'tied')).map((t) => t.attrs.type);
  const slurs = notations.flatMap((n) => childrenNamed(n, 'slur'));

  const lyrics = new Map<string, string>();
  for (const ly of childrenNamed(el, 'lyric')) {
    const num = ly.attrs.number ?? '1';
    const text = childrenNamed(ly, 'text')
      .map((t) => t.text.trim())
      .join('');
    if (text && !/^[-–—_~\s　]+$/.test(text) && !lyrics.has(num)) lyrics.set(num, text);
  }

  const tm = child(el, 'time-modification');
  const actual = childNumber(tm, 'actual-notes');
  const normal = childNumber(tm, 'normal-notes');
  const dynamics = el.attrs.dynamics !== undefined ? Number(el.attrs.dynamics) : Number.NaN;

  return {
    start: 0,
    dur: Math.max(0, (childNumber(el, 'duration') ?? 0) / divisions),
    rest: !!child(el, 'rest'),
    unpitched: !!child(el, 'unpitched'),
    midi,
    letter,
    voice: childText(el, 'voice') || '1',
    staff: childText(el, 'staff') || '1',
    chord: !!child(el, 'chord'),
    grace: !!child(el, 'grace'),
    cue: !!child(el, 'cue'),
    tieStart: ties.includes('start') || tied.includes('start') || tied.includes('continue'),
    tieStop: ties.includes('stop') || tied.includes('stop') || tied.includes('continue'),
    slurStarts: slurs.filter((s) => s.attrs.type === 'start').map((s) => s.attrs.number ?? '1'),
    slurStops: slurs.filter((s) => s.attrs.type === 'stop').map((s) => s.attrs.number ?? '1'),
    lyrics,
    tuplet: actual && normal && actual > 0 && normal > 0 ? { actual, normal } : null,
    type: childText(el, 'type'),
    dots: childrenNamed(el, 'dot').length,
    velocity: Number.isFinite(dynamics) ? Math.max(1, Math.min(127, Math.round((dynamics / 100) * 90))) : null,
  };
}

function metronomeBpm(metronome: XmlElement): number | undefined {
  const perMinute = parseFloat(childText(metronome, 'per-minute').replace(/^[^\d.]+/, ''));
  if (!Number.isFinite(perMinute) || perMinute <= 0) return undefined;
  const unit = UNIT_BEATS[childText(metronome, 'beat-unit')] ?? 1;
  const dots = childrenNamed(metronome, 'beat-unit-dot').length;
  let beats = unit;
  for (let d = 0, add = unit / 2; d < dots; d += 1, add /= 2) beats += add;
  return perMinute * beats;
}

/** 移调乐器的记谱调号 → 实际调号：每个半音是 7 个五度，结果折回 -6..6 */
export function concertFifths(written: number, chromatic: number): number {
  const f = (((written + 7 * chromatic) % 12) + 12) % 12;
  return f > 6 ? f - 12 : f;
}

/** 调号（升号数为正）→ 1= 的调主。小调直接用同一个调号，自然就是关系大调 */
export function fifthsToTonic(fifths: number): Tonic {
  return tonicFromPc(fifths * 7, fifths < 0);
}

function firstTempo(others: RawPart[], preferred: RawPart): number {
  if (preferred.tempo !== null) return preferred.tempo;
  // 速度记号常常只写在总谱最上面那个声部
  return others.find((p) => p.tempo !== null)?.tempo ?? DEFAULT_TEMPO;
}

function roundTempo(bpm: number): number {
  return Math.max(20, Math.min(300, Math.round(bpm)));
}

function primaryVoice(part: RawPart): string {
  let fallback: string | null = null;
  for (const m of part.measures) {
    for (const n of m.notes) {
      if (n.grace || n.cue || n.staff !== '1') continue;
      if (!n.rest && !n.unpitched) return n.voice;
      fallback ??= n.voice;
    }
  }
  return fallback ?? '1';
}

function partInfo(part: RawPart): MusicXmlPartInfo {
  let noteCount = 0;
  let min = 128;
  let max = -1;
  let chordCount = 0;
  const voices = new Set<string>();
  const lyricCounts: Record<string, number> = {};
  for (const m of part.measures) {
    for (const n of m.notes) {
      if (n.grace || n.cue || n.rest || Number.isNaN(n.midi)) continue;
      voices.add(`${n.staff}/${n.voice}`);
      if (n.chord) {
        chordCount += 1;
        continue;
      }
      noteCount += 1;
      min = Math.min(min, n.midi);
      max = Math.max(max, n.midi);
      for (const num of n.lyrics.keys()) lyricCounts[num] = (lyricCounts[num] ?? 0) + 1;
    }
  }
  const tonic = formatTonic(fifthsToTonic(part.fifths ?? 0));
  return {
    id: part.id,
    name: part.name,
    measureCount: part.measures.length,
    noteCount,
    minMidi: noteCount > 0 ? min : 0,
    maxMidi: noteCount > 0 ? max : 0,
    verses: Object.keys(lyricCounts).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
    lyricCounts,
    chordCount,
    voiceCount: voices.size,
    tonic: ALL_TONICS.includes(tonic) ? tonic : 'C',
    hasNotes: noteCount > 0,
  };
}

// ---------- 构建小节 ----------

/** 一个要写进谱面的单位：选中声部里的一个音（和弦已合并成最高音）或休止 */
interface Item {
  start: number;
  dur: number;
  rest: boolean;
  midi: number;
  letter: Step | null;
  tieStart: boolean;
  tieStop: boolean;
  slurStarts: string[];
  slurStops: string[];
  lyric: string;
  tuplet: { actual: number; normal: number } | null;
  type: string;
  dots: number;
  velocity: number | null;
}

interface PrevNote {
  midi: number;
  tieStart: boolean;
}

const toUnits = (beats: number): number => Math.round(beats / MUSICXML_GRID);
const offGrid = (beats: number): boolean => !isMultiple(beats, MUSICXML_GRID);

class BarBuilder {
  private readonly preferFlat: boolean;
  private prev: PrevNote | null = null;
  private readonly openSlurs = new Set<string>();
  private stats = {
    chords: 0,
    otherVoices: 0,
    grace: 0,
    unpitched: 0,
    clamped: 0,
    pickup: false,
    padded: [] as number[],
    rounded: 0,
    tuplets: 0,
    otherTuplets: 0,
    dropped: 0,
  };

  constructor(
    private readonly tonic: Tonic,
    private readonly verse: string | null,
  ) {
    this.preferFlat = isFlatKey(tonic);
  }

  build(part: RawPart): Bar[] {
    const voice = primaryVoice(part);
    const bars: Bar[] = part.measures.map((m, index) => this.buildBar(m, index, voice));
    if (bars.length === 0) bars.push(makeBar([makeRest(1)]));

    part.measures.forEach((m, i) => {
      if (m.repeatForward) {
        bars[i].left = 'repeat-start';
        // 行中间的 `|:` 由前一小节的右小节线画出（layout 只在行首画小节的左侧反复线）
        if (i > 0 && bars[i - 1].right === 'normal') bars[i - 1].right = 'repeat-start';
      }
      if (m.repeatBackward) bars[i].right = 'repeat-end';
    });
    const last = bars[bars.length - 1];
    if (last.right !== 'repeat-end') last.right = 'final';
    return bars;
  }

  private collectItems(m: RawMeasure, voice: string): Item[] {
    const items: Item[] = [];
    for (const n of m.notes) {
      if (n.grace) {
        if (!n.rest) this.stats.grace += 1;
        continue;
      }
      if (n.cue) continue;
      if (n.staff !== '1' || n.voice !== voice) {
        if (!n.rest && !n.chord) this.stats.otherVoices += 1;
        continue;
      }
      if (n.unpitched) {
        this.stats.unpitched += 1;
        continue;
      }
      const lyric = this.verse !== null ? (n.lyrics.get(this.verse) ?? '') : '';
      const prev = items[items.length - 1];
      if (n.chord && prev && !prev.rest && Math.abs(prev.start - n.start) < EPS) {
        // 和弦取最高音；歌词、圆滑线可能写在和弦里任何一个音上
        this.stats.chords += 1;
        if (n.midi > prev.midi) {
          prev.midi = n.midi;
          prev.letter = n.letter;
          prev.tieStart = n.tieStart;
          prev.tieStop = n.tieStop;
        }
        prev.lyric ||= lyric;
        prev.slurStarts.push(...n.slurStarts);
        prev.slurStops.push(...n.slurStops);
        continue;
      }
      if (!n.rest && Number.isNaN(n.midi)) continue;
      items.push({
        start: n.start,
        dur: n.dur,
        rest: n.rest,
        midi: n.midi,
        letter: n.letter,
        tieStart: n.tieStart,
        tieStop: n.tieStop,
        slurStarts: [...n.slurStarts],
        slurStops: [...n.slurStops],
        lyric,
        tuplet: n.tuplet,
        type: n.type,
        dots: n.dots,
        velocity: n.velocity,
      });
    }
    return items.sort((a, b) => a.start - b.start);
  }

  private buildBar(m: RawMeasure, index: number, voice: string): Bar {
    const bar = makeBar([]);
    const expected = measureBeats(m.timeSig);
    let offset = 0;
    if (m.length < expected - EPS) {
      if (index === 0) {
        // 弱起：音符靠右，前面补休止
        offset = expected - m.length;
        this.stats.pickup = true;
      } else {
        this.stats.padded.push(index + 1);
      }
    }
    const barUnits = toUnits(Math.max(expected, m.length + offset));
    let pos = 0;

    for (const item of this.collectItems(m, voice)) {
      const triplet = !!item.tuplet && item.tuplet.actual * 2 === item.tuplet.normal * 3;
      if (item.tuplet && !triplet) this.stats.otherTuplets += 1;
      if (!item.tuplet && (offGrid(item.start) || offGrid(item.start + item.dur))) this.stats.rounded += 1;

      let s = toUnits(item.start + offset);
      const e = Math.min(barUnits, toUnits(item.start + item.dur + offset));
      if (e <= pos || e <= s) {
        if (!item.rest) this.stats.dropped += 1;
        continue;
      }
      if (s < pos) s = pos;
      if (s > pos) this.pushRest(bar, s - pos);

      if (item.rest) {
        if (triplet) this.pushTripletRest(bar, item, e - s);
        else this.pushRest(bar, e - s);
      } else {
        this.pushNote(bar, item, e - s, triplet);
      }
      pos = e;
    }
    if (pos < barUnits) this.pushRest(bar, barUnits - pos);
    return bar;
  }

  private pushRest(bar: Bar, units: number): void {
    for (const seg of representDuration(units * MUSICXML_GRID, MUSICXML_GRID, false)) {
      bar.events.push(makeRest(seg.duration, seg.dotted));
    }
    this.prev = null;
  }

  private pushTripletRest(bar: Bar, item: Item, units: number): void {
    const written = writtenValue(item);
    if (written) bar.events.push(makeRest(written.duration, written.dotted));
    else this.pushRest(bar, units);
    this.prev = null;
  }

  private pushNote(bar: Bar, item: Item, units: number, triplet: boolean): void {
    const mapping = spellMidi(item.midi, item.letter, this.tonic, this.preferFlat);
    if (mapping.octave > 2 || mapping.octave < -2) {
      this.stats.clamped += 1;
      mapping.octave = Math.max(-2, Math.min(2, mapping.octave));
    }

    let segments: Segment[];
    if (triplet) {
      this.stats.tuplets += 1;
      const written = writtenValue(item);
      // 三连音只是显示记号：按记号时值写（八分三连音就写八分），不按实际的 2/3 拍
      segments = written
        ? [{ duration: written.duration, dotted: written.dotted, dashes: 0, covered: 0 }]
        : spell((units * MUSICXML_GRID * item.tuplet!.actual) / item.tuplet!.normal);
    } else {
      segments = spell(units * MUSICXML_GRID);
    }

    const headTie =
      this.prev !== null && this.prev.midi === item.midi && (item.tieStop || this.prev.tieStart);
    const headSlur = this.openSlurs.size > 0;
    for (const n of item.slurStops) this.openSlurs.delete(n);
    for (const n of item.slurStarts) this.openSlurs.add(n);
    // 一个音拆成几个记号时，后面的记号也要在圆滑线里，弧线才盖得住整个音
    const contSlur = headSlur || this.openSlurs.size > 0;
    const velocity = item.velocity ?? 96;

    const make = (seg: Segment, tie: boolean, slur: boolean, dotted: boolean): NoteEvent =>
      makeNote(mapping.degree, seg.duration, {
        octave: mapping.octave,
        accidental: mapping.accidental,
        dotted,
        tie,
        slur,
        triplet,
        velocity,
      });

    segments.forEach((seg, i) => {
      const note = make(seg, i === 0 ? headTie : true, i === 0 ? headSlur : contSlur, seg.dotted);
      if (i === 0 && item.lyric) note.lyric = item.lyric;
      bar.events.push(note);
      // 附点音符后面不能接增时线，那几拍写成同音连音音符（与 MIDI 量化同一规则）
      for (let d = 0; d < seg.dashes; d += 1) {
        bar.events.push(seg.dotted ? make(seg, true, contSlur, false) : makeDash());
      }
    });
    this.prev = { midi: item.midi, tieStart: item.tieStart };
  }

  warnings(part: RawPart, mode: string | null): string[] {
    const s = this.stats;
    const out: string[] = [];
    if (mode === 'minor') out.push('乐谱是小调，按关系大调写 1=（简谱习惯，如 A 小调写 1=C）');
    if (s.pickup) out.push('第 1 小节是弱起，前面已补休止符补满');
    if (s.padded.length > 0) out.push(`${listBars(s.padded)} 不满一小节，已在后面补休止符`);
    if (s.chords > 0) out.push(`${s.chords} 个和弦音已省略（和弦只保留最高音）`);
    if (s.otherVoices > 0) out.push(`其它声部 / 谱表的 ${s.otherVoices} 个音未导入（只取第 1 谱表的主声部）`);
    if (s.grace > 0) out.push(`${s.grace} 个倚音已跳过`);
    if (s.unpitched > 0) out.push(`${s.unpitched} 个无音高（打击乐）音符已跳过`);
    if (s.tuplets > 0) out.push(`${s.tuplets} 个三连音按记号时值导入（三连音目前只是显示记号，所在小节拍数会多出来）`);
    if (s.otherTuplets > 0) out.push(`${s.otherTuplets} 个非三连音的连音（五连音等）按实际时值近似，不加标记`);
    if (s.rounded > 0) out.push(`${s.rounded} 个音的时值比 32 分音符更细，已就近取整`);
    if (s.dropped > 0) out.push(`${s.dropped} 个音取整后时值为 0，已丢弃`);
    if (s.clamped > 0) out.push(`${s.clamped} 个音超出 ±2 个八度点，已压回（音高相差整八度）`);
    if (part.keyChanges > 0) out.push(`曲中 ${part.keyChanges} 处转调未保留（全曲按第一个调号记谱，音高不变）`);
    if (part.timeChanges > 0) out.push(`曲中 ${part.timeChanges} 处拍号变化未保留（全曲使用第一个拍号）`);
    if (part.tempoChanges > 0) out.push(`曲中 ${part.tempoChanges} 处速度变化未保留`);
    if (part.measures.some((m) => m.ending)) out.push('跳房子（第一 / 第二结尾）未保留，各结尾按顺序排列');
    if (part.jumps > 0) out.push('D.C. / D.S. / Coda 等跳转记号未保留');
    return out;
  }
}

function writtenValue(item: Item): { duration: Duration; dotted: boolean } | null {
  const duration = TYPE_DURATION[item.type];
  if (!duration) return null;
  // 简谱不写附点二分 / 附点全音符（见 core/spelling.ts）
  return { duration, dotted: item.dots > 0 && duration > 2 };
}

/** 拍数 → 记号序列：连音线最少、其次记号最少；拍数不在网格上时退回贪心 */
function spell(beats: number): Segment[] {
  return (
    bestSpelling(beats, MUSICXML_GRID, true) ?? representDuration(beats, MUSICXML_GRID, true)
  );
}

function listBars(bars: number[]): string {
  const shown = bars.slice(0, 6).join('、');
  return `第 ${shown}${bars.length > 6 ? ` 等 ${bars.length} 个` : ''} 小节`;
}
