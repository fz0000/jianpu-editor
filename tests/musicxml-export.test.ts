import { describe, expect, it } from 'vitest';
import { ALL_TONICS, formatTonic, mappingToMidi, parseTonic, tonicMidiBase } from '../src/core/constants';
import { parseJianpuText } from '../src/core/jianpu-text';
import {
  barBeatLength,
  isNote,
  makeBar,
  makeScore,
  measureBeats,
  type Bar,
  type Meta,
  type NoteEvent,
  type Score,
  type ScoreEvent,
} from '../src/core/model';
import {
  MUSICXML_DIVISIONS,
  exportScoreToMusicXml,
  scoreToMusicXml,
  spellingTonic,
  tonicFifths,
} from '../src/musicxml/export';
import { buildScoreFromMusicXml } from '../src/musicxml/import';
import { child, childNumber, childText, childrenNamed, parseXml, type XmlElement } from '../src/musicxml/xml';
import { odeToJoyScore, twinkleScore } from '../src/samples';

function bars(text: string): Bar[] {
  const { bars: out, errors } = parseJianpuText(text);
  expect(errors).toEqual([]);
  return out;
}

function score(text: string, meta: Partial<Meta> = {}): Score {
  return makeScore({ timeSig: { num: 4, den: 4 }, ...meta }, bars(text));
}

function notes(s: Score): NoteEvent[] {
  return s.bars.flatMap((b) => b.events.filter(isNote));
}

/** 事件序列的可比较摘要（不含 id） */
function shape(s: Score): string[][] {
  return s.bars.map((b) =>
    b.events.map((e: ScoreEvent) => {
      if (e.kind === 'dash') return '-';
      if (e.kind === 'rest') return `0:${e.duration}${e.dotted ? '.' : ''}`;
      const acc = e.accidental === 'sharp' ? '#' : e.accidental === 'flat' ? 'b' : '';
      return (
        `${acc}${e.degree}@${e.octave}:${e.duration}${e.dotted ? '.' : ''}` +
        `${e.tie ? '~' : ''}${e.slur ? 's' : ''}${e.triplet ? 't' : ''}${e.lyric ? `[${e.lyric}]` : ''}`
      );
    }),
  );
}

/**
 * 按「发声」比较：增时线并进前一个音，只看总拍数。导入会把「2 -」写回二分音符（与 MIDI 导入同一拼写），
 * 记号不同但时值相同，所以往返比较不能逐记号比。
 */
function sound(s: Score): string[][] {
  return s.bars.map((b) => {
    const out: string[] = [];
    let last: NoteEvent | null = null;
    let beats = 0;
    const flush = (): void => {
      if (!last) return;
      const e = last;
      const acc = e.accidental === 'sharp' ? '#' : e.accidental === 'flat' ? 'b' : '';
      out.push(
        `${acc}${e.degree}@${e.octave}:${beats}${e.tie ? '~' : ''}${e.slur ? 's' : ''}` +
          `${e.triplet ? 't' : ''}${e.lyric ? `[${e.lyric}]` : ''}`,
      );
      last = null;
    };
    for (const e of b.events) {
      if (e.kind === 'dash' && last) {
        beats += 4 / (last as NoteEvent).duration;
        continue;
      }
      flush();
      if (e.kind === 'note') {
        last = e;
        beats = (4 / e.duration) * (e.dotted ? 1.5 : 1);
      } else if (e.kind === 'rest') {
        out.push(`0:${(4 / e.duration) * (e.dotted ? 1.5 : 1)}`);
      }
    }
    flush();
    return out;
  });
}

function measures(xml: string): XmlElement[] {
  return childrenNamed(child(parseXml(xml), 'part'), 'measure');
}

/** 一个小节里所有音符（非和弦）的 duration 之和，单位 divisions */
function measureDivisions(m: XmlElement): number {
  return childrenNamed(m, 'note')
    .filter((n) => !child(n, 'chord'))
    .reduce((acc, n) => acc + (childNumber(n, 'duration') ?? 0), 0);
}

