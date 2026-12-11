import type { ScoreStore } from '../core/document';
import { layoutScore, scaledSize, type LayoutResult } from '../core/layout';
import { BAR_PADDING } from '../core/metrics';
import type { BarBreak } from '../core/model';
import { pageRule, paperMm, printPage } from '../core/page';
import { renderScore, svgEl, SVG_NS } from '../core/render';
import { resolveZoom, type Zoom } from './zoom';

export interface ScoreViewCallbacks {
  /** 单击（非拖拽）某个记号：用于弹出微型编辑浮层 */
  onBlockClick(info: { barIndex: number; eventIndex: number; group: Element }): void;
}

export class ScoreView {
  /** 所有页的容器：事件与查找都挂在它上面，记号可以跨页点选 / 拖拽 */
  private readonly root: HTMLElement;
  /** 每页一个 SVG（连续视图只有一个）：浏览器不会在 SVG 内部分页，打印要靠它一页一张纸 */
  private readonly svgs: SVGSVGElement[] = [];
  private layout: LayoutResult | null = null;
  private playingId: string | null = null;
  private zoom: Zoom = null;
  private printing = false;
  private drag: { barIndex: number; eventIndex: number; id: string; x: number; y: number; moved: boolean } | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly store: ScoreStore,
    private readonly cb?: ScoreViewCallbacks,
  ) {
    // 页眉（标题 / 演唱 / 词曲作者 / 调号拍号速度）画在 SVG 里，与导出的 SVG / PNG / 打印同一份版式
    this.root = document.createElement('div');
    this.root.className = 'score-page';
    container.appendChild(this.root);

    this.bindEvents();
  }

  getRoot(): HTMLElement {
    return this.root;
  }

  private availableWidth(): number {
    return Math.max(320, this.container.clientWidth - 48);
  }

  render(): void {
    const score = this.store.getScore();
    // 打印永远分页：连续视图的一张长图交给浏览器，会被拦腰切在谱行中间
    const page = this.printing ? printPage(score.meta.page) : score.meta.page;
    const layout = layoutScore(score, this.availableWidth(), { page });
    this.layout = layout;

    while (this.svgs.length > layout.pages.length) this.svgs.pop()?.remove();
    while (this.svgs.length < layout.pages.length) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      this.svgs.push(svg);
      this.root.appendChild(svg);
    }
    layout.pages.forEach((p, i) => renderScore(this.svgs[i], layout, p));
    if (!this.printing) this.drawBreakMarks(layout);

    this.container.classList.toggle('is-paged', layout.paged);
    const mm = paperMm(page);
    if (mm) {
      // 打印样式按毫米定每页的大小（styles.css 的 @media print），屏幕缩放不带到纸上
      this.root.style.setProperty('--page-w', `${mm.width}mm`);
      this.root.style.setProperty('--page-h', `${mm.height}mm`);
    }
    this.applyZoom();
    this.applyHighlights();
  }

  /** 窗口尺寸变了：连续视图要重新换行；页面视图的版式与窗口无关，只需重算「适合宽度」 */
  resize(): void {
    if (this.layout?.paged) this.applyZoom();
    else this.render();
  }

  // ---------- 页面视图：缩放与打印 ----------

  setZoom(zoom: Zoom): void {
    this.zoom = zoom;
    this.applyZoom();
  }

  /** 当前显示状态（状态栏的缩放控件用） */
  viewState(): { paged: boolean; pageCount: number; factor: number; zoom: Zoom } {
    return {
      paged: this.layout?.paged ?? false,
      pageCount: this.layout?.pages.length ?? 1,
      factor: this.zoomFactor(),
      zoom: this.zoom,
    };
  }

  private zoomFactor(): number {
    if (!this.layout?.paged) return 1;
    return resolveZoom(this.zoom, this.availableWidth(), scaledSize(this.layout).width);
  }

  private applyZoom(): void {
    if (!this.layout?.paged) return;
    const size = scaledSize(this.layout);
    const factor = this.zoomFactor();
    for (const svg of this.svgs) {
      svg.setAttribute('width', String(Math.round(size.width * factor)));
      svg.setAttribute('height', String(Math.round(size.height * factor)));
    }
  }

  /** 打印前：换成分页版式、去掉光标 / 播放高亮，并告诉浏览器用多大的纸 */
  beginPrint(): void {
    this.printing = true;
    this.printStyle().textContent = pageRule(this.store.getScore().meta.page);
    this.render();
  }

  endPrint(): void {
    this.printing = false;
    this.render();
  }

  /** @page 的尺寸不能用 CSS 变量，只能按当前纸张现写一条规则 */
  private printStyle(): HTMLStyleElement {
    const id = 'print-page-rule';
    const existing = document.getElementById(id);
    if (existing instanceof HTMLStyleElement) return existing;
    const style = document.createElement('style');
    style.id = id;
    document.head.appendChild(style);
    return style;
  }

  /** 导出 PNG / SVG 用的版式：一张长图，换行与屏幕上一致（页面视图按纸宽换行，但不分页） */
  exportLayout(): LayoutResult {
    return layoutScore(this.store.getScore(), this.availableWidth(), { continuous: true });
  }

  setPlaying(eventId: string | null): void {
    if (this.playingId === eventId) return;
    this.playingId = eventId;
    this.applyHighlights();
  }

  private applyHighlights(): void {
    this.root.querySelectorAll('.is-cursor').forEach((el) => el.classList.remove('is-cursor'));
    this.root.querySelectorAll('.is-playing').forEach((el) => el.classList.remove('is-playing'));
    this.root.querySelectorAll('.jp-caret').forEach((el) => el.remove());

    // 纸上不印光标与播放位置
    if (this.printing) return;

    const cursor = this.store.cursor;
    const bar = this.store.getScore().bars[cursor.barIndex];
    if (!bar) return;

    if (cursor.eventIndex < bar.events.length) {
      const group = findBlock(this.root, bar.events[cursor.eventIndex].id);
      group?.classList.add('is-cursor');
    } else {
      this.drawCaret(cursor.barIndex);
    }

    if (this.playingId) {
      const group = findBlock(this.root, this.playingId);
      group?.classList.add('is-playing');
      this.followElement(group);
    }
  }

  /**
   * 把光标所在记号滚进可视区：「停止」把高亮送回全曲开头时，停在第 100 小节的视图
   * 得跟着回去——否则「回到开头」在长谱面上根本看不见。
   */
  revealCursor(): void {
    const { barIndex, eventIndex } = this.store.cursor;
    const bar = this.store.getScore().bars[barIndex];
    if (!bar) return;
    const ev = bar.events[eventIndex];
    if (ev) {
      this.followElement(findBlock(this.root, ev.id));
      return;
    }
    // 光标在小节末尾的空槽（画的是光标符）：滚到那一小节所在处，小节命中区一定在版式里
    this.followElement(this.root.querySelector(`rect.jp-bar-hit[data-bar="${barIndex}"]`));
  }

  /** 播放时自动滚动跟随当前音符（文档第六章） */
  private followElement(group: Element | null): void {
    if (!group) return;
    const box = this.container.getBoundingClientRect();
    const rect = group.getBoundingClientRect();
    const marginY = Math.min(60, box.height * 0.25);
    if (rect.top < box.top + marginY || rect.bottom > box.bottom - marginY) {
      const target = rect.top - box.top - this.container.clientHeight * 0.35;
      this.container.scrollTop += target;
    }
    if (rect.left < box.left + 12 || rect.right > box.right - 12) {
      this.container.scrollLeft += rect.left - box.left - 80;
    }
  }

  /**
   * 手动换行 / 换页的标记：画在那一行左侧的页边距里，点一下取消。
   * 只在编辑器里看得见——放在这里而不是 render.ts，打印与导出的图里就不会有。
   */
  private drawBreakMarks(layout: LayoutResult): void {
    for (const system of layout.systems) {
      if (!system.breakBefore) continue;
      const page = system.breakBefore === 'page';
      const mark = svgEl('g', {
        class: 'jp-break',
        'data-bar': system.startBarIndex,
        'data-break': system.breakBefore,
        // 页边距调得很窄时往里收，免得被页边裁掉
        transform: `translate(${-Math.min(16, layout.marginLeft - 2)}, ${system.centerY})`,
      });
      const title = svgEl('title');
      title.textContent = `手动${page ? '换页' : '换行'}（点击取消）`;
      mark.append(
        title,
        svgEl('rect', { class: 'jp-break-hit', x: -3, y: -12, width: 16, height: 24 }),
        // 换行 = 回车箭头，换页 = 折角的纸
        svgEl('path', { d: page ? 'M0 -7 H6 L10 -3 V7 H0 Z M6 -7 V-3 H10' : 'M10 -6 V2 H0 M4 -2 L0 2 L4 6' }),
      );
      this.root.querySelector(`g.jp-system[data-system="${system.index}"]`)?.appendChild(mark);
    }
  }

  private drawCaret(barIndex: number): void {
    if (!this.layout) return;
    for (const system of this.layout.systems) {
      const slot = system.barSlots.find((s) => s.barIndex === barIndex);
      if (!slot) continue;
      const blocks = system.blocks.filter((b) => b.barIndex === barIndex);
      // 紧跟最后一个记号，但不越过本小节的右内边距（末记号的盒一直铺到小节线）
      const last = blocks[blocks.length - 1];
      const x = last
        ? Math.min(last.x + last.width + 4, slot.x + slot.width - BAR_PADDING - 3)
        : slot.x + BAR_PADDING;
      const caret = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      caret.setAttribute('class', 'jp-caret');
      caret.setAttribute('x', String(x));
      caret.setAttribute('y', String(system.centerY - 16));
      caret.setAttribute('width', '3');
      caret.setAttribute('height', '32');
      // x 是谱行内坐标，要挂进带左边距平移的谱行组里
      this.root.querySelector(`g.jp-system[data-system="${system.index}"]`)?.appendChild(caret);
      return;
    }
  }

  private selectBarEnd(barIndex: number): void {
    const bar = this.store.getScore().bars[barIndex];
    if (!bar) return;
    this.store.setCursor({ barIndex, eventIndex: bar.events.length });
  }

  private bindEvents(): void {
    this.root.addEventListener('pointerdown', (event) => {
      const mark = event.target instanceof Element ? event.target.closest('g.jp-break') : null;
      if (mark) {
        this.store.toggleBreak(Number(mark.getAttribute('data-bar')), mark.getAttribute('data-break') as BarBreak);
        return;
      }
      const group = blockFromEvent(event.target);
      if (!group) {
        const barHit = event.target instanceof Element ? event.target.closest('rect.jp-bar-hit') : null;
        if (barHit) this.selectBarEnd(Number(barHit.getAttribute('data-bar')));
        return;
      }
      const barIndex = Number(group.getAttribute('data-bar'));
      const eventIndex = Number(group.getAttribute('data-index'));
      const id = group.getAttribute('data-event-id');
      if (!id || Number.isNaN(barIndex) || Number.isNaN(eventIndex)) return;
      this.store.setCursorToEvent(id);
      this.drag = { barIndex, eventIndex, id, x: event.clientX, y: event.clientY, moved: false };
      this.root.setPointerCapture?.(event.pointerId);
    });

    this.root.addEventListener('pointermove', (event) => {
      if (!this.drag) return;
      const dx = event.clientX - this.drag.x;
      const dy = event.clientY - this.drag.y;
      if (!this.drag.moved && Math.hypot(dx, dy) < 7) return;
      this.drag.moved = true;
      this.root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      const target = targetBlock(event.clientX, event.clientY);
      target?.classList.add('is-drop-target');
    });

    const finish = (event: PointerEvent): void => {
      const drag = this.drag;
      this.drag = null;
      this.root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      if (!drag) return;

      if (!drag.moved) {
        const group = findBlock(this.root, drag.id);
        if (group) this.cb?.onBlockClick({ barIndex: drag.barIndex, eventIndex: drag.eventIndex, group });
        return;
      }

      const target = targetBlock(event.clientX, event.clientY);
      if (!target) return;
      const toBar = Number(target.getAttribute('data-bar'));
      const toIndex = Number(target.getAttribute('data-index'));
      if (Number.isNaN(toBar) || Number.isNaN(toIndex)) return;
      if (toBar === drag.barIndex && toIndex === drag.eventIndex) return;
      this.store.moveEvent(drag.barIndex, drag.eventIndex, toBar, toIndex);
    };

    this.root.addEventListener('pointerup', finish);
    this.root.addEventListener('pointercancel', () => {
      this.drag = null;
      this.root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    });
  }
}

function blockFromEvent(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest('g.jp-block');
}

function targetBlock(clientX: number, clientY: number): Element | null {
  return document.elementFromPoint(clientX, clientY)?.closest('g.jp-block') ?? null;
}

function findBlock(root: Element, eventId: string): Element | null {
  return root.querySelector(`g[data-event-id="${cssEscape(eventId)}"]`);
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape
    ? CSS.escape(value)
    : value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

