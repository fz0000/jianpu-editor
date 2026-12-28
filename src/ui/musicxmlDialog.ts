import { ALL_TONICS } from '../core/constants';
import { layoutScore } from '../core/layout';
import { makeScore, type Score } from '../core/model';
import { renderScore } from '../core/render';
import { countLyricNotes } from '../midi/import';
import {
  analyzeMusicXml,
  buildScoreFromMusicXml,
  parseMusicXml,
  type MusicXmlAnalysis,
  type MusicXmlImportOptions,
  type MusicXmlImportResult,
} from '../musicxml/import';
import type { XmlElement } from '../musicxml/xml';
import { dialogButton, fieldRow, makeNumberInput, makeSelect, makeTextInput, openDialog } from './dialog';
import { toast } from './toast';

/** 预览盒的左右内边距（styles.css 的 .dialog-preview: padding 10px × 2） */
const PREVIEW_PAD_X = 20;
/** 没有布局可量时（happy-dom 里 clientWidth 恒为 0）退回的排版宽度 */
const PREVIEW_FALLBACK_WIDTH = 720;
/** 「按乐谱调号」选项的值：空串 = 不覆盖 */
const TONIC_FROM_SCORE = '';
/** 「不导入歌词」选项的值 */
const NO_LYRICS = '__none__';
/** 「换行」下拉的两个值 */
const BREAKS_KEEP = 'keep';
const BREAKS_AUTO = 'auto';

/**
 * 「导入 MusicXML」对话框。比 MIDI 导入轻：MusicXML 已经分好小节、写明了时值，
 * 不需要量化网格 / 间隙处理，只选声部、歌词段、调，并列出导入时丢掉或改动的内容。
 */
