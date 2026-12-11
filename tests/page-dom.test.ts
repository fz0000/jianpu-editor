// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { ScoreStore } from '../src/core/document';
import { scaledSize } from '../src/core/layout';
import { makeBar, makeNote, makeScore } from '../src/core/model';
import { defaultPage, type PageSetup } from '../src/core/page';
import { scoreToSvgString } from '../src/core/render';
import { MetaPanel } from '../src/ui/metaPanel';
import { ScoreView } from '../src/ui/scoreView';
import { resolveZoom, stepZoom, ZoomControl, type Zoom } from '../src/ui/zoom';

const A4: PageSetup = { size: 'A4', landscape: false, marginMm: 15 };

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

function mount(page: PageSetup) {
  const bars = Array.from({ length: 120 }, () => makeBar(Array.from({ length: 4 }, () => makeNote(1, 4))));
  const store = new ScoreStore(makeScore({ title: '测试', barsPerLine: 4, page }, bars));
  const container = document.createElement('div');
  document.body.appendChild(container);
  const view = new ScoreView(container, store);
  view.render();
  const svgs = () => Array.from(view.getRoot().querySelectorAll<SVGSVGElement>('svg.jp-score'));
  return { store, container, view, svgs };
}

describe('ScoreView：每页一个 SVG', () => {
  it('所有记号都画出来，每个记号只画一次', () => {
    const { store, view, svgs } = mount(A4);
    expect(svgs().length).toBeGreaterThan(1);
    const ids = Array.from(view.getRoot().querySelectorAll('.jp-block')).map((el) => el.getAttribute('data-event-id'));
    expect(ids).toEqual(store.getScore().bars.flatMap((b) => b.events.map((e) => e.id)));
  });

  it('页眉只在第一页，页码每页都有', () => {
    const { svgs } = mount(A4);
    expect(svgs().map((s) => s.querySelectorAll('.jp-header').length)).toEqual(svgs().map((_, i) => (i ? 0 : 1)));
    expect(svgs().map((s) => s.querySelector('.jp-page-number')?.textContent)).toEqual(
      svgs().map((_, i) => `${i + 1} / ${svgs().length}`),
    );
  });

  it('光标高亮与光标符能落在后面的页上', () => {
    const { store, view, svgs } = mount(A4);
    const last = svgs().length - 1;
    store.setCursor({ barIndex: 119, eventIndex: 0 });
    view.render();
    expect(svgs().map((s) => s.querySelectorAll('.is-cursor').length)).toEqual(svgs().map((_, i) => (i === last ? 1 : 0)));

    store.setCursor({ barIndex: 119, eventIndex: 4 });
    view.render();
    // 光标符挂在带左边距平移的谱行组里，不然会向左错开一个边距
    const caret = svgs()[last].querySelector('.jp-caret');
    expect(caret?.parentElement?.getAttribute('class')).toBe('jp-system');
    expect(view.getRoot().querySelectorAll('.jp-caret')).toHaveLength(1);
  });

  it('切回连续视图：只剩一个 SVG，is-paged 撤掉', () => {
    const { store, container, view, svgs } = mount(A4);
    expect(container.classList.contains('is-paged')).toBe(true);
    store.setMeta({ page: defaultPage() });
    view.render();
    expect(svgs()).toHaveLength(1);
    expect(container.classList.contains('is-paged')).toBe(false);
    expect(svgs()[0].querySelector('.jp-page-number')).toBeNull();
  });
});

describe('打印', () => {
  it('连续视图打印时换成 A4 分页、不印光标，印完恢复', () => {
    const { view, svgs } = mount(defaultPage());
    expect(svgs()).toHaveLength(1);

    view.beginPrint();
    expect(svgs().length).toBeGreaterThan(1);
    expect(view.getRoot().querySelectorAll('.is-cursor, .is-playing, .jp-caret')).toHaveLength(0);
    expect(document.getElementById('print-page-rule')?.textContent).toContain('210mm 297mm');
    expect(view.getRoot().style.getPropertyValue('--page-h')).toBe('297mm');

    view.endPrint();
    expect(svgs()).toHaveLength(1);
    expect(view.getRoot().querySelectorAll('.is-cursor')).toHaveLength(1);
  });

  it('打印期间播放走到下一个音，也不会把高亮印上去', () => {
    const { store, view } = mount(A4);
    view.beginPrint();
    view.setPlaying(store.getScore().bars[0].events[1].id);
    expect(view.getRoot().querySelectorAll('.is-playing')).toHaveLength(0);
  });
});

