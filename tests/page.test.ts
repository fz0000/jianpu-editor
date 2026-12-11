import { describe, expect, it } from 'vitest';
import { ScoreStore } from '../src/core/document';
import { layoutScore, scaledSize, type LayoutResult } from '../src/core/layout';
import { SYSTEM_GAP } from '../src/core/metrics';
import { makeBar, makeNote, makeScore, type Duration, type Meta, type Score } from '../src/core/model';
import { MM_TO_PX, defaultPage, pageRule, paperMm, printPage, type PageSetup } from '../src/core/page';
import { deserializeScore, serializeScore } from '../src/io/json';

/** 页面视图：谱面排在纸上，换行 / 分页只取决于纸张（见 core/page.ts、core/layout.ts） */

const A4: PageSetup = { size: 'A4', landscape: false, marginMm: 15 };

function song(barCount: number, meta: Partial<Meta> = {}, duration: Duration = 4, lyric = ''): Score {
  const bars = Array.from({ length: barCount }, () =>
    makeBar(Array.from({ length: duration }, () => makeNote(1, duration, { lyric }))),
  );
  return makeScore({ title: '测试', page: A4, ...meta }, bars);
}

const perLine = (layout: LayoutResult): number => layout.systems[0].barSlots.length;

describe('换行只取决于纸张', () => {
  it('任何容器宽度排出的结果完全相同', () => {
    const score = song(60, {}, 8);
    const base = layoutScore(score, 900);
    for (const width of [320, 700, 1440, 2560]) expect(layoutScore(score, width)).toEqual(base);
  });

  it('一页的尺寸 = 纸张的实际尺寸，字号不影响纸张大小', () => {
    for (const fontSize of [18, 30, 48]) {
      const size = scaledSize(layoutScore(song(60, { fontSize }), 900));
      expect(size.width).toBe(Math.round(210 * MM_TO_PX));
      expect(size.height).toBe(Math.round(297 * MM_TO_PX));
    }
  });

  it('谱行与页眉都落在左右页边距之内', () => {
    for (const marginMm of [5, 15, 40]) {
      const layout = layoutScore(song(60, { page: { ...A4, marginMm } }, 8), 900);
      const margin = (marginMm * MM_TO_PX) / layout.scale;
      expect(layout.marginLeft).toBeCloseTo(margin, 6);
      for (const s of layout.systems) {
        expect(layout.marginLeft + s.width).toBeLessThanOrEqual(layout.width - margin + 1e-6);
      }
      expect(layout.header.items.find((i) => i.role === 'key')?.x).toBeCloseTo(margin, 6);
    }
  });

  it('横向 / Letter 按各自的纸宽换行', () => {
    const portrait = perLine(layoutScore(song(60, { page: A4, fontSize: 26 }, 8), 900));
    const landscape = perLine(layoutScore(song(60, { page: { ...A4, landscape: true }, fontSize: 26 }, 8), 900));
    expect(landscape).toBeGreaterThan(portrait);
    expect(paperMm({ ...A4, size: 'Letter', landscape: true })).toEqual({ width: 279.4, height: 215.9 });
  });
});

describe('每行小节数', () => {
  it('自动时向下取 4 的倍数；连续视图仍排满一行', () => {
    const seen = new Set<number>();
    for (const fontSize of [18, 22, 26, 30, 34, 38, 44, 48]) {
      const n = perLine(layoutScore(song(64, { fontSize }), 900));
      seen.add(n);
      expect(n >= 4 ? n % 4 : 0).toBe(0);
    }
    expect(seen.size).toBeGreaterThan(1);
    // A4 内容区约 680px：连续视图同样宽度排得下 9 小节，纸上取 8
    expect(perLine(layoutScore(song(64), 900))).toBe(8);
    expect(perLine(layoutScore(song(64, { page: defaultPage() }), 730))).toBe(9);
  });

  it('用户固定的每行小节数优先', () => {
    expect(perLine(layoutScore(song(64, { barsPerLine: 5 }), 900))).toBe(5);
  });

  it('一小节比纸还宽时缩小到放得下，而不是溢出纸外', () => {
    const score = song(4, { fontSize: 48, showLyrics: true }, 32, 'strength');
    const layout = layoutScore(score, 900);
    const margin = layout.marginLeft;
    expect(layout.scale).toBeLessThan(48 / 30);
    for (const s of layout.systems) expect(margin + s.width).toBeLessThanOrEqual(layout.width - margin + 1e-6);
    expect(scaledSize(layout).width).toBe(Math.round(210 * MM_TO_PX));
  });
});