function roundTrip(s: Score, tonic?: string): Score {
  return buildScoreFromMusicXml(scoreToMusicXml(s), tonic ? { tonic } : {}).score;
}

describe('MusicXML 导出：结构', () => {
  it('根元素、声部表、第一小节的 divisions / 调号 / 拍号 / 谱号 / 速度', () => {
    const xml = scoreToMusicXml(twinkleScore());
    const root = parseXml(xml);
    expect(root.name).toBe('score-partwise');
    expect(root.attrs.version).toBe('4.0');
    const sp = child(child(root, 'part-list'), 'score-part');
    expect(childText(sp, 'part-name')).toBe('钢琴');
    expect(childText(child(sp, 'midi-instrument'), 'midi-program')).toBe('1');

    const first = measures(xml)[0];
    const attrs = child(first, 'attributes');
    expect(childNumber(attrs, 'divisions')).toBe(MUSICXML_DIVISIONS);
    expect(childNumber(child(attrs, 'key'), 'fifths')).toBe(0);
    expect(childText(child(attrs, 'time'), 'beats')).toBe('2');
    expect(childText(child(attrs, 'clef'), 'sign')).toBe('G');
    const dir = child(first, 'direction');
    expect(child(dir, 'sound')?.attrs.tempo).toBe('108');
  });

  it('每个小节的时值之和等于拍号（含增时线、附点、休止）', () => {
    for (const s of [
      twinkleScore(),
      odeToJoyScore(),
      score('5 - - - | 5 - - 3 | 3. 2/ 1 0 | 0 0 1/ 2// 3// 4 | 1. 2/ 3/ 4/ 5'),
    ]) {
      const xml = scoreToMusicXml(s);
      const want = measureBeats(s.meta.timeSig) * MUSICXML_DIVISIONS;
      for (const m of measures(xml)) expect(measureDivisions(m)).toBe(want);
    }
  });

  it('增时线并进前面的音：四分 + 三条增时线 = 全音符，+ 两条 = 附点二分，八分 + 一条 = 四分', () => {
    const xml = scoreToMusicXml(score('5 - - - | 5 - - 3/ - 1'));
    const [m1, m2] = measures(xml);
    const n1 = childrenNamed(m1, 'note');
    expect(n1).toHaveLength(1);
    expect(childText(n1[0], 'type')).toBe('whole');
    const n2 = childrenNamed(m2, 'note');
    expect(n2.map((n) => [childText(n, 'type'), childrenNamed(n, 'dot').length])).toEqual([
      ['half', 1],
      ['quarter', 0],
      ['quarter', 0],
    ]);
  });

  it('写不成单个音符的时值拆开并用连音线连接', () => {
    // 二分 + 三条增时线（以二分为单位）= 8 拍，在 8/4 里写成全音符 ⌒ 全音符
    const s = makeScore({ timeSig: { num: 8, den: 4 } }, bars('5:2 - - -'.replace('5:2', '5 -').replace(/ - - -$/, ' - - - - - -')));
    // 文本格式没有二分音符写法，直接改事件：一个二分音符 + 三条增时线
    s.bars[0].events = [{ ...notes(s)[0], duration: 2 }, ...s.bars[0].events.slice(1, 4)];
    expect(barBeatLength(s.bars[0])).toBe(8);
    const ns = childrenNamed(measures(scoreToMusicXml(s))[0], 'note');
    // 贪心取最长：附点全音符（6 拍）⌒ 二分音符
    expect(ns.map((n) => [childText(n, 'type'), childrenNamed(n, 'dot').length])).toEqual([
      ['whole', 1],
      ['half', 0],
    ]);
    expect(childrenNamed(ns[0], 'tie').map((t) => t.attrs.type)).toEqual(['start']);
    expect(childrenNamed(ns[1], 'tie').map((t) => t.attrs.type)).toEqual(['stop']);
  });

  it('连音线：前一个音 start、后一个音 stop（跨小节）；不同音高之间的 tie 不写', () => {
    const s = score('1 2 3 5 | 5 3 2 1');
    s.bars[1].events[0] = { ...(s.bars[1].events[0] as NoteEvent), tie: true };
    s.bars[1].events[1] = { ...(s.bars[1].events[1] as NoteEvent), tie: true };
    const [m1, m2] = measures(scoreToMusicXml(s));
    const tieTypes = (n: XmlElement): (string | undefined)[] => childrenNamed(n, 'tie').map((t) => t.attrs.type);
    expect(tieTypes(childrenNamed(m1, 'note')[3])).toEqual(['start']);
    expect(tieTypes(childrenNamed(m2, 'note')[0])).toEqual(['stop']);
    expect(tieTypes(childrenNamed(m2, 'note')[1])).toEqual([]);
    const tied = childrenNamed(child(childrenNamed(m2, 'note')[0], 'notations'), 'tied');
    expect(tied.map((t) => t.attrs.type)).toEqual(['stop']);
  });

  it('圆滑线：连续标记的三个音共用一条（首音 start、末音 stop）', () => {
    const s = score('1 2 3 4');
    s.bars[0].events = s.bars[0].events.map((e, i) => (i === 1 || i === 2 ? { ...e, slur: true } : e));
    const ns = childrenNamed(measures(scoreToMusicXml(s))[0], 'note');
    const slurs = ns.map((n) => childrenNamed(child(n, 'notations'), 'slur').map((x) => x.attrs.type));
    expect(slurs).toEqual([['start'], [], ['stop'], []]);
  });

  it('三连音写成 3:2 连音，括号成组，小节长度按实际时值', () => {
    const s = makeScore({ timeSig: { num: 2, den: 4 } }, bars('1/ 2/ 3/ 5'));
    s.bars[0].events = s.bars[0].events.map((e, i) => (i < 3 ? { ...e, triplet: true } : e));
    const m = measures(scoreToMusicXml(s))[0];
    const ns = childrenNamed(m, 'note');
    expect(ns.map((n) => childNumber(n, 'duration'))).toEqual([16, 16, 16, 48]);
    expect(measureDivisions(m)).toBe(2 * MUSICXML_DIVISIONS);
    expect(ns.slice(0, 3).map((n) => childNumber(child(n, 'time-modification'), 'actual-notes'))).toEqual([3, 3, 3]);
    const tuplets = ns.map((n) => childrenNamed(child(n, 'notations'), 'tuplet').map((t) => t.attrs.type));
    expect(tuplets).toEqual([['start'], [], ['stop'], []]);
  });

  it('反复与终止线', () => {
    const s = score('|: 1 2 3 4 | 5 6 7 1\' :| 1 1 1 1');
    const ms = measures(scoreToMusicXml(s));
    const barlines = ms.map((m) =>
      childrenNamed(m, 'barline').map((b) => `${b.attrs.location}:${childText(b, 'bar-style')}:${child(b, 'repeat')?.attrs.direction ?? ''}`),
    );
    expect(barlines).toEqual([['left:heavy-light:forward'], ['right:light-heavy:backward'], ['right:light-heavy:']]);
  });

  it('末尾空小节不导出；中间空小节写整小节休止', () => {
    const s = score('1 2 3 4 | 5 6 7 1\'');
    s.bars.splice(1, 0, makeBar([]));
    s.bars.push(makeBar([]));
    const result = exportScoreToMusicXml(s);
    expect(result.measureCount).toBe(3);
    expect(result.noteCount).toBe(8);
    const rest = child(childrenNamed(measures(result.xml)[1], 'note')[0], 'rest');
    expect(rest?.attrs.measure).toBe('yes');
  });

  it('标题 / 歌词里的特殊字符转义；页眉 credit 与 creator', () => {
    const s = score('1 2 3 4', { title: 'A & B <C>', composer: '某"人', lyricist: '甲', singer: '乙', subtitle: '副' });
    notes(s)[0].lyric = '<啊>';
    const xml = scoreToMusicXml(s);
    const root = parseXml(xml);
    expect(childText(child(root, 'work'), 'work-title')).toBe('A & B <C>');
    const creators = childrenNamed(child(root, 'identification'), 'creator').map((c) => [c.attrs.type, c.text]);
    expect(creators).toEqual([
      ['composer', '某"人'],
      ['lyricist', '甲'],
    ]);
    const credits = childrenNamed(root, 'credit').map((c) => childText(c, 'credit-type'));
    expect(credits).toEqual(['title', 'subtitle', 'lyricist', 'composer']);
    const sub = childrenNamed(root, 'credit').find((c) => childText(c, 'credit-type') === 'subtitle');
    expect(childText(sub!, 'credit-words')).toBe('副\n演唱 乙');
    const lyric = child(childrenNamed(measures(xml)[0], 'note')[0], 'lyric');
    expect(childText(lyric, 'text')).toBe('<啊>');
  });

  it('演唱写在副标题第二行；MuseScore 重存后拆成两段 credit-words 也能读回', () => {
    const s = score('1 2 3 4', { subtitle: '副标题', singer: '某歌手' });
    const xml = scoreToMusicXml(s);
    expect(buildScoreFromMusicXml(xml).score.meta).toMatchObject({ subtitle: '副标题', singer: '某歌手' });
    // MuseScore 4 存出来的样子：换行留在第一段末尾
    const resaved = xml.replace(
      /<credit-words([^>]*)>副标题\n演唱 某歌手<\/credit-words>/,
      '<credit-words$1>副标题\n</credit-words>\n    <credit-words>演唱 某歌手</credit-words>',
    );
    expect(resaved).not.toBe(xml);
    expect(buildScoreFromMusicXml(resaved).score.meta).toMatchObject({ subtitle: '副标题', singer: '某歌手' });
    // 别人的文件里同一 credit 的几段文字照旧用空格接
    const other = xml.replace(
      /<credit-words([^>]*)>副标题\n演唱 某歌手<\/credit-words>/,
      '<credit-words$1>Op.</credit-words><credit-words>27</credit-words>',
    );
    expect(buildScoreFromMusicXml(other).score.meta).toMatchObject({ subtitle: 'Op. 27', singer: '' });
  });

  it('旧工程文件里 degree 为 0 的音符按休止导出，不写出 NaN', () => {
    const s = score('1 2 3 4');
    (s.bars[0].events[1] as unknown as { degree: number }).degree = 0;
    const xml = scoreToMusicXml(s);
    expect(xml).not.toContain('NaN');
    const ns = childrenNamed(measures(xml)[0], 'note');
    expect(ns.map((n) => (child(n, 'rest') ? 'rest' : 'note'))).toEqual(['note', 'rest', 'note', 'note']);
  });

  it('低音区旋律用低音谱号', () => {
    const xml = scoreToMusicXml(score('1, 3, 5, 1'));
    expect(childText(child(child(measures(xml)[0], 'attributes'), 'clef'), 'sign')).toBe('F');
  });
});