export function openMusicXmlDialog(
  layer: HTMLElement,
  text: string,
  fileTitle: string,
  onDone: (score: Score) => void,
): void {
  let root: XmlElement;
  let analysis: MusicXmlAnalysis;
  try {
    root = parseMusicXml(text);
    analysis = analyzeMusicXml(root);
  } catch (error) {
    toast(error instanceof Error ? error.message : 'MusicXML 解析失败', 'error', 6000);
    return;
  }

  const dialog = openDialog(layer, '导入 MusicXML');

  const summary = document.createElement('p');
  summary.className = 'dialog-summary';
  summary.textContent =
    [
      analysis.title ? `《${analysis.title}》` : '',
      analysis.composer ? `${analysis.composer} 作曲` : '',
      `${analysis.timeSig.num}/${analysis.timeSig.den}`,
      `♩=${analysis.tempo}`,
      `${analysis.parts.length} 个声部`,
      analysis.minor ? '小调' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  dialog.body.appendChild(summary);

  const partSelect = makeSelect(
    analysis.parts.map((p) => ({
      value: p.id,
      label:
        `${p.name} — ${p.measureCount} 小节 · ${p.noteCount} 音` +
        (p.chordCount > 0 ? ` · 和弦` : '') +
        (p.verses.length > 0 ? ` · 歌词 ${p.verses.length} 段` : ''),
    })),
    analysis.suggestedPart,
  );
  const verseSelect = makeSelect([]);
  const tonicSelect = makeSelect([]);
  const breakSelect = makeSelect(
    [
      { value: BREAKS_AUTO, label: '自动换行' },
      { value: BREAKS_KEEP, label: `按乐谱的换行 / 换页（${analysis.breakCount} 处）` },
    ],
    analysis.keepBreaks ? BREAKS_KEEP : BREAKS_AUTO,
  );
  const titleInput = makeTextInput(analysis.title || fileTitle, '乐曲标题');
  const tempoInput = makeNumberInput(analysis.tempo, 20, 300);

  /** 换声部后重填歌词段与调的下拉（移调乐器的调号各不相同，歌词也只在某个声部里） */
  function syncPartControls(): void {
    const part = analysis.parts.find((p) => p.id === partSelect.value) ?? analysis.parts[0];
    const verseOptions = part.verses.map((v) => ({ value: v, label: `第 ${v} 段（${part.lyricCounts[v]} 个音节）` }));
    verseOptions.push({ value: NO_LYRICS, label: part.verses.length > 0 ? '不导入歌词' : '（此声部无歌词）' });
    replaceOptions(verseSelect, verseOptions, verseOptions[0].value);
    verseSelect.disabled = part.verses.length === 0;

    const keep = tonicSelect.value;
    replaceOptions(
      tonicSelect,
      [
        { value: TONIC_FROM_SCORE, label: `按乐谱调号（1=${part.tonic}）` },
        ...ALL_TONICS.map((value) => ({ value, label: value })),
      ],
      keep,
    );
  }

  const options = document.createElement('div');
  options.className = 'dialog-options';
  options.append(
    fieldRow('声部', partSelect),
    fieldRow('歌词', verseSelect),
    fieldRow('调 (1=)', tonicSelect),
    fieldRow('速度 BPM', tempoInput),
    fieldRow('标题', titleInput),
  );
  if (analysis.breakCount > 0) options.append(fieldRow('换行', breakSelect));
  dialog.body.appendChild(options);

  const previewLabel = document.createElement('div');
  previewLabel.className = 'dialog-preview-label';
  previewLabel.textContent = '预览（前 8 小节）';
  const previewBox = document.createElement('div');
  previewBox.className = 'dialog-preview';
  const previewSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  previewSvg.setAttribute('class', 'jp-score jp-score-preview');
  previewBox.appendChild(previewSvg);
  const previewNote = document.createElement('div');
  previewNote.className = 'dialog-preview-note';
  const warningList = document.createElement('ul');
  warningList.className = 'dialog-warnings';
  dialog.body.append(previewLabel, previewBox, previewNote, warningList);

  function currentOptions(): MusicXmlImportOptions {
    return {
      partId: partSelect.value,
      verse: verseSelect.disabled || verseSelect.value === NO_LYRICS ? null : verseSelect.value,
      tonic: tonicSelect.value || undefined,
      title: titleInput.value,
      breaks: breakSelect.value === BREAKS_KEEP,
      tempo: Math.max(20, Math.min(300, Math.round(Number(tempoInput.value) || analysis.tempo))),
    };
  }

  function build(): MusicXmlImportResult {
    return buildScoreFromMusicXml(root, currentOptions());
  }

  function previewWidth(): number {
    const inner = previewBox.clientWidth - PREVIEW_PAD_X;
    return inner >= 320 ? inner : PREVIEW_FALLBACK_WIDTH;
  }

  function refreshPreview(): void {
    try {
      const { score, warnings } = build();
      const preview = makeScore(score.meta, score.bars.slice(0, 8));
      renderScore(previewSvg, layoutScore(preview, previewWidth()));
      previewBox.scrollTop = 0;
      const lyricNotes = countLyricNotes(score.bars);
      previewNote.textContent =
        `共 ${score.bars.length} 小节 · ${countNotes(score)} 个音符` +
        (lyricNotes > 0 ? ` · 歌词 ${lyricNotes} 个音节` : '');
      warningList.replaceChildren(
        ...warnings.map((w) => {
          const li = document.createElement('li');
          li.textContent = w;
          return li;
        }),
      );
    } catch (error) {
      previewNote.textContent = error instanceof Error ? error.message : '预览失败';
      warningList.replaceChildren();
    }
  }

  partSelect.addEventListener('change', () => {
    syncPartControls();
    refreshPreview();
  });
  for (const control of [verseSelect, tonicSelect, tempoInput, titleInput, breakSelect]) {
    control.addEventListener('change', refreshPreview);
  }

  const cancel = dialogButton('取消', 'btn-ghost', dialog.close);
  const confirm = dialogButton('导入到乐谱', 'btn-primary', () => {
    try {
      const { score, warnings } = build();
      onDone(score);
      dialog.close();
      const lyricNotes = countLyricNotes(score.bars);
      toast(`已导入 ${score.bars.length} 小节` + (lyricNotes > 0 ? `，歌词 ${lyricNotes} 个音节` : ''));
      // 对话框里已逐条列出；关掉对话框后再提醒一次，免得用户没往下看
      if (warnings.length > 0) toast(`导入时有改动：${warnings.join('；')}`, 'warn', 8000);
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入失败', 'error', 6000);
    }
  });
  dialog.footer.append(cancel, confirm);

  syncPartControls();
  refreshPreview();
}

function replaceOptions(select: HTMLSelectElement, options: { value: string; label: string }[], value: string): void {
  select.replaceChildren(
    ...options.map((o) => {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      return opt;
    }),
  );
  select.value = options.some((o) => o.value === value) ? value : (options[0]?.value ?? '');
}

function countNotes(score: Score): number {
  let total = 0;
  for (const bar of score.bars) for (const ev of bar.events) if (ev.kind === 'note') total += 1;
  return total;
}
