// @vitest-environment happy-dom
/**
 * 「导入 MusicXML」对话框：控制项挂在 DOM 里、换声部重填歌词段与调、
 * 预览随选项刷新、导入时丢掉的内容逐条列出、确认后交出谱面。
 */
import { describe, expect, it } from 'vitest';
import { formatTonic } from '../src/core/constants';
import { isNote, type Score } from '../src/core/model';
import { openMusicXmlDialog } from '../src/ui/musicxmlDialog';

const q = (step: string, octave: number, extra = ''): string =>
  `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration>` +
  `<voice>1</voice><type>quarter</type>${extra}</note>`;
const lyric = (num: number, text: string): string => `<lyric number="${num}"><text>${text}</text></lyric>`;

const part = (id: string, fifths: number, body: string): string =>
  `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions>` +
  `<key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>` +
  `${body}</measure></part>`;

const XML =
  '<score-partwise><work><work-title>测试曲</work-title></work><part-list>' +
  '<score-part id="P1"><part-name>Piano</part-name></score-part>' +
  '<score-part id="P2"><part-name>Voice</part-name></score-part></part-list>' +
  part('P1', 2, q('D', 5) + q('E', 5) + q('C', 5) + q('E', 5, '<chord/>')) +
  part(
    'P2',
    -1,
    q('F', 4, lyric(1, '一') + lyric(2, '甲')) + q('G', 4, lyric(1, '二') + lyric(2, '乙')) + q('A', 4) + q('F', 4),
  ) +
  '</score-partwise>';

function open(onDone: (s: Score) => void = () => {}): HTMLElement {
  document.body.innerHTML = '';
  const layer = document.createElement('div');
  layer.hidden = true;
  document.body.appendChild(layer);
  openMusicXmlDialog(layer, XML, 'file', onDone);
  return layer;
}

function control(root: HTMLElement, label: string): HTMLSelectElement | HTMLInputElement {
  for (const wrap of Array.from(root.querySelectorAll('label.field'))) {
    if (wrap.querySelector('span')?.textContent === label) {
      return wrap.querySelector('select, input') as HTMLSelectElement | HTMLInputElement;
    }
  }
  throw new Error(`找不到字段：${label}`);
}

function pick(el: HTMLSelectElement | HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('导入 MusicXML 对话框', () => {
  it('控制项都在对话框里，默认推荐有歌词的声部、标题取乐谱标题', () => {
    const layer = open();
    for (const label of ['声部', '歌词', '调 (1=)', '速度 BPM', '标题']) expect(control(layer, label)).toBeTruthy();
    expect(control(layer, '声部').value).toBe('P2');
    expect(control(layer, '标题').value).toBe('测试曲');
    const verses = Array.from((control(layer, '歌词') as HTMLSelectElement).options).map((o) => o.textContent);
    expect(verses).toEqual(['第 1 段（2 个音节）', '第 2 段（2 个音节）', '不导入歌词']);
    expect((control(layer, '调 (1=)') as HTMLSelectElement).options[0].textContent).toBe('按乐谱调号（1=F）');
    expect(layer.querySelector('.dialog-preview svg')?.childNodes.length).toBeGreaterThan(0);
    expect(layer.querySelector('.dialog-preview-note')?.textContent).toContain('歌词 2 个音节');
  });

  it('换声部：歌词下拉禁用、调号跟着换、和弦提示出现', () => {
    const layer = open();
    pick(control(layer, '声部'), 'P1');
    expect(control(layer, '歌词').disabled).toBe(true);
    expect((control(layer, '调 (1=)') as HTMLSelectElement).options[0].textContent).toBe('按乐谱调号（1=D）');
    const warnings = Array.from(layer.querySelectorAll('.dialog-warnings li')).map((li) => li.textContent);
    expect(warnings.some((w) => w?.includes('和弦'))).toBe(true);
  });

  it('确认导入：交出按选项构建的谱面并关闭对话框', () => {
    let result: Score | null = null;
    const layer = open((s) => {
      result = s;
    });
    pick(control(layer, '歌词'), '2');
    pick(control(layer, '调 (1=)'), 'C');
    const confirm = Array.from(layer.querySelectorAll('button')).find((b) => b.textContent === '导入到乐谱');
    confirm?.click();
    expect(result).not.toBeNull();
    const score = result as unknown as Score;
    expect(formatTonic(score.meta.tonic)).toBe('C');
    const ns = score.bars.flatMap((b) => b.events.filter(isNote));
    expect(ns.map((n) => n.lyric)).toEqual(['甲', '乙', '', '']);
    expect(ns[0].degree).toBe(4);
    expect(layer.querySelector('.dialog')).toBeNull();
  });

  it('不是 MusicXML 时不开对话框', () => {
    document.body.innerHTML = '';
    const layer = document.createElement('div');
    layer.hidden = true;
    document.body.appendChild(layer);
    openMusicXmlDialog(layer, '<html/>', 'x', () => {});
    expect(layer.querySelector('.dialog')).toBeNull();
  });
});
