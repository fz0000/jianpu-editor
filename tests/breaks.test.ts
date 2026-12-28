import { describe, expect, it } from 'vitest';
import { ScoreStore } from '../src/core/document';
import { layoutScore, type LayoutResult } from '../src/core/layout';
import { cloneScore, makeBar, makeNote, makeScore, type BarBreak, type Score } from '../src/core/model';
import { defaultPage, type PageSetup } from '../src/core/page';
import { deserializeScore, serializeScore } from '../src/io/json';
import { scoreToMusicXml } from '../src/musicxml/export';
import { analyzeMusicXml, buildScoreFromMusicXml } from '../src/musicxml/import';

/** 手动换行 / 换页（Bar.breakBefore）：排版、编辑、保存、MusicXML 往返 */

const A4: PageSetup = { size: 'A4', landscape: false, marginMm: 15 };

/** breaks：小节下标 → 断点 */
function song(barCount: number, breaks: Record<number, BarBreak> = {}, page = A4, barsPerLine = 4): Score {
  const bars = Array.from({ length: barCount }, (_, i) => ({
    ...makeBar([1, 2, 3, 4].map(() => makeNote(1, 4))),
    ...(breaks[i] && { breakBefore: breaks[i] }),
  }));
  return makeScore({ title: '测试', page, barsPerLine }, bars);
}

const lines = (layout: LayoutResult): number[] => layout.systems.map((s) => s.barSlots.length);
const breaksOf = (score: Score): Record<number, BarBreak> =>
  Object.fromEntries(score.bars.flatMap((b, i) => (b.breakBefore ? [[i, b.breakBefore]] : [])));

describe('排版', () => {
  it('换行处提前断行，之后重新从头数每行小节数', () => {
    expect(lines(layoutScore(song(12), 900))).toEqual([4, 4, 4]);
    expect(lines(layoutScore(song(12, { 2: 'line' }), 900))).toEqual([2, 4, 4, 2]);
    expect(lines(layoutScore(song(12, { 2: 'line' }, defaultPage()), 900))).toEqual([2, 4, 4, 2]);
  });

  it('断点正好落在行首时不会多出空行；第 1 小节的断点不起作用', () => {
    expect(lines(layoutScore(song(8, { 0: 'page', 4: 'line' }), 900))).toEqual([4, 4]);
    expect(layoutScore(song(8, { 0: 'page' }), 900).pages).toHaveLength(1);
  });

  it('短行的小节与别的行同宽、左对齐，节拍网格不变', () => {
    const layout = layoutScore(song(12, { 2: 'line' }), 900);
    const widths = new Set(layout.systems.flatMap((s) => s.barSlots.map((b) => b.width)));
    expect(widths.size).toBe(1);
  });

  it('每一行都手动断短时，小节撑满整行而不是只占左半边', () => {
    const layout = layoutScore(song(8, { 2: 'line', 4: 'line', 6: 'line' }), 900);
    const full = layoutScore(song(8), 900);
    expect(lines(layout)).toEqual([2, 2, 2, 2]);
    expect(layout.systems[0].width).toBeCloseTo(full.systems[0].width, 6);
  });

  it('换页从新的一页开始；放得下也换', () => {
    const layout = layoutScore(song(12, { 4: 'page' }), 900);
    expect(layout.pages.map((p) => p.systems.map((s) => s.system.startBarIndex))).toEqual([[0], [4, 8]]);
    expect(layout.pages[1].pageNumber?.text).toBe('2 / 2');
  });

  it('自然换页与手动换页重合时不会多出空白页', () => {
    const natural = layoutScore(song(120), 900);
    const at = natural.pages[1].systems[0].system.startBarIndex;
    const layout = layoutScore(song(120, { [at]: 'page' }), 900);
    expect(layout.pages).toHaveLength(natural.pages.length);
  });

  it('连续视图与长图里换页只当换行；从连续视图打印时照样换页', () => {
    const score = song(12, { 2: 'page' }, defaultPage());
    const screen = layoutScore(score, 900);
    expect(screen.pages).toHaveLength(1);
    expect(lines(screen)).toEqual([2, 4, 4, 2]);
    expect(layoutScore(song(12, { 2: 'page' }), 900, { continuous: true }).pages).toHaveLength(1);
    expect(layoutScore(score, 900, { page: A4 }).pages).toHaveLength(2);
  });

  it('谱行记着自己是怎么断出来的（编辑器据此画标记）', () => {
    const layout = layoutScore(song(12, { 2: 'line', 6: 'page' }), 900);
    expect(layout.systems.map((s) => s.breakBefore)).toEqual([undefined, 'line', 'page', undefined]);
  });
});

