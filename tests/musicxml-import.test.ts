import { describe, expect, it } from 'vitest';
import { ALL_TONICS, formatTonic, mappingToMidi, parseTonic, tonicMidiBase } from '../src/core/constants';
import {
  barBeatLength,
  isNote,
  measureBeats,
  type Accidental,
  type Degree,
  type NoteEvent,
  type Score,
} from '../src/core/model';
import { analyzeMusicXml, buildScoreFromMusicXml, concertFifths, fifthsToTonic } from '../src/musicxml/import';
import { isZip, readMusicXmlBytes } from '../src/musicxml/mxl';
import { mappingToXmlPitch, spellMidi, xmlPitchToMidi } from '../src/musicxml/pitch';
import { decodeXmlBytes, parseXml } from '../src/musicxml/xml';

// ---------- 构造 MusicXML 的小工具（测试里不放真实曲子，见 AGENTS.md 版权约定） ----------

interface NoteSpec {
  /** 'C4' / 'F#4' / 'Bb3'；'r' 为休止 */
  p: string;
  /** divisions = 4 时的时值：16 = 全音符，4 = 四分 */
  d: number;
  type?: string;
  dots?: number;
  extra?: string;
  notations?: string;
  voice?: number;
  staff?: number;
  chord?: boolean;
}

function noteXml(n: NoteSpec): string {
  let pitch: string;
  if (n.p === 'r') {
    pitch = '<rest/>';
  } else {
    const m = /^([A-G])(#|b)?(-?\d)$/.exec(n.p);
    if (!m) throw new Error(`bad pitch ${n.p}`);
    const alter = m[2] === '#' ? '<alter>1</alter>' : m[2] === 'b' ? '<alter>-1</alter>' : '';
    pitch = `<pitch><step>${m[1]}</step>${alter}<octave>${m[3]}</octave></pitch>`;
  }
  return (
    `<note>${n.chord ? '<chord/>' : ''}${pitch}<duration>${n.d}</duration>` +
    `<voice>${n.voice ?? 1}</voice>${n.type ? `<type>${n.type}</type>` : ''}` +
    `${'<dot/>'.repeat(n.dots ?? 0)}${n.staff ? `<staff>${n.staff}</staff>` : ''}` +
    `${n.extra ?? ''}${n.notations ? `<notations>${n.notations}</notations>` : ''}</note>`
  );
}

const q = (p: string, extra: Partial<NoteSpec> = {}): string => noteXml({ p, d: 4, type: 'quarter', ...extra });

interface DocOpts {
  fifths?: number;
  mode?: string;
  beats?: number;
  beatType?: number;
  head?: string;
  attrsExtra?: string;
  partName?: string;
}

function doc(measures: string[], opts: DocOpts = {}): string {
  const attrs =
    `<attributes><divisions>4</divisions><key><fifths>${opts.fifths ?? 0}</fifths>` +
    `<mode>${opts.mode ?? 'major'}</mode></key>` +
    `<time><beats>${opts.beats ?? 4}</beats><beat-type>${opts.beatType ?? 4}</beat-type></time>` +
    `${opts.attrsExtra ?? ''}</attributes>`;
  const body = measures
    .map((m, i) => `<measure number="${i + 1}">${i === 0 ? attrs : ''}${m}</measure>`)
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" ` +
    `"http://www.musicxml.org/dtds/partwise.dtd">\n` +
    `<score-partwise version="4.0">${opts.head ?? ''}<part-list><score-part id="P1">` +
    `<part-name>${opts.partName ?? 'Voice'}</part-name></score-part></part-list>` +
    `<part id="P1">${body}</part></score-partwise>`
  );
}

function notes(score: Score): NoteEvent[] {
  return score.bars.flatMap((b) => b.events.filter(isNote));
}

function expectFullBars(score: Score): void {
  const want = measureBeats(score.meta.timeSig);
  for (const bar of score.bars) expect(barBeatLength(bar)).toBeCloseTo(want, 9);
}

// ---------- XML 解析 ----------

