/**
 * 简谱 → MusicXML（score-partwise 4.0，单声部、单谱表），给 MuseScore / Finale / Sibelius / Dorico 打开。
 *
 * - 一个 `Bar` = 一个 `<measure>`；divisions = 48（覆盖 32 分、附点 32 分与三连音 32 分）。
 * - 增时线并进前面的音：时值 = `noteBeats(note)` + n × `durationBeats(基础时值)`，与 `barBeatLength` 同一规则；
 *   一个音写不成单个「音符类型 + 附点」时拆成几个，用连音线连起来。
 * - 连音线：模型的 `tie` 表示「与**前一个**音相连」，MusicXML 把 `<tie type="start">` 写在前一个音上，
 *   所以要往后看一个音；`<tie>`（发声）与 `<notations><tied>`（显示）两个都写。不同音高之间的 tie 不写。
 * - 圆滑线：与排版共用 `slurGroups`（`core/layout.ts`），一组的首音 start、末音 stop。
 * - 三连音：`triplet` 标记的音写成真正的 3:2 连音（`<time-modification>`，时长取记号时值的 2/3），
 *   与导入（记号时值 + 标记）对称，打谱软件里的小节长度因此是对的。模型里三连音只是显示记号，
 *   所以本应用自己的播放 / MIDI 导出与这里的时值不同，这是已知差异（真三连音计时是第三阶段）。
 * - 音名从调主字母数起（1=bE 时升 4 写 A 还原），见 `pitch.ts` 的 `mappingToXmlPitch`。调号的五度数
 *   超出 ±7 的调（`G#` `D#` `A#`，移调能走到）换成异名同音调来拼写，音高不变。
 * - 手动换行 / 换页（`Bar.breakBefore`）写成该小节开头的 `<print new-system / new-page>`；自动换行不写，
 *   打谱软件按自己的五线谱宽度排。
 * - 页眉：标题 `<work-title>` + 作曲 / 作词 `<creator>`，另写一组带位置的 `<credit>`
 *   （标题、副标题、作曲、作词），MuseScore 按 credit 排页眉；演唱没有标准字段，写成副标题 credit 的第二行「演唱 ×××」。
 */
import { LETTER_PC, accidentalOffset, tonicFromPc } from '../core/constants';
import { slurGroups } from '../core/layout';
import {
  INSTRUMENT_LABELS,
  durationBeats,
  measureBeats,
  noteBeats,
  restBeats,
  type InstrumentPreset,
  type NoteEvent,
  type Score,
  type Tonic,
} from '../core/model';
import { mappingToXmlPitch, xmlPitchToMidi, type XmlPitch } from './pitch';

export const MUSICXML_DIVISIONS = 48;

const EPS = 1e-6;

/** 可写成单个音符的时值（拍）→ 类型 + 附点数，从长到短（拆分时贪心取最长） */
const NOTE_VALUES: { beats: number; type: string; dots: number }[] = [
  { beats: 6, type: 'whole', dots: 1 },
  { beats: 4, type: 'whole', dots: 0 },
  { beats: 3, type: 'half', dots: 1 },
  { beats: 2, type: 'half', dots: 0 },
  { beats: 1.5, type: 'quarter', dots: 1 },
  { beats: 1, type: 'quarter', dots: 0 },
  { beats: 0.75, type: 'eighth', dots: 1 },
  { beats: 0.5, type: 'eighth', dots: 0 },
  { beats: 0.375, type: '16th', dots: 1 },
  { beats: 0.25, type: '16th', dots: 0 },
  { beats: 0.1875, type: '32nd', dots: 1 },
  { beats: 0.125, type: '32nd', dots: 0 },
  { beats: 0.0625, type: '64th', dots: 0 },
];

/** 音色 → General MIDI 音色号（0 起；写进 `<midi-program>` 时 +1） */
const GM_PROGRAM: Record<InstrumentPreset, number> = {
  piano: 0,
  flute: 73,
  violin: 40,
  organ: 19,
  guitar: 24,
  clarinet: 71,
  musicbox: 10,
};