describe('分页', () => {
  const layout = layoutScore(song(120, { barsPerLine: 4 }), 900);
  const margin = (15 * MM_TO_PX) / layout.scale;

  it('谱行不丢、不重、不乱序，也不越出上下页边距', () => {
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages.flatMap((p) => p.systems.map((s) => s.system.index))).toEqual(
      layout.systems.map((s) => s.index),
    );
    for (const p of layout.pages) {
      for (const { system, y } of p.systems) {
        expect(y).toBeGreaterThanOrEqual(margin - 1e-6);
        expect(y + system.height).toBeLessThanOrEqual(layout.height - margin + 1e-6);
      }
    }
  });

  it('每页都排满：下一页的第一行确实放不进上一页', () => {
    for (let i = 1; i < layout.pages.length; i += 1) {
      const last = layout.pages[i - 1].systems.at(-1)!;
      const next = layout.pages[i].systems[0];
      const y = last.y + last.system.height + SYSTEM_GAP;
      expect(y + next.system.height).toBeGreaterThan(layout.height - margin);
    }
  });

  it('页眉只在第一页；两页以上才有页码', () => {
    expect(layout.pages.map((p) => p.headerY !== null)).toEqual(layout.pages.map((_, i) => i === 0));
    expect(layout.pages.map((p) => p.pageNumber?.text)).toEqual(
      layout.pages.map((_, i) => `${i + 1} / ${layout.pages.length}`),
    );
    const single = layoutScore(song(4), 900);
    expect(single.pages).toHaveLength(1);
    expect(single.pages[0].pageNumber).toBeNull();
  });

  it('字号 / 页边距取到极限也能排完，每页至少一行', () => {
    for (const landscape of [false, true]) {
      const extreme = layoutScore(
        song(16, { fontSize: 48, page: { size: 'Letter', landscape, marginMm: 40 } }, 16, '爱'),
        900,
      );
      for (const p of extreme.pages) expect(p.systems.length).toBeGreaterThan(0);
      expect(extreme.pages.flatMap((p) => p.systems)).toHaveLength(extreme.systems.length);
    }
  });

  it('连续视图只有一页，没有页码', () => {
    const cont = layoutScore(song(120, { page: defaultPage() }), 900);
    expect(cont.paged).toBe(false);
    expect(cont.pages).toHaveLength(1);
    expect(cont.pages[0].systems).toHaveLength(cont.systems.length);
    expect(cont.pages[0].pageNumber).toBeNull();
  });

  it('长图（continuous）：换行与分页版式一致，但排在一页里', () => {
    const score = song(120, { barsPerLine: 4 });
    const long = layoutScore(score, 900, { continuous: true });
    expect(long.pages).toHaveLength(1);
    expect(long.width).toBe(layout.width);
    expect(long.systems.map((s) => s.barSlots.length)).toEqual(layout.systems.map((s) => s.barSlots.length));
    const last = long.pages[0].systems.at(-1)!;
    expect(long.height).toBeCloseTo(last.y + last.system.height + margin, 6);
  });
});

describe('打印', () => {
  it('连续视图按 A4 打；选了纸张就用那张纸', () => {
    expect(printPage(defaultPage()).size).toBe('A4');
    expect(printPage({ ...A4, size: 'Letter' }).size).toBe('Letter');
  });

  it('@page 用纸张尺寸且页边距为 0（边距已排进 SVG）', () => {
    expect(pageRule(defaultPage())).toBe('@page { size: 210mm 297mm; margin: 0; }');
    expect(pageRule({ ...A4, size: 'Letter', landscape: true })).toBe('@page { size: 279.4mm 215.9mm; margin: 0; }');
  });
});

describe('页面设置的保存', () => {
  it('随工程文件往返', () => {
    const page: PageSetup = { size: 'Letter', landscape: true, marginMm: 12 };
    expect(deserializeScore(serializeScore(song(1, { page }))).meta.page).toEqual(page);
  });

  it('旧文件没有该字段 / 字段损坏 -> 连续视图；页边距钳制', () => {
    const load = (page: unknown) => deserializeScore(JSON.stringify({ meta: { page }, bars: [] })).meta.page;
    expect(load(undefined)).toEqual(defaultPage());
    expect(load('A4')).toEqual(defaultPage());
    expect(load({ size: 'B52', marginMm: NaN })).toEqual(defaultPage());
    expect(load({ size: 'A4', marginMm: 900 }).marginMm).toBe(40);
  });

  it('可撤销', () => {
    const store = new ScoreStore(song(1, { page: defaultPage() }));
    store.setMeta({ page: A4 });
    store.undo();
    expect(store.getScore().meta.page.size).toBe('none');
    store.redo();
    expect(store.getScore().meta.page.size).toBe('A4');
  });

  it('导入 / 新建沿用当前页面设置，打开工程文件用文件里的', () => {
    const store = new ScoreStore(song(1));
    store.replaceScore(song(1, { page: defaultPage() }), 'import');
    expect(store.getScore().meta.page).toEqual(A4);
    store.replaceScore(song(1, { page: defaultPage() }), 'load');
    expect(store.getScore().meta.page.size).toBe('none');
  });
});