describe('ScoreStore.toggleBreak', () => {
  it('加上 / 换一种 / 再按取消，每次一步撤销', () => {
    const store = new ScoreStore(song(4));
    expect(store.toggleBreak(2, 'line')).toBe(true);
    expect(breaksOf(store.getScore())).toEqual({ 2: 'line' });
    store.toggleBreak(2, 'page');
    expect(breaksOf(store.getScore())).toEqual({ 2: 'page' });
    store.toggleBreak(2, 'page');
    expect(breaksOf(store.getScore())).toEqual({});
    store.undo();
    expect(breaksOf(store.getScore())).toEqual({ 2: 'page' });
    store.undo();
    store.undo();
    expect(breaksOf(store.getScore())).toEqual({});
    store.redo();
    expect(breaksOf(store.getScore())).toEqual({ 2: 'line' });
  });

  it('第 1 小节 / 越界：不加，也不写历史', () => {
    const store = new ScoreStore(song(4));
    expect(store.toggleBreak(0, 'line')).toBe(false);
    expect(store.toggleBreak(9, 'line')).toBe(false);
    expect(store.canUndo).toBe(false);
  });

  it('插入小节：断点跟着原来的小节走', () => {
    const store = new ScoreStore(song(6, { 3: 'line' }));
    store.insertBar(0);
    expect(breaksOf(store.getScore())).toEqual({ 4: 'line' });
  });

  it('删除行首小节：断点留给顶上来的小节，换页不会降成换行', () => {
    const after = (breaks: Record<number, BarBreak>, remove: number) => {
      const store = new ScoreStore(song(6, breaks));
      store.removeBar(remove);
      return breaksOf(store.getScore());
    };
    expect(after({ 3: 'line' }, 3)).toEqual({ 3: 'line' });
    expect(after({ 3: 'page', 4: 'line' }, 3)).toEqual({ 3: 'page' });
    expect(after({ 3: 'line', 4: 'page' }, 3)).toEqual({ 3: 'page' });
    expect(after({ 5: 'line' }, 5)).toEqual({});
    expect(after({ 1: 'line' }, 0)).toEqual({});
  });

  it('记号精简不丢断点', () => {
    const score = song(4, { 2: 'line' });
    score.bars[2].events = [makeNote(1, 4), makeNote(1, 4, { tie: true }), makeNote(2, 2)];
    const store = new ScoreStore(score);
    expect(store.compactNotation().tiesRemoved).toBe(1);
    expect(breaksOf(store.getScore())).toEqual({ 2: 'line' });
  });
});

describe('保存', () => {
  it('工程文件往返、快照复制都保留', () => {
    const score = song(6, { 2: 'line', 4: 'page' });
    expect(breaksOf(deserializeScore(serializeScore(score)))).toEqual({ 2: 'line', 4: 'page' });
    expect(breaksOf(cloneScore(score))).toEqual({ 2: 'line', 4: 'page' });
  });

  it('旧文件 / 认不出的值当作没有断点', () => {
    const text = JSON.stringify({ bars: [{ events: [] }, { events: [], breakBefore: 'column' }, { breakBefore: 1 }] });
    expect(breaksOf(deserializeScore(text))).toEqual({});
  });
});

describe('MusicXML', () => {
  it('导出成小节开头的 <print>，自动换行不写', () => {
    const xml = scoreToMusicXml(song(12, { 0: 'page', 2: 'line', 6: 'page' }));
    expect(xml.match(/<print[^>]*>/g)).toEqual(['<print new-system="yes"/>', '<print new-page="yes"/>']);
    expect(xml).toContain('<measure number="3"><print new-system="yes"/>');
    expect(xml).toContain('<measure number="7"><print new-page="yes"/>');
  });

  it('本应用导出的文件往返不丢断点', () => {
    const { score, warnings } = buildScoreFromMusicXml(scoreToMusicXml(song(8, { 2: 'line', 6: 'page' })));
    expect(breaksOf(score)).toEqual({ 2: 'line', 6: 'page' });
    expect(warnings).toEqual([]);
  });

  const measure = (n: number, print = ''): string =>
    `<measure number="${n}">${print}${n === 1 ? '<attributes><divisions>1</divisions></attributes>' : ''}` +
    '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note></measure>';
  const SYS = '<print new-system="yes"/>';
  const PAGE = '<print new-system="yes" new-page="yes"/>';
  const other =
    '<score-partwise><identification><encoding><software>MuseScore 4.4</software></encoding></identification>' +
    '<part-list><score-part id="P1"><part-name>A</part-name></score-part>' +
    '<score-part id="P2"><part-name>B</part-name></score-part></part-list>' +
    `<part id="P1">${measure(1, PAGE)}${measure(2)}${measure(3, SYS)}${measure(4, PAGE)}${measure(5, '<print new-system="no"/>')}</part>` +
    `<part id="P2">${[1, 2, 3, 4, 5].map((n) => measure(n)).join('')}</part></score-partwise>`;

  it('别的软件的文件默认不照搬（它们把每一行都写进去），但会提示', () => {
    const info = analyzeMusicXml(other);
    expect(info.breakCount).toBe(2);
    expect(info.keepBreaks).toBe(false);
    const { score, warnings } = buildScoreFromMusicXml(other);
    expect(breaksOf(score)).toEqual({});
    expect(warnings.some((w) => w.includes('2 处换行'))).toBe(true);
  });

  it('要求保留时照搬；断点写在第一个声部里，导入第二个声部也有', () => {
    for (const partId of ['P1', 'P2']) {
      const { score, warnings } = buildScoreFromMusicXml(other, { partId, breaks: true });
      expect(breaksOf(score)).toEqual({ 2: 'line', 3: 'page' });
      expect(warnings.some((w) => w.includes('换行'))).toBe(false);
    }
  });
});