describe('MusicXML 导出：音名拼写', () => {
  it('1=bE 的升 4 写 A 还原，降 7 写 D 降', () => {
    const ns = childrenNamed(measures(scoreToMusicXml(score('#4 b7 1 5', { tonic: parseTonic('bE') })))[0], 'note');
    const pitches = ns.map((n) => {
      const p = child(n, 'pitch');
      return `${childText(p, 'step')}${childText(p, 'alter')}${childText(p, 'octave')}`;
    });
    expect(pitches).toEqual(['A4', 'D-15', 'E-14', 'B-14']);
  });

  it('调号五度数：C# = 7；G# / D# / A# 换成异名同音调拼写', () => {
    expect(tonicFifths(parseTonic('C#'))).toBe(7);
    expect(tonicFifths(parseTonic('bG'))).toBe(-6);
    expect(formatTonic(spellingTonic(parseTonic('G#')))).toBe('bA');
    expect(formatTonic(spellingTonic(parseTonic('D#')))).toBe('bE');
    expect(formatTonic(spellingTonic(parseTonic('A#')))).toBe('bB');
    for (const label of ALL_TONICS) {
      const f = tonicFifths(spellingTonic(parseTonic(label)));
      expect(f).toBeGreaterThanOrEqual(-7);
      expect(f).toBeLessThanOrEqual(7);
    }
  });
});