describe('xml 解析器', () => {
  it('元素、属性、实体、CDATA、注释、DOCTYPE 内部子集', () => {
    const root = parseXml(
      '﻿<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><!-- c > d -->' +
        '<a k="1 &gt; 0" j=\'q\'><b/>t&amp;&#x4E2D;&#25991;<![CDATA[<raw>]]><c x="a>b">z</c></a>',
    );
    expect(root.name).toBe('a');
    expect(root.attrs).toEqual({ k: '1 > 0', j: 'q' });
    expect(root.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(root.text).toBe('t&中文<raw>');
    expect(root.children[1].attrs.x).toBe('a>b');
    expect(root.children[1].text).toBe('z');
  });

  it('没有元素时抛中文错误', () => {
    expect(() => parseXml('   ')).toThrow(/不是有效的 XML/);
  });

  it('按 BOM / UTF-16 解码', () => {
    const text = '<a>歌</a>';
    const le = new Uint8Array(2 + text.length * 2);
    le[0] = 0xff;
    le[1] = 0xfe;
    for (let i = 0; i < text.length; i += 1) {
      le[2 + i * 2] = text.charCodeAt(i) & 0xff;
      le[3 + i * 2] = text.charCodeAt(i) >> 8;
    }
    expect(decodeXmlBytes(le)).toBe(text);
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]);
    expect(decodeXmlBytes(utf8)).toBe(text);
  });

  it('非 MusicXML 根元素给出中文错误', () => {
    expect(() => analyzeMusicXml('<html><body/></html>')).toThrow(/不是 MusicXML/);
  });
});

// ---------- 音高拼写 ----------

describe('音高拼写', () => {
  it('全部 17 个调：简谱 → MusicXML 音高 → 简谱 往返不变', () => {
    const accs: Accidental[] = ['natural', 'sharp', 'flat'];
    for (const label of ALL_TONICS) {
      const tonic = parseTonic(label);
      const base = tonicMidiBase(tonic, 4);
      for (let degree = 1 as Degree; degree <= 7; degree = (degree + 1) as Degree) {
        for (const accidental of accs) {
          for (const octave of [-1, 0, 1]) {
            const m = { degree, accidental, octave };
            const xp = mappingToXmlPitch(m, tonic);
            const midi = xmlPitchToMidi(xp);
            expect(midi).toBe(mappingToMidi(m, base));
            expect(spellMidi(midi, xp.step, tonic, false)).toEqual(m);
          }
        }
      }
    }
  });

  it('1=bE 的升 4 写作 A 还原；A 还原读回升 4', () => {
    const tonic = parseTonic('bE');
    expect(mappingToXmlPitch({ degree: 4, accidental: 'sharp', octave: 0 }, tonic)).toEqual({
      step: 'A',
      alter: 0,
      octave: 4,
    });
    expect(spellMidi(69, 'A', tonic, true)).toEqual({ degree: 4, accidental: 'sharp', octave: 0 });
  });

  it('按写法区分升 6 与降 7（C 调 A# / Bb）', () => {
    const c = parseTonic('C');
    expect(spellMidi(70, 'A', c, true)).toEqual({ degree: 6, accidental: 'sharp', octave: 0 });
    expect(spellMidi(70, 'B', c, false)).toEqual({ degree: 7, accidental: 'flat', octave: 0 });
  });

  it('重升号退回按调号猜的写法', () => {
    // C## = D：字母 C 相对 1 差两个半音，单个升降号写不出
    expect(spellMidi(62, 'C', parseTonic('C'), false)).toEqual({ degree: 2, accidental: 'natural', octave: 0 });
  });

  it('调号 → 1=：升降号调、小调同调号、移调乐器换算', () => {
    expect(formatTonic(fifthsToTonic(0))).toBe('C');
    expect(formatTonic(fifthsToTonic(-3))).toBe('bE');
    expect(formatTonic(fifthsToTonic(6))).toBe('F#');
    expect(formatTonic(fifthsToTonic(7))).toBe('C#');
    expect(formatTonic(fifthsToTonic(-6))).toBe('bG');
    // 降 B 单簧管：记谱 D 大调（2 升）= 实际 C 大调
    expect(concertFifths(2, -2)).toBe(0);
    // A 单簧管：记谱 bE 大调（3 降）= 实际 C 大调
    expect(concertFifths(-3, -3)).toBe(0);
  });
});

// ---------- 导入 ----------