/** 音名字母 → 该大调的调号五度数（C=0, G=1, F=-1 …） */
const LETTER_FIFTHS: Record<Tonic['letter'], number> = { C: 0, D: 2, E: 4, F: -1, G: 1, A: 3, B: 5 };

export function tonicFifths(t: Tonic): number {
  return LETTER_FIFTHS[t.letter] + 7 * accidentalOffset(t.accidental);
}

/**
 * 拼写用的调主：五度数在 ±7 以内就是它自己；`G#`（8 个升号）这类理论调换成异名同音的 `bA`，
 * 否则打谱软件里满屏重升号。调主的 MIDI 音高不变，所以八度点与音高都不受影响。
 */
export function spellingTonic(t: Tonic): Tonic {
  const fifths = tonicFifths(t);
  if (fifths >= -7 && fifths <= 7) return t;
  return tonicFromPc(LETTER_PC[t.letter] + accidentalOffset(t.accidental), fifths > 7);
}

// ---------- 发声单位 ----------

interface NoteItem {
  kind: 'note';
  /** 来源音符（补出来的续接音为 null） */
  ev: NoteEvent | null;
  pitch: XmlPitch;
  midi: number;
  /** 记号时值（拍），三连音未乘 2/3 */
  beats: number;
  /** 后续增时线每根加多少拍 */
  base: number;
  triplet: boolean;
  tieStart: boolean;
  tieStop: boolean;
  slurStart: boolean;
  slurStop: boolean;
  tupletStart: boolean;
  tupletStop: boolean;
  lyric: string;
  velocity: number;
}

interface RestItem {
  kind: 'rest';
  beats: number;
}

type Item = NoteItem | RestItem;

export interface MusicXmlExportResult {
  xml: string;
  measureCount: number;
  /** 发声的音（连音线连起来的算一个） */
  noteCount: number;
}

function buildItems(score: Score, tonic: Tonic): Item[][] {
  const spell = spellingTonic(tonic);
  const measures: Item[][] = [];
  let last: NoteItem | null = null;
  const byEvent = new Map<NoteEvent, NoteItem>();

  const noteItem = (ev: NoteEvent | null, like: Pick<NoteItem, 'pitch' | 'triplet' | 'velocity'>, beats: number, base: number): NoteItem => ({
    kind: 'note',
    ev,
    pitch: like.pitch,
    midi: xmlPitchToMidi(like.pitch),
    beats,
    base,
    triplet: like.triplet,
    tieStart: false,
    tieStop: false,
    slurStart: false,
    slurStop: false,
    tupletStart: false,
    tupletStop: false,
    lyric: ev?.lyric ?? '',
    velocity: like.velocity,
  });
  const fromEvent = (ev: NoteEvent): Pick<NoteItem, 'pitch' | 'triplet' | 'velocity'> => ({
    pitch: mappingToXmlPitch({ degree: ev.degree, accidental: ev.accidental, octave: ev.octave }, spell),
    triplet: ev.triplet,
    velocity: ev.velocity,
  });

  for (const bar of score.bars) {
    const items: Item[] = [];
    let inBar: NoteItem | null = null;
    for (const ev of bar.events) {
      if (ev.kind === 'note' && !(ev.degree >= 1 && ev.degree <= 7)) {
        // 旧工程文件里写成音符的休止（degree 0）：算不出音高，按休止导出（与播放跳过它同理）
        items.push({ kind: 'rest', beats: noteBeats(ev) });
        last = null;
        inBar = null;
      } else if (ev.kind === 'note') {
        const item = noteItem(ev, fromEvent(ev), noteBeats(ev), durationBeats(ev.duration));
        if (ev.tie && last && last.midi === item.midi) {
          item.tieStop = true;
          last.tieStart = true;
        }
        byEvent.set(ev, item);
        items.push(item);
        last = item;
        inBar = item;
      } else if (ev.kind === 'rest') {
        items.push({ kind: 'rest', beats: restBeats(ev) });
        last = null;
        inBar = null;
      } else if (inBar) {
        inBar.beats += inBar.base;
      } else if (last) {
        // 小节开头的增时线：延续上一小节末尾的音（拍数按 barBeatLength 的规则记 1 拍）
        const item = noteItem(null, last, 1, 1);
        item.tieStop = true;
        last.tieStart = true;
        items.push(item);
        last = item;
        inBar = item;
      } else {
        items.push({ kind: 'rest', beats: 1 });
      }
    }
    measures.push(items);
  }

  // 圆滑线：与排版同一分组规则
  const refs = score.bars.flatMap((bar) =>
    bar.events.filter((e): e is NoteEvent => e.kind === 'note').map((note) => ({ note })),
  );
  for (const group of slurGroups(refs)) {
    const first = byEvent.get(group[0].note);
    const lastItem = byEvent.get(group[group.length - 1].note);
    if (first) first.slurStart = true;
    if (lastItem) lastItem.slurStop = true;
  }

  // 三连音括号：小节内连续的三连音音符，记号时值凑满「首音基础时值 × 3」就收一组
  for (const items of measures) {
    let open: NoteItem | null = null;
    let sum = 0;
    let unit = 0;
    let prev: NoteItem | null = null;
    const close = (): void => {
      if (open && prev) {
        open.tupletStart = true;
        prev.tupletStop = true;
      }
      open = null;
      sum = 0;
    };
    for (const item of items) {
      if (item.kind !== 'note' || !item.triplet) {
        close();
        prev = null;
        continue;
      }
      if (!open) {
        open = item;
        unit = item.ev ? durationBeats(item.ev.duration) : item.base;
      }
      prev = item;
      sum += item.beats;
      if (sum >= unit * 3 - EPS) close();
    }
    close();
  }
  return measures;
}