describe('简谱 → MusicXML → 简谱 往返', () => {
  it('小星星：记号、歌词、页眉、速度、拍号、终止线不变', () => {
    const src = twinkleScore();
    const back = roundTrip(src);
    expect(sound(back)).toEqual(sound(src));
    expect(back.meta).toMatchObject({
      title: '小星星',
      subtitle: 'C 调',
      composer: '法国民谣',
      lyricist: '佚名',
      tempo: 108,
      timeSig: { num: 2, den: 4 },
      showLyrics: true,
    });
    expect(back.bars[back.bars.length - 1].right).toBe('final');
  });

  it('欢乐颂：附点、增时线、歌词不变', () => {
    const src = odeToJoyScore();
    const back = roundTrip(src);
    expect(sound(back)).toEqual(sound(src));
    // 「2 -」读回二分音符：时值相同，只是记号写法
    expect(shape(back)[3]).toEqual(['3@0:4.[照]', '2@0:8[大]', '2@0:2[地]']);
  });

  it('17 个调 × 半音阶：音级、升降号、八度点不变；G# / D# / A# 读回异名调、音高不变', () => {
    const text = "1 #1 2 #2 | 3 4 #4 5 | #5 6 b7 7 | 1' b3 b6, 2''";
    for (const label of ALL_TONICS) {
      const tonic = parseTonic(label);
      const src = score(text, { tonic });
      const back = roundTrip(src);
      expect(formatTonic(back.meta.tonic), label).toBe(formatTonic(spellingTonic(tonic)));
      if (formatTonic(spellingTonic(tonic)) === label) {
        expect(shape(back), label).toEqual(shape(src));
      } else {
        // 按异名调的字母拼写，音级写法会变（#1 ↔ b2），但每个音的音高一致
        const base = (t: typeof tonic): number => tonicMidiBase(t, 4);
        const midis = (s: Score): number[] =>
          notes(s).map((n) => mappingToMidi(n, base(s.meta.tonic)));
        expect(midis(back), label).toEqual(midis(src));
      }
    }
  });

  it('连音线、圆滑线、三连音、反复、演唱、力度往返不变', () => {
    const src = makeScore(
      { timeSig: { num: 2, den: 4 }, singer: '某歌手' },
      bars('|: 1/ 2/ 3/ 5 | 5 3 :| 2 1 | 1 0'),
    );
    const evs = src.bars.flatMap((b) => b.events);
    const set = (i: number, patch: Partial<NoteEvent>): void => {
      Object.assign(evs[i], patch);
    };
    set(0, { triplet: true, velocity: 70 });
    set(1, { triplet: true, slur: true });
    set(2, { triplet: true, slur: true });
    set(4, { tie: true });
    set(8, { tie: true });
    const back = roundTrip(src);
    expect(shape(back)).toEqual(shape(src));
    expect(back.meta.singer).toBe('某歌手');
    expect(notes(back)[0].velocity).toBe(70);
    expect(back.bars.map((b) => [b.left, b.right])).toEqual(src.bars.map((b, i) => [b.left, i === 3 ? 'final' : b.right]));
  });
});