describe('MusicXML 导入', () => {
  it('简单旋律：音级、时值、小节拍数守恒、末小节终止线', () => {
    const xml = doc([
      q('C4') + q('D4') + q('E4') + q('F4'),
      noteXml({ p: 'G4', d: 8, type: 'half' }) + noteXml({ p: 'C5', d: 8, type: 'half' }),
    ]);
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(warnings).toEqual([]);
    expect(score.bars).toHaveLength(2);
    expect(notes(score).map((n) => [n.degree, n.octave, n.duration])).toEqual([
      [1, 0, 4],
      [2, 0, 4],
      [3, 0, 4],
      [4, 0, 4],
      [5, 0, 2],
      [1, 1, 2],
    ]);
    expect(score.bars[1].right).toBe('final');
    expectFullBars(score);
  });

  it('调号 3 降 → 1=bE，音级相对调主', () => {
    const xml = doc([q('Eb4') + q('A4') + q('Bb3') + q('D5')], { fifths: -3 });
    const { score } = buildScoreFromMusicXml(xml);
    expect(formatTonic(score.meta.tonic)).toBe('bE');
    expect(notes(score).map((n) => [n.degree, n.accidental, n.octave])).toEqual([
      [1, 'natural', 0],
      [4, 'sharp', 0],
      [5, 'natural', -1],
      [7, 'natural', 0],
    ]);
  });

  it('手动指定 1= 覆盖乐谱调号', () => {
    const xml = doc([q('C4') + q('D4') + q('E4') + q('F4')]);
    const { score } = buildScoreFromMusicXml(xml, { tonic: 'G' });
    expect(formatTonic(score.meta.tonic)).toBe('G');
    expect(notes(score)[0]).toMatchObject({ degree: 4, octave: -1 });
  });

  it('小调按关系大调写 1= 并提示', () => {
    const xml = doc([q('A4') + q('B4') + q('C5') + q('E5')], { mode: 'minor' });
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(formatTonic(score.meta.tonic)).toBe('C');
    expect(notes(score)[0].degree).toBe(6);
    expect(warnings.some((w) => w.includes('小调'))).toBe(true);
  });

  it('附点二分写成「数字 + 两条增时线」，附点四分保留附点，整小节休止', () => {
    const xml = doc(
      [
        noteXml({ p: 'C4', d: 12, type: 'half', dots: 1 }) + q('D4'),
        noteXml({ p: 'E4', d: 6, type: 'quarter', dots: 1 }) +
          noteXml({ p: 'F4', d: 2, type: 'eighth' }) +
          noteXml({ p: 'G4', d: 8, type: 'half' }),
        '<note><rest measure="yes"/><duration>16</duration><voice>1</voice></note>',
      ],
    );
    const { score } = buildScoreFromMusicXml(xml);
    expect(score.bars[0].events.map((e) => e.kind)).toEqual(['note', 'dash', 'dash', 'note']);
    const bar2 = score.bars[1].events.filter(isNote);
    expect(bar2[0]).toMatchObject({ duration: 4, dotted: true });
    expect(score.bars[2].events).toEqual([expect.objectContaining({ kind: 'rest', duration: 1 })]);
    expectFullBars(score);
  });

  it('跨小节连音线：后一个音 tie = true', () => {
    const xml = doc([
      q('C4') + q('D4') + q('E4') + q('G4', { extra: '<tie type="start"/>', notations: '<tied type="start"/>' }),
      q('G4', { extra: '<tie type="stop"/>', notations: '<tied type="stop"/>' }) + q('E4') + q('D4') + q('C4'),
    ]);
    const { score } = buildScoreFromMusicXml(xml);
    expect(score.bars[1].events[0]).toMatchObject({ kind: 'note', degree: 5, tie: true });
    expect(notes(score).filter((n) => n.tie)).toHaveLength(1);
  });

  it('小节内同音连音线合并成更长时值（导入后自动精简）', () => {
    const xml = doc([
      q('C4', { extra: '<tie type="start"/>' }) + noteXml({ p: 'C4', d: 2, type: 'eighth', extra: '<tie type="stop"/>' }) +
        noteXml({ p: 'D4', d: 2, type: 'eighth' }) + noteXml({ p: 'E4', d: 8, type: 'half' }),
    ]);
    const { score } = buildScoreFromMusicXml(xml);
    const first = score.bars[0].events[0];
    expect(first).toMatchObject({ kind: 'note', degree: 1, duration: 4, dotted: true, tie: false });
    expectFullBars(score);
  });

  it('圆滑线：起点之后的音 slur = true', () => {
    const xml = doc([
      q('C4', { notations: '<slur type="start" number="1"/>' }) +
        q('D4') +
        q('E4', { notations: '<slur type="stop" number="1"/>' }) +
        q('F4'),
    ]);
    const { score } = buildScoreFromMusicXml(xml);
    expect(notes(score).map((n) => n.slur)).toEqual([false, true, true, false]);
  });

  it('歌词：默认第一段，可选第二段，可不导入', () => {
    const ly = (num: number, text: string): string =>
      `<lyric number="${num}"><syllabic>single</syllabic><text>${text}</text></lyric>`;
    const xml = doc([
      q('C4', { extra: ly(1, '一') + ly(2, '甲') }) +
        q('D4', { extra: ly(1, '闪') + ly(2, '乙') }) +
        q('E4', { extra: `<lyric number="1"><extend/></lyric>` }) +
        q('F4', { extra: ly(1, '-') }),
    ]);
    const analysis = analyzeMusicXml(xml);
    expect(analysis.parts[0].verses).toEqual(['1', '2']);
    expect(analysis.parts[0].lyricCounts).toEqual({ '1': 2, '2': 2 });

    const v1 = buildScoreFromMusicXml(xml).score;
    expect(notes(v1).map((n) => n.lyric)).toEqual(['一', '闪', '', '']);
    expect(v1.meta.showLyrics).toBe(true);
    const v2 = buildScoreFromMusicXml(xml, { verse: '2' }).score;
    expect(notes(v2).map((n) => n.lyric)).toEqual(['甲', '乙', '', '']);
    const none = buildScoreFromMusicXml(xml, { verse: null }).score;
    expect(notes(none).every((n) => n.lyric === '')).toBe(true);
    expect(none.meta.showLyrics).toBe(false);
  });

  it('和弦取最高音、第二声部与第二谱表不导入，并提示', () => {
    const xml = doc(
      [
        q('C4') + q('E4', { chord: true }) + q('G4', { chord: true }) +
          noteXml({ p: 'D4', d: 12, type: 'half', dots: 1 }) +
          '<backup><duration>16</duration></backup>' +
          noteXml({ p: 'C3', d: 16, type: 'whole', voice: 2 }) +
          '<backup><duration>16</duration></backup>' +
          noteXml({ p: 'C2', d: 16, type: 'whole', voice: 5, staff: 2 }),
      ],
      { attrsExtra: '<staves>2</staves>' },
    );
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(notes(score).map((n) => n.degree)).toEqual([5, 2]);
    expect(warnings.some((w) => w.includes('和弦'))).toBe(true);
    expect(warnings.some((w) => w.includes('其它声部'))).toBe(true);
    expectFullBars(score);
    const info = analyzeMusicXml(xml).parts[0];
    expect(info.chordCount).toBe(2);
    expect(info.voiceCount).toBe(3);
  });

  it('倚音跳过', () => {
    const xml = doc([
      '<note><grace/><pitch><step>B</step><octave>3</octave></pitch><voice>1</voice><type>eighth</type></note>' +
        q('C4') + q('D4') + q('E4') + q('F4'),
    ]);
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(notes(score)).toHaveLength(4);
    expect(warnings.some((w) => w.includes('倚音'))).toBe(true);
  });

  it('弱起小节在前面补休止符', () => {
    const xml = `${doc([q('G3'), q('C4') + q('D4') + q('E4') + q('F4')])}`.replace(
      '<measure number="1">',
      '<measure number="0" implicit="yes">',
    );
    const { score, warnings } = buildScoreFromMusicXml(xml);
    // 3 拍休止写成二分 + 四分（简谱不写附点二分休止）
    expect(score.bars[0].events.map((e) => e.kind)).toEqual(['rest', 'rest', 'note']);
    expect(score.bars[0].events[2]).toMatchObject({ degree: 5, octave: -1 });
    expect(warnings.some((w) => w.includes('弱起'))).toBe(true);
    expectFullBars(score);
  });

  it('不满的中间小节在后面补休止符', () => {
    const xml = doc([q('C4') + q('D4') + q('E4') + q('F4'), q('G4') + q('A4')]);
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(score.bars[1].events.map((e) => e.kind)).toEqual(['note', 'note', 'rest']);
    expect(warnings.some((w) => w.includes('第 2 小节'))).toBe(true);
    expectFullBars(score);
  });

  it('移调乐器按 <transpose> 换成实际音高与调号', () => {
    const xml = doc([q('E4') + q('F#4') + q('G4') + q('D5')], {
      fifths: 2,
      attrsExtra: '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>',
    });
    const { score } = buildScoreFromMusicXml(xml);
    expect(formatTonic(score.meta.tonic)).toBe('C');
    expect(notes(score).map((n) => [n.degree, n.accidental])).toEqual([
      [2, 'natural'],
      [3, 'natural'],
      [4, 'natural'],
      [1, 'natural'],
    ]);
    expect(analyzeMusicXml(xml).parts[0].tonic).toBe('C');
  });

  it('三连音按记号时值写入并打上三连音标记', () => {
    const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
    const trip = (p: string): string =>
      `<note><pitch><step>${p}</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice>` +
      `<type>eighth</type>${tm}</note>`;
    // divisions 6 才能精确写三连音八分（2/6 拍）
    const xml = doc([trip('C') + trip('D') + trip('E') + '<note><pitch><step>F</step><octave>4</octave></pitch>' +
      '<duration>18</duration><voice>1</voice><type>half</type><dot/></note>'])
      .replace('<divisions>4</divisions>', '<divisions>6</divisions>');
    const { score, warnings } = buildScoreFromMusicXml(xml);
    const ns = notes(score);
    expect(ns.slice(0, 3).map((n) => [n.degree, n.duration, n.triplet])).toEqual([
      [1, 8, true],
      [2, 8, true],
      [3, 8, true],
    ]);
    expect(ns[3]).toMatchObject({ degree: 4, triplet: false });
    expect(warnings.some((w) => w.includes('三连音'))).toBe(true);
  });

  it('反复记号：|: 在小节左侧、:| 在右侧', () => {
    const fwd = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';
    const bwd = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>';
    const m = q('C4') + q('D4') + q('E4') + q('F4');
    const xml = doc([m, fwd + m, m + bwd, m]);
    const { score } = buildScoreFromMusicXml(xml);
    expect(score.bars.map((b) => [b.left, b.right])).toEqual([
      ['normal', 'repeat-start'],
      ['repeat-start', 'normal'],
      ['normal', 'repeat-end'],
      ['normal', 'final'],
    ]);
  });

  it('跳房子与 D.C. 提示', () => {
    const m = q('C4') + q('D4') + q('E4') + q('F4');
    const xml = doc([
      m,
      '<barline location="left"><ending number="1" type="start"/></barline>' + m,
      '<direction><direction-type><words>D.C. al Fine</words></direction-type></direction>' + m,
    ]);
    const { warnings } = buildScoreFromMusicXml(xml);
    expect(warnings.some((w) => w.includes('跳房子'))).toBe(true);
    expect(warnings.some((w) => w.includes('D.C.'))).toBe(true);
  });

  it('页眉信息与速度：work-title、creator、metronome（二分音符单位换算成四分）', () => {
    const head =
      '<work><work-title>小曲</work-title></work><movement-title>第一乐章</movement-title>' +
      '<identification><creator type="composer">某作曲</creator><creator type="lyricist">某作词</creator></identification>';
    const tempo =
      '<direction><direction-type><metronome><beat-unit>half</beat-unit><per-minute>40</per-minute></metronome>' +
      '</direction-type></direction>';
    const xml = doc([tempo + q('C4') + q('D4') + q('E4') + q('F4')], { head, beats: 4 });
    const analysis = analyzeMusicXml(xml);
    expect(analysis).toMatchObject({
      title: '小曲',
      subtitle: '第一乐章',
      composer: '某作曲',
      lyricist: '某作词',
      tempo: 80,
    });
    const { score } = buildScoreFromMusicXml(xml);
    expect(score.meta).toMatchObject({ title: '小曲', composer: '某作曲', lyricist: '某作词', tempo: 80 });
  });

  it('<sound tempo> 优先读出，拍号 3/4', () => {
    const xml = doc(['<sound tempo="72"/>' + q('C4') + q('D4') + q('E4')], { beats: 3 });
    const { score } = buildScoreFromMusicXml(xml);
    expect(score.meta.tempo).toBe(72);
    expect(score.meta.timeSig).toEqual({ num: 3, den: 4 });
    expectFullBars(score);
  });

  it('多声部：有歌词的声部优先推荐，可按 id 选声部', () => {
    const part = (id: string, body: string): string =>
      `<part id="${id}"><measure number="1"><attributes><divisions>4</divisions><key><fifths>0</fifths></key>` +
      `<time><beats>4</beats><beat-type>4</beat-type></time></attributes>${body}</measure></part>`;
    const xml =
      '<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part>' +
      '<score-part id="P2"><part-name>Voice</part-name></score-part></part-list>' +
      part('P1', q('C5') + q('C5') + q('C5') + q('C5')) +
      part('P2', q('E4', { extra: '<lyric><text>啊</text></lyric>' }) + q('E4') + q('E4') + q('E4')) +
      '</score-partwise>';
    const analysis = analyzeMusicXml(xml);
    expect(analysis.parts.map((p) => p.name)).toEqual(['Piano', 'Voice']);
    expect(analysis.suggestedPart).toBe('P2');
    expect(notes(buildScoreFromMusicXml(xml).score)[0].degree).toBe(3);
    expect(notes(buildScoreFromMusicXml(xml, { partId: 'P1' }).score)[0]).toMatchObject({ degree: 1, octave: 1 });
  });

  it('score-timewise 也能读', () => {
    const xml =
      '<score-timewise><part-list><score-part id="P1"><part-name>A</part-name></score-part></part-list>' +
      '<measure number="1"><part id="P1"><attributes><divisions>1</divisions>' +
      '<time><beats>2</beats><beat-type>4</beat-type></time></attributes>' +
      '<note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration></note>' +
      '<note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration></note></part></measure>' +
      '</score-timewise>';
    const { score } = buildScoreFromMusicXml(xml);
    expect(notes(score).map((n) => n.degree)).toEqual([5, 6]);
    expect(score.meta.timeSig).toEqual({ num: 2, den: 4 });
  });

  it('超出 ±2 个八度点的音压回并提示', () => {
    const xml = doc([q('C8') + q('C4') + q('C4') + q('C4')]);
    const { score, warnings } = buildScoreFromMusicXml(xml);
    expect(notes(score)[0].octave).toBe(2);
    expect(warnings.some((w) => w.includes('±2'))).toBe(true);
  });
});

