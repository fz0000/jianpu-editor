// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScoreStore } from '../src/core/document';
import { layoutScore } from '../src/core/layout';
import { makeBar, makeNote, makeScore, type Score } from '../src/core/model';
import { type PageSetup } from '../src/core/page';
import { scoreToSvgString } from '../src/core/render';
import { scoreToMusicXml } from '../src/musicxml/export';
import { openMusicXmlDialog } from '../src/ui/musicxmlDialog';
import { ScoreView } from '../src/ui/scoreView';
import { dispatchEditKey, type EditKeyHandlers } from '../src/ui/shortcuts';

const A4: PageSetup = { size: 'A4', landscape: false, marginMm: 15 };

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

function song(): Score {
  const bars = Array.from({ length: 12 }, () => makeBar([1, 2, 3, 4].map(() => makeNote(1, 4))));
  bars[2].breakBefore = 'line';
  bars[6].breakBefore = 'page';
  return makeScore({ title: '测试', barsPerLine: 4, page: A4 }, bars);
}

function mount() {
  const store = new ScoreStore(song());
  const container = document.createElement('div');
  document.body.appendChild(container);
  const view = new ScoreView(container, store);
  view.render();
  const marks = () => Array.from(view.getRoot().querySelectorAll('.jp-break'));
  return { store, view, marks };
}

describe('断点标记', () => {
  it('每个手动断点一个标记，挂在它起头的那一行里', () => {
    const { marks } = mount();
    expect(marks().map((m) => [m.getAttribute('data-bar'), m.getAttribute('data-break')])).toEqual([
      ['2', 'line'],
      ['6', 'page'],
    ]);
    expect(marks().map((m) => m.parentElement?.getAttribute('data-system'))).toEqual(['1', '2']);
  });

  it('点标记取消断点，光标不动', () => {
    const { store, view, marks } = mount();
    marks()[1].dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(store.getScore().bars[6].breakBefore).toBeUndefined();
    expect(store.cursor).toEqual({ barIndex: 0, eventIndex: 0 });
    view.render();
    expect(marks()).toHaveLength(1);
  });

  it('不打印、不进导出的 SVG；印完恢复', () => {
    const { view, marks } = mount();
    view.beginPrint();
    expect(marks()).toHaveLength(0);
    view.endPrint();
    expect(marks()).toHaveLength(2);
    expect(scoreToSvgString(song(), layoutScore(song(), 900, { continuous: true }))).not.toContain('jp-break');
  });
});

describe('快捷键', () => {
  const press = (init: KeyboardEventInit) => {
    const h = { appendNote: vi.fn(), toggleBreak: vi.fn() };
    const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...init });
    const consumed = dispatchEditKey(event, h as unknown as EditKeyHandlers);
    return { ...h, consumed, prevented: event.defaultPrevented };
  };

  it('Shift+Enter 换行，Ctrl+Enter 换页，Enter 仍是追加音符', () => {
    expect(press({ shiftKey: true }).toggleBreak).toHaveBeenCalledWith('line');
    expect(press({ ctrlKey: true }).toggleBreak).toHaveBeenCalledWith('page');
    const plain = press({});
    expect(plain.appendNote).toHaveBeenCalledOnce();
    expect(plain.toggleBreak).not.toHaveBeenCalled();
    for (const init of [{ shiftKey: true }, { ctrlKey: true }]) {
      const r = press(init);
      expect(r.appendNote).not.toHaveBeenCalled();
      expect([r.consumed, r.prevented]).toEqual([true, true]);
    }
  });
});

describe('导入 MusicXML 对话框的「换行」', () => {
  function open(xml: string): { select: HTMLSelectElement | null; confirm: () => Score } {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    let done: Score | null = null;
    openMusicXmlDialog(layer, xml, 'file', (s) => (done = s));
    const field = Array.from(layer.querySelectorAll('label.field')).find(
      (f) => f.querySelector('span')?.textContent === '换行',
    );
    return {
      select: field?.querySelector('select') ?? null,
      confirm: () => {
        layer.querySelector<HTMLButtonElement>('.btn-primary')!.click();
        return done!;
      },
    };
  }
  const kept = (s: Score): number => s.bars.filter((b) => b.breakBefore).length;

  it('没有断点时不出现这一项', () => {
    const score = song();
    for (const b of score.bars) delete b.breakBefore;
    expect(open(scoreToMusicXml(score)).select).toBeNull();
  });

  it('本应用导出的默认保留，别的软件的默认自动换行，都可以改', () => {
    const own = scoreToMusicXml(song());
    const foreign = own.replace('jianpu-editor</software>', 'MuseScore</software>');
    expect(kept(open(own).confirm())).toBe(2);
    expect(kept(open(foreign).confirm())).toBe(0);
    const dialog = open(foreign);
    dialog.select!.value = 'keep';
    dialog.select!.dispatchEvent(new Event('change'));
    expect(kept(dialog.confirm())).toBe(2);
  });
});