describe('导出长图', () => {
  it('页面视图导出的 SVG 是一张完整长图，没有页码', () => {
    const { store, view } = mount(A4);
    const text = scoreToSvgString(store.getScore(), view.exportLayout());
    expect(text.match(/class="jp-system"/g)).toHaveLength(30);
    expect(text).not.toContain('"jp-page-number"');
  });
});

describe('缩放', () => {
  it('只改 SVG 的显示尺寸，不改版式', () => {
    const { view, svgs } = mount(A4);
    const size = scaledSize({ ...view.exportLayout(), height: 1 });
    const before = svgs().map((s) => s.innerHTML);
    view.setZoom(1.5);
    expect(svgs().map((s) => s.innerHTML)).toEqual(before);
    for (const s of svgs()) expect(Number(s.getAttribute('width'))).toBe(Math.round(size.width * 1.5));
    // 重新渲染（编辑一下）后缩放还在
    view.render();
    expect(Number(svgs()[0].getAttribute('width'))).toBe(Math.round(size.width * 1.5));
  });

  it('适合宽度 / 默认值 / 逐档步进', () => {
    expect(resolveZoom('fit', 1200, 800)).toBe(1.5);
    expect(resolveZoom(null, 1200, 800)).toBe(1); // 默认 100%，不主动放大
    expect(resolveZoom(null, 600, 800)).toBe(0.75); // 窗口比纸窄才缩
    expect(resolveZoom(99, 600, 800)).toBe(2.5);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1.37, -1)).toBe(1.25);
    expect(stepZoom(0.5, -1)).toBe(0.5);
  });

  it('控件只在页面视图显示，端点禁用', () => {
    const root = document.createElement('span');
    const calls: Zoom[] = [];
    const control = new ZoomControl(root, (z) => calls.push(z));
    expect(root.hidden).toBe(true);

    control.update({ visible: true, factor: 2.5, zoom: 2.5 });
    const [out, label, into, fit] = Array.from(root.querySelectorAll('button'));
    expect(root.hidden).toBe(false);
    expect(label.textContent).toBe('250%');
    expect(into.disabled).toBe(true);
    out.click();
    label.click();
    fit.click();
    expect(calls).toEqual([2, 1, 'fit']);
  });
});

describe('侧栏「页面」', () => {
  function field<T extends HTMLElement>(root: HTMLElement, label: string): T {
    const wrap = Array.from(root.querySelectorAll('label.field')).find((w) => w.querySelector('span')?.textContent === label);
    return wrap!.querySelector<T>('select, input')!;
  }

  it('改纸张 / 方向 / 页边距写进 meta.page；连续视图下后两项禁用', () => {
    const store = new ScoreStore(makeScore({}, [makeBar([makeNote(1, 4)])]));
    const root = document.createElement('div');
    document.body.appendChild(root);
    const panel = new MetaPanel(root, store, { onImportText: () => {}, onNewScore: () => {} });
    panel.bind();
    panel.sync(store.getScore());

    const paper = field<HTMLSelectElement>(root, '纸张');
    const orientation = field<HTMLSelectElement>(root, '方向');
    const margin = field<HTMLInputElement>(root, '页边距（毫米）');
    const change = (el: HTMLSelectElement | HTMLInputElement, value: string): void => {
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      panel.sync(store.getScore());
    };
    expect(orientation.disabled && margin.disabled).toBe(true);

    change(paper, 'A4');
    expect(orientation.disabled || margin.disabled).toBe(false);
    change(orientation, 'landscape');
    change(margin, '20');
    expect(store.getScore().meta.page).toEqual({ size: 'A4', landscape: true, marginMm: 20 });

    change(margin, '');
    expect(store.getScore().meta.page.marginMm).toBe(20);
    expect(margin.value).toBe('20');
    change(margin, '900');
    expect(margin.value).toBe('40');
  });
});