// ---------- .mxl ----------

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  void writer.write(data as Uint8Array<ArrayBuffer>);
  void writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/** 写一个最小 zip（不算 CRC：读取端不校验） */
async function makeZip(files: { name: string; text: string; store?: boolean }[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = enc.encode(f.text);
    const data = f.store ? raw : await deflateRaw(raw);
    const name = enc.encode(f.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, f.store ? 0 : 8, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, f.store ? 0 : 8, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    chunks.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

describe('.mxl（压缩 MusicXML）', () => {
  const xml = doc([q('C4') + q('D4') + q('E4') + q('F4', { extra: '<lyric><text>歌</text></lyric>' })]);
  const container =
    '<?xml version="1.0"?><container><rootfiles>' +
    '<rootfile full-path="score/song.musicxml" media-type="application/vnd.recordare.musicxml+xml"/>' +
    '</rootfiles></container>';

  it('按 container.xml 找根文件并解压 deflate', async () => {
    const zip = await makeZip([
      { name: 'META-INF/container.xml', text: container },
      { name: 'score/other.xml', text: '<nope/>' },
      { name: 'score/song.musicxml', text: xml },
    ]);
    expect(isZip(zip)).toBe(true);
    const text = await readMusicXmlBytes(zip.buffer as ArrayBuffer);
    const { score } = buildScoreFromMusicXml(text);
    expect(notes(score).map((n) => n.degree)).toEqual([1, 2, 3, 4]);
    expect(notes(score)[3].lyric).toBe('歌');
  });

  it('没有 container.xml 时取第一个 .musicxml / .xml；存储（不压缩）条目也能读', async () => {
    const zip = await makeZip([{ name: 'song.xml', text: xml, store: true }]);
    expect(await readMusicXmlBytes(zip)).toBe(xml);
  });

  it('纯文本文件直接解码', async () => {
    const bytes = new TextEncoder().encode(xml);
    expect(isZip(bytes)).toBe(false);
    expect(await readMusicXmlBytes(bytes)).toBe(xml);
  });

  it('坏 zip 给中文错误', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    await expect(readMusicXmlBytes(bytes)).rejects.toThrow(/MXL 文件损坏/);
  });
});
