import { describe, expect, it } from 'vitest';
import { distribute, layoutScore, type LayoutResult } from '../src/core/layout';
import { ACCIDENTAL_W, CAP_HEIGHT, DASH_W, DIGIT_W, DOT_R, DOTTED_DOT_DX, lyricWidth } from '../src/core/metrics';
import { makeBar, makeNote, makeRest, makeScore, type Bar, type Degree, type Duration, type Meta, type NoteEvent } from '../src/core/model';
import { defaultPage, type PageSetup } from '../src/core/page';

/**
 * 密集小节只影响自己那一行（core/layout.ts 的 measureBar / fitPerLine / distribute）。
 * 旧模型全曲共用一套列宽：一个带音节的十六分音符、一个超拍的小节，就让整首歌每行只剩一两小节。
 */

const A4: PageSetup = { size: 'A4', landscape: false, marginMm: 15 };

const n = (d: number, v: Duration, o: Partial<NoteEvent> = {}): NoteEvent => makeNote(d as Degree, v, o);

/** 一首普通的 2/4 流行歌：八分、十六分混排，每个音一个字 */
function pop(): Bar[] {
  const phrase = (): Bar[] => [
    makeBar([n(3, 4, { lyric: '琥' }), n(5, 4, { lyric: '珀,' })]),
    makeBar([n(4, 8, { lyric: '泪' }), n(3, 16, { lyric: '一' }), n(2, 8, { lyric: '滴', dotted: true }), n(3, 8, { lyric: '滴' })]),
    makeBar([makeRest(8), n(4, 8, { lyric: '被' }), n(3, 8, { lyric: '反' }), n(1, 8, { lyric: '锁,' })]),
    makeBar([n(1, 8, { lyric: '苍' }), n(1, 16, { lyric: '狗' }), n(1, 8, { lyric: '与' }), n(5, 8, { lyric: '海' }), n(3, 16, { lyric: '鸥,' })]),
    makeBar([n(2, 16, { lyric: '念' }), n(3, 16), n(2, 4, { lyric: '头,', dotted: true })]),
    makeBar([makeRest(4), n(3, 8, { lyric: '潺' }), n(4, 16, { lyric: '潺' }), n(5, 16, { lyric: '的' })]),
    makeBar([n(3, 2)]),
    makeBar([n(1, 4, { octave: 1, lyric: '不' }), n(2, 4, { octave: 1, lyric: '朽,' })]),
  ];
  return Array.from({ length: 8 }, phrase).flat();
}

/** 四个四分音符 */
const plain = (): Bar => makeBar([1, 2, 3, 4].map((d) => n(d, 4)));
/** 一拍里挤四个三音节的十六分音符，正常一拍的好几倍宽 */
const dense = (): Bar =>
  makeBar([...Array.from({ length: 4 }, () => n(1, 16, { lyric: '密密密' })), n(2, 4), n(3, 4), n(4, 4)]);

function lay(bars: Bar[], meta: Partial<Meta> = {}): LayoutResult {
  return layoutScore(makeScore({ timeSig: { num: 4, den: 4 }, showLyrics: true, page: A4, ...meta }, bars), 900);
}
const lines = (l: LayoutResult): number[] => l.systems.map((s) => s.barSlots.length);

/** 同一行相邻记号的墨迹最少还差多少相撞（负数 = 撞了） */
function clearance(l: LayoutResult): number {
  let worst = Infinity;
  for (const system of l.systems) {
    const ink = system.blocks.map((b) => {
      const lyric = lyricWidth(b.lyric) / 2;
      const half = (b.kind === 'dash' ? DASH_W : DIGIT_W) / 2;
      const acc = b.accidental !== 'natural' ? ACCIDENTAL_W : 0;
      const last = b.restSlots?.at(-1) ?? b.dashSlots?.at(-1);
      return {
        left: b.cx - Math.max(acc + half, lyric),
        right: Math.max(b.cx + Math.max(half, lyric) + (b.dotted ? DOTTED_DOT_DX + DOT_R : 0), last ? last + half : 0),
      };
    });
    for (let i = 1; i < ink.length; i += 1) worst = Math.min(worst, ink[i].left - ink[i - 1].right);
  }
  return worst;
}