/** 记号时值 → 一串可写的音符值（贪心取最长，拆开的部分用连音线连接） */
function splitValue(beats: number): { beats: number; type: string; dots: number }[] {
  const out: { beats: number; type: string; dots: number }[] = [];
  let remaining = beats;
  while (remaining > 1 / 96) {
    const v = NOTE_VALUES.find((nv) => nv.beats <= remaining + EPS);
    if (!v) break;
    out.push(v);
    remaining -= v.beats;
  }
  return out;
}

// ---------- 写 XML ----------

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const divs = (beats: number): number => Math.max(1, Math.round(beats * MUSICXML_DIVISIONS));

function pitchXml(p: XmlPitch): string {
  return `<pitch><step>${p.step}</step>${p.alter !== 0 ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
}

function noteXml(item: NoteItem): string[] {
  const factor = item.triplet ? 2 / 3 : 1;
  const parts = splitValue(item.beats);
  const out: string[] = [];
  parts.forEach((seg, i) => {
    const first = i === 0;
    const lastSeg = i === parts.length - 1;
    const tieStop = first ? item.tieStop : true;
    const tieStart = lastSeg ? item.tieStart : true;
    const notations: string[] = [];
    if (tieStop) notations.push('<tied type="stop"/>');
    if (tieStart) notations.push('<tied type="start"/>');
    if (first && item.slurStart) notations.push('<slur type="start" number="1"/>');
    if (lastSeg && item.slurStop) notations.push('<slur type="stop" number="1"/>');
    if (first && item.tupletStart) notations.push('<tuplet type="start" bracket="yes"/>');
    if (lastSeg && item.tupletStop) notations.push('<tuplet type="stop"/>');

    // 默认力度 96 不写，免得每个音都挂一个 dynamics 属性
    const dyn = item.velocity !== 96 ? ` dynamics="${Math.round((item.velocity / 90) * 10000) / 100}"` : '';
    out.push(
      `<note${dyn}>` +
        pitchXml(item.pitch) +
        `<duration>${divs(seg.beats * factor)}</duration>` +
        (tieStop ? '<tie type="stop"/>' : '') +
        (tieStart ? '<tie type="start"/>' : '') +
        '<voice>1</voice>' +
        `<type>${seg.type}</type>` +
        '<dot/>'.repeat(seg.dots) +
        (item.triplet
          ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>'
          : '') +
        (notations.length > 0 ? `<notations>${notations.join('')}</notations>` : '') +
        (first && item.lyric
          ? `<lyric number="1"><syllabic>single</syllabic><text>${escapeXml(item.lyric)}</text></lyric>`
          : '') +
        '</note>',
    );
  });
  return out;
}

function restXml(beats: number): string[] {
  return splitValue(beats).map(
    (seg) =>
      `<note><rest/><duration>${divs(seg.beats)}</duration><voice>1</voice>` +
      `<type>${seg.type}</type>${'<dot/>'.repeat(seg.dots)}</note>`,
  );
}

function measureRestXml(beats: number): string {
  return `<note><rest measure="yes"/><duration>${divs(beats)}</duration><voice>1</voice></note>`;
}

const barlineXml = (location: 'left' | 'right', style: string, repeat?: 'forward' | 'backward'): string =>
  `<barline location="${location}"><bar-style>${style}</bar-style>` +
  `${repeat ? `<repeat direction="${repeat}"/>` : ''}</barline>`;

/** A4 页面（MuseScore 默认：1 mm = 40 / 7.05 tenths），credit 坐标按它算 */
const PAGE = { width: 1190, height: 1683, margin: 85 };

function creditXml(type: string, words: string, x: number, y: number, justify: string, size: number): string {
  return (
    `<credit page="1"><credit-type>${type}</credit-type>` +
    `<credit-words default-x="${x}" default-y="${y}" justify="${justify}" valign="top" font-size="${size}">` +
    `${escapeXml(words)}</credit-words></credit>`
  );
}

function headerXml(score: Score): string {
  const m = score.meta;
  const out: string[] = [];
  if (m.title) out.push(`<work><work-title>${escapeXml(m.title)}</work-title></work>`);
  const creators: string[] = [];
  if (m.composer) creators.push(`<creator type="composer">${escapeXml(m.composer)}</creator>`);
  if (m.lyricist) creators.push(`<creator type="lyricist">${escapeXml(m.lyricist)}</creator>`);
  out.push(
    `<identification>${creators.join('')}<encoding><software>jianpu-editor</software>` +
      '<supports element="accidental" type="no"/><supports element="beam" type="no"/>' +
      '<supports element="stem" type="no"/></encoding></identification>',
  );
  out.push(
    '<defaults><scaling><millimeters>7.05</millimeters><tenths>40</tenths></scaling>' +
      `<page-layout><page-height>${PAGE.height}</page-height><page-width>${PAGE.width}</page-width>` +
      `<page-margins type="both"><left-margin>${PAGE.margin}</left-margin><right-margin>${PAGE.margin}</right-margin>` +
      `<top-margin>${PAGE.margin}</top-margin><bottom-margin>${PAGE.margin}</bottom-margin></page-margins>` +
      '</page-layout></defaults>',
  );
  const center = PAGE.width / 2;
  let y = PAGE.height - PAGE.margin;
  if (m.title) {
    out.push(creditXml('title', m.title, center, y, 'center', 22));
    y -= 50;
  }
  // 演唱没有标准字段，写成副标题的第二行：MuseScore 把标题下方居中的 credit 都并进同一个副标题框，
  // 单独一条 credit 会与副标题叠在一起。导入时按「演唱」开头的行拆回来。
  const subtitleLines = [m.subtitle, m.singer ? `演唱 ${m.singer}` : ''].filter(Boolean);
  if (subtitleLines.length > 0) {
    out.push(creditXml('subtitle', subtitleLines.join('\n'), center, y, 'center', 14));
    y -= 36 * subtitleLines.length;
  }
  if (m.lyricist) out.push(creditXml('lyricist', `${m.lyricist} 作词`, PAGE.width - PAGE.margin, y, 'right', 11));
  if (m.composer) {
    out.push(creditXml('composer', `${m.composer} 作曲`, PAGE.width - PAGE.margin, y - (m.lyricist ? 24 : 0), 'right', 11));
  }
  return out.join('');
}

/** 旋律平均音高低于 G3 用低音谱号，否则高音谱号 */
function clefXml(measures: Item[][]): string {
  const pitches = measures.flatMap((items) => items.filter((i): i is NoteItem => i.kind === 'note').map((i) => i.midi));
  const avg = pitches.length > 0 ? pitches.reduce((a, b) => a + b, 0) / pitches.length : 60;
  return avg < 55 ? '<clef><sign>F</sign><line>4</line></clef>' : '<clef><sign>G</sign><line>2</line></clef>';
}

export function exportScoreToMusicXml(score: Score): MusicXmlExportResult {
  const meta = score.meta;
  const tonic = spellingTonic(meta.tonic);
  const measuresAll = buildItems(score, meta.tonic);

  // 末尾的空小节是编辑器留给输入用的，不导出（至少保留一个小节）
  let count = score.bars.length;
  while (count > 1 && score.bars[count - 1].events.length === 0) count -= 1;
  const measures = measuresAll.slice(0, Math.max(1, count));
  const barBeats = measureBeats(meta.timeSig);

  const instrument = INSTRUMENT_LABELS[meta.instrument] ?? '钢琴';
  const program = GM_PROGRAM[meta.instrument] ?? 0;
  const tempo = Math.round(meta.tempo * 100) / 100;

  let noteCount = 0;
  const body: string[] = [];
  measures.forEach((items, index) => {
    const bar = score.bars[index];
    const parts: string[] = [`<measure number="${index + 1}">`];
    if (index > 0 && bar.breakBefore) parts.push(`<print new-${bar.breakBefore === 'page' ? 'page' : 'system'}="yes"/>`);
    if (index === 0) {
      parts.push(
        `<attributes><divisions>${MUSICXML_DIVISIONS}</divisions>` +
          `<key><fifths>${tonicFifths(tonic)}</fifths><mode>major</mode></key>` +
          `<time><beats>${meta.timeSig.num}</beats><beat-type>${meta.timeSig.den}</beat-type></time>` +
          `${clefXml(measures)}</attributes>`,
      );
    }
    const prevRight = index > 0 ? score.bars[index - 1].right : 'normal';
    if (bar.left === 'repeat-start' || prevRight === 'repeat-start') {
      parts.push(barlineXml('left', 'heavy-light', 'forward'));
    }
    if (index === 0) {
      parts.push(
        '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>' +
          `<per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`,
      );
    }

    const allRests = items.every((i) => i.kind === 'rest');
    const total = items.reduce((acc, i) => acc + i.beats, 0);
    if (items.length === 0 || (allRests && Math.abs(total - barBeats) < EPS)) {
      parts.push(measureRestXml(barBeats));
    } else {
      for (const item of items) {
        if (item.kind === 'rest') {
          parts.push(...restXml(item.beats));
        } else {
          parts.push(...noteXml(item));
          if (!item.tieStop) noteCount += 1;
        }
      }
    }

    if (bar.right === 'repeat-end') parts.push(barlineXml('right', 'light-heavy', 'backward'));
    else if (bar.right === 'final' || index === measures.length - 1) parts.push(barlineXml('right', 'light-heavy'));
    else if (bar.right === 'none') parts.push(barlineXml('right', 'none'));
    parts.push('</measure>');
    body.push(parts.join(''));
  });

  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" ' +
    '"http://www.musicxml.org/dtds/partwise.dtd">\n' +
    '<score-partwise version="4.0">\n' +
    headerXml(score) +
    '\n<part-list><score-part id="P1">' +
    `<part-name>${escapeXml(instrument)}</part-name>` +
    `<score-instrument id="P1-I1"><instrument-name>${escapeXml(instrument)}</instrument-name></score-instrument>` +
    `<midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>${program + 1}</midi-program>` +
    '</midi-instrument></score-part></part-list>\n' +
    `<part id="P1">\n${body.join('\n')}\n</part>\n</score-partwise>\n`;

  return { xml, measureCount: measures.length, noteCount };
}

export function scoreToMusicXml(score: Score): string {
  return exportScoreToMusicXml(score).xml;
}