describe('每行小节数', () => {
  it('普通的 2/4 流行歌：A4 上每种字号都至少 4 小节，小字号 8 小节（回归：最小字号每行只有 2 小节）', () => {
    const meta = { timeSig: { num: 2, den: 4 } };
    for (const fontSize of [18, 22, 26, 30, 34, 38]) {
      const l = lay(pop(), { ...meta, fontSize });
      expect(new Set(lines(l))).toEqual(new Set([fontSize <= 22 ? 8 : 4]));
      expect(clearance(l)).toBeGreaterThanOrEqual(-1e-6);
    }
  });

  it('一个密集小节只挤自己那一行，别的行一点不变', () => {
    const bars = Array.from({ length: 32 }, plain);
    const normal = lay(bars, { barsPerLine: 4 });
    bars[9] = dense();
    const l = lay(bars, { barsPerLine: 4 });
    expect(lines(l)).toEqual(lines(normal));
    l.systems.forEach((s, i) => {
      const widths = s.barSlots.map((b) => b.width);
      if (i === 2) expect(widths[1]).toBeGreaterThan(widths[0]);
      else expect(widths).toEqual(normal.systems[i].barSlots.map((b) => b.width));
      expect(s.width).toBeCloseTo(normal.systems[i].width, 6);
    });
    expect(clearance(l)).toBeGreaterThanOrEqual(-1e-6);
  });

  it('实在挤不下的一行对半拆开并铺满，后面的行仍从 4 小节乐句的开头起', () => {
    const bars = Array.from({ length: 32 }, plain);
    for (let i = 8; i < 12; i += 1) bars[i] = dense();
    const l = lay(bars, { barsPerLine: 4 });
    expect(lines(l)).toEqual([4, 4, 2, 2, 4, 4, 4, 4, 4]);
    expect(l.systems[2].width).toBeCloseTo(l.systems[0].width, 6);
    expect(l.systems[4].startBarIndex).toBe(12);
  });

  it('超拍的小节自己多占几拍，别的小节右侧不会空出那几拍', () => {
    const bars = Array.from({ length: 16 }, plain);
    const normal = lay(bars);
    bars[5] = makeBar([1, 2, 3, 4, 5, 6].map((d) => n(d, 4)));
    const l = lay(bars);
    const over = l.systems.flatMap((s) => s.barSlots).find((b) => b.barIndex === 5)!;
    expect(over.slotWidths).toHaveLength(6);
    expect(l.systems[0].barSlots[0].slotWidths).toHaveLength(normal.systems[0].barSlots[0].slotWidths.length);
  });

  it('固定的每行小节数：挤得下就照办', () => {
    const bars = Array.from({ length: 16 }, () => makeBar(Array.from({ length: 8 }, () => n(1, 8, { lyric: '爱' }))));
    expect(new Set(lines(lay(bars, { fontSize: 18, barsPerLine: 5 })))).toEqual(new Set([5, 1]));
  });

  it('任何页面与字号下都不相撞、不越出行宽', () => {
    const songs = [pop(), Array.from({ length: 9 }, (_, i) => (i % 3 ? plain() : dense()))];
    for (const bars of songs) {
      for (const page of [A4, { ...A4, landscape: true }, defaultPage()]) {
        for (const fontSize of [18, 30, 48]) {
          const l = lay(bars, { page, fontSize });
          expect(clearance(l)).toBeGreaterThanOrEqual(-1e-6);
          for (const s of l.systems) expect(l.marginLeft + s.width).toBeLessThanOrEqual(l.width + 1e-6);
          expect(l.systems.flatMap((s) => s.barSlots.map((b) => b.barIndex))).toEqual(bars.map((_, i) => i));
        }
      }
    }
  });
});

describe('distribute', () => {
  it('宽裕时按比例分；分不到下限的取下限，剩下的其余各项再分', () => {
    expect(distribute([1, 1], [1, 3], 8)).toEqual([2, 6]);
    expect(distribute([5, 1, 1], [1, 1, 1], 9)).toEqual([5, 2, 2]);
    // 给了第一项下限之后，第二项也跟着不够
    expect(distribute([6, 3, 0], [1, 1, 1], 10)).toEqual([6, 3, 1]);
  });

  it('连下限都凑不齐时返回下限', () => {
    expect(distribute([4, 4], [1, 1], 5)).toEqual([4, 4]);
  });

  it('权重为 0 / 空列表不产生 NaN', () => {
    expect(distribute([], [], 10)).toEqual([]);
    expect(distribute([0, 2], [0, 0], 10)).toEqual([0, 2]);
  });
});

describe('小节号', () => {
  it('不与小节首音的高音点相叠', () => {
    const l = lay(Array.from({ length: 4 }, () => makeBar([1, 2, 3, 4].map((d) => n(d, 4, { octave: 2 })))), {
      showBarNumbers: true,
    });
    const s = l.systems[0];
    const dotTop = s.centerY - s.blocks[0].topExtent;
    // 小节号画在 y = 12、字号 12（render.ts）
    expect(dotTop).toBeGreaterThanOrEqual(18);
    expect(s.blocks[0].topExtent).toBeGreaterThan(CAP_HEIGHT / 2);
  });
});
