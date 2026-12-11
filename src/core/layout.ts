import {
  barBeatLength,
  durationBeats,
  isNote,
  makeBar,
  noteBeats,
  restBeats,
  type Accidental,
  type Bar,
  type BarBreak,
  type BarlineKind,
  type Degree,
  type Duration,
  type NoteEvent,
  type Score,
  type ScoreEvent,
  type TimeSignature,
} from './model';
import { formatTonic } from './constants';
import { MM_TO_PX, paperMm, type PageSetup } from './page';
import {
  ACCIDENTAL_UP,
  ACCIDENTAL_W,
  ARC_LIFT,
  BARLINE_LYRIC_GAP,
  BARLINE_MIN_BELOW,
  BARLINE_TOP_ABOVE,
  BAR_NUMBER_CLEARANCE,
  BAR_PADDING,
  belowStack,
  CAP_HEIGHT,
  DASH_UNIT_W,
  DASH_W,
  DIGIT_W,
  DOTTED_DOT_W,
  DOT_GAP,
  DOT_OFFSET,
  DOT_R,
  fontScaleFor,
  HEADER_BASELINE_RATIO,
  HEADER_BLOCK_GAP,
  HEADER_BOTTOM_PAD,
  HEADER_LINE_GAP,
  HEADER_META_FONT_SIZE,
  HEADER_SIDE_GAP,
  HEADER_TOP_PAD,
  inkHalfRight,
  LEFT_MARGIN,
  LYRIC_FONT_SIZE,
  LYRIC_GAP,
  NOTE_GAP,
  lyricBaseline,
  lyricWidth,
  PAGE_NUMBER_FONT_SIZE,
  RIGHT_MARGIN,
  SCORE_BOTTOM_PAD,
  SUBTITLE_FONT_SIZE,
  SYSTEM_GAP,
  SYSTEM_TOP_PAD,
  textWidth,
  TITLE_FONT_SIZE,
  TITLE_LINE_GAP,
  TITLE_TRACKING,
  TRIPLET_UP,
  UNDERLINE_GAP,
  UNDERLINE_OFFSET,
} from './metrics';

export interface NoteBlock {
  eventId: string;
  barIndex: number;
  eventIndex: number;
  /**
   * 延长线（横线）根数：模型里二分/全音符只是一个事件，简谱却写作
   * 「数字 + 横线」，横线由排版层按拍数补出，渲染层据此落笔。
   */
  dashes: number;

  kind: 'note' | 'rest' | 'dash';
  /** 块左边缘（system 内坐标） */
  x: number;
  width: number;
  /** 数字（或延长线）中心 x */
  cx: number;
  /**
   * 二分 / 全休止符按「拆成若干四分休止符」排开后，每个「0」的中心 x
   * （其余记号为 undefined）。位置取自拍份网格，所以休止符与别处小节里的
   * 四分休止符落在同一横向位置，节拍网格处处对齐。
   */
  restSlots?: number[];
  /**
   * 长时值音符（二分 / 全音符）补出的每根延长线的中心 x（其余记号为 undefined）。
   * 位置取自拍份网格，与「落在同一拍上的普通音符」是同一记号位置
   * （拍份左边缘 + 半个数字宽），故横线与上下小节的音符竖向对齐。
   */
  dashSlots?: number[];
  /** 块所属拍份（0-based，同一小节内），用于下划线连接 */
  beatIndex: number;
  degree: Degree;
  octave: number;
  accidental: Accidental;
  duration: Duration;
  dotted: boolean;
  triplet: boolean;
  lyric: string;
  /**
   * 歌词基线（相对数字中心，用户单位）；无歌词时为 0。
   * 由 metrics.ts 的 lyricBaseline() 给出：音符带下划线 / 低音八度点时往下让位，
   * 渲染层直接用它落笔（render.ts），排版层用它撑行高（bottomExtent）。
   */
  lyricOffset: number;
  underlines: number;
  dotsAbove: number;
  dotsBelow: number;
  topExtent: number;
  bottomExtent: number;
}

export interface BarSlot {
  barIndex: number;
  x: number;
  /** 小节宽度：行内平分，只有放不下自己的密集小节才向同行的邻居借 */
  width: number;
  /** 各拍份的列宽：平常等宽，一拍里塞不下时那一拍加宽 */
  slotWidths: number[];
  /** 平均拍份宽度 = 小节内容宽 / 拍份数（定位请用 slotPosition） */
  slotWidth: number;
  /** 拍份坐标 → 内容内 x 的折线：拐点在每个拍份边界与每个记号起点，t 递增 */
  grid: { t: number; x: number }[];
  leftBarline: BarlineKind;
  rightBarline: BarlineKind;
}

/** 小节内拍份坐标 t（四分音符 = 1，可含小数）→ 相对小节内容左边缘的 x 偏移（拐点间线性插值） */
export function slotPosition(slot: Pick<BarSlot, 'grid'>, t: number): number {
  const { grid } = slot;
  for (let k = 1; k < grid.length; k += 1) {
    const a = grid[k - 1];
    const b = grid[k];
    if (t <= b.t + 1e-9) return a.x + ((t - a.t) / (b.t - a.t)) * (b.x - a.x);
  }
  return grid[grid.length - 1].x;
}

export interface Barline {
  x: number;
  kind: BarlineKind;
  /** 顶端 y（相对 system 顶部）：数字顶边之上 BARLINE_TOP_ABOVE */
  top: number;
  /** 底端 y：本行最深的下划线 / 低音八度点，且不伸进歌词带（见排版步骤 5） */
  bottom: number;
}

export interface Arc {
  kind: 'tie' | 'slur';
  x1: number;
  x2: number;
  /** 跨行断开的续接弧线：'both' 表示两端都续接（整段都在别的行里） */
  partial: 'none' | 'start' | 'end' | 'both';
  /** 弧线两端（或整组音符）的最高八度点数量，用于抬高弧线避免重叠 */
  clearance: number;
  /** 弧线覆盖的音符数：连音线恒为 2，圆滑线可以是 3 个以上 */
  noteCount: number;
}

/** 圆滑线覆盖的音符越多，弧线略微抬高，读起来是一条而不是一串短线 */
export function arcLift(arc: Arc): number {
  if (arc.kind !== 'slur' || arc.noteCount <= 2) return ARC_LIFT;
  return ARC_LIFT + Math.min(12, (arc.noteCount - 2) * 2.5);
}

export interface BarNumberLabel {
  barIndex: number;
  x: number;
}

export interface SystemLayout {
  index: number;
  startBarIndex: number;
  /** 本行由手动换行 / 换页起头（第一行恒为 undefined） */
  breakBefore?: BarBreak;
  barSlots: BarSlot[];
  blocks: NoteBlock[];
  barlines: Barline[];
  arcs: Arc[];
  barNumbers: BarNumberLabel[];
  topPad: number;
  bottomPad: number;
  height: number;
  width: number;
  /** system 内容中心线相对 system 顶部的偏移 */
  centerY: number;
}

/** 页眉一行文字的角色：渲染层据此落 class（jp-title / jp-subtitle / jp-singer / jp-key / jp-tempo / jp-credit） */
export type HeaderRole = 'title' | 'subtitle' | 'singer' | 'key' | 'tempo' | 'credit';

/** 页眉里的一段文字：坐标是整页坐标（含左边距），y 为基线 */
export interface HeaderText {
  role: HeaderRole;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  anchor: 'start' | 'middle' | 'end';
  /** 字距（渲染为 SVG letter-spacing），标题用 */
  tracking: number;
}

export interface HeaderLayout {
  items: HeaderText[];
  /** 页眉带总高（含顶部留白与到第一行谱表的间距） */
  height: number;
}

/** 一页：渲染层每页画一个 SVG。连续视图也是「一页」，只是高度不限 */
export interface PageLayout {
  index: number;
  /** 本页的谱行，y 为谱行顶边的页面坐标 */
  systems: { system: SystemLayout; y: number }[];
  /** 页眉带顶边的页面坐标；null = 本页没有页眉（只有第一页有） */
  headerY: number | null;
  /** 页码；连续视图与单页谱面不画 */
  pageNumber: { text: string; x: number; y: number; fontSize: number } | null;
}

export interface LayoutResult {
  systems: SystemLayout[];
  /** 页眉（标题 / 演唱 / 词曲作者 / 调号拍号速度）：画在第一页，第一行谱表排在它下方 */
  header: HeaderLayout;
  pages: PageLayout[];
  /** 谱行左边缘（谱面左边距）的页面坐标 */
  marginLeft: number;
  /** **一页**的宽 / 高：标准字号下的 SVG 用户单位（屏幕像素 = 本值 × scale，见 scaledSize） */
  width: number;
  height: number;
  /** 是否按纸张排版（true 时 width / height 就是纸张尺寸，或长图的纸宽） */
  paged: boolean;
  /** 缩放系数（meta.fontSize / FONT_SIZE，纸上排不下一小节时再缩）：渲染层按它整体放大谱面 */
  scale: number;
}

export interface LayoutOptions {
  /** 页面设置，默认取 meta.page；打印时传 printPage(meta.page)（连续视图也要落到纸上） */
  page?: PageSetup;
  /** 按纸宽换行但不分页：导出 PNG / SVG 长图用 */
  continuous?: boolean;
}

/**
 * 一页谱面在屏幕上的实际尺寸（CSS 像素）：排版尺寸（标准字号单位）× 字号系数。
 * SVG 的 viewBox 用 width/height（标准单位），width/height 属性用本结果，
 * 浏览器便整体缩放矢量内容——数字、线宽、八度点、歌词等比放大。
 */
export function scaledSize(layout: LayoutResult): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(layout.width * layout.scale)),
    height: Math.max(1, Math.round(layout.height * layout.scale)),
  };
}

/** 页眉一行的行高 */
function headerLineHeight(fontSize: number): number {
  return fontSize + HEADER_LINE_GAP;
}

/** 一行的基线 y：顶边 + 字号 × 比例（不量字体度量，CJK / 拉丁都按同一比例取） */
function headerBaseline(top: number, fontSize: number): number {
  return top + fontSize * HEADER_BASELINE_RATIO;
}

/** 一行的底部：基线 + 字号余量（降部） */
function headerBottom(baseline: number, fontSize: number): number {
  return baseline + fontSize * (1 - HEADER_BASELINE_RATIO);
}

/** 左右侧栏：整栏一起定位、整体下移 */
interface HeaderColumn {
  lines: { role: HeaderRole; text: string }[];
  /** 首行顶边 y（改它就整栏下移） */
  top: number;
  /** anchor 对应的 x：左栏 = 左边缘，右栏 = 右边缘 */
  x: number;
  anchor: 'start' | 'end';
  width: number;
}

/** 侧栏底部（最后一行的底部）；空栏退回顶边，不参与高度计算 */
function columnBottom(col: HeaderColumn): number {
  if (col.lines.length === 0) return col.top;
  const lastTop = col.top + (col.lines.length - 1) * headerLineHeight(HEADER_META_FONT_SIZE);
  return headerBottom(headerBaseline(lastTop, HEADER_META_FONT_SIZE), HEADER_META_FONT_SIZE);
}

/** 把侧栏逐行写进 items（行高固定为 HEADER_META_FONT_SIZE + HEADER_LINE_GAP） */
function pushColumn(items: HeaderText[], col: HeaderColumn): void {
  col.lines.forEach((line, i) => {
    const top = col.top + i * headerLineHeight(HEADER_META_FONT_SIZE);
    items.push({
      role: line.role,
      text: line.text,
      x: col.x,
      y: headerBaseline(top, HEADER_META_FONT_SIZE),
      fontSize: HEADER_META_FONT_SIZE,
      anchor: col.anchor,
      tracking: 0,
    });
  });
}

/**
 * 页眉排版（纯计算）：歌曲信息排在第一行谱表上方，版式取自印刷简谱歌本——
 *   第 1 行：标题（居中 + 宽字距），**独占一行**，左右两侧不放任何文字；
 *   第 2 行起（居中）：副标题 → 「演唱 ×××」；
 *   居中栏之下空出 HEADER_BLOCK_GAP 的「信息带」：左栏「1=bE 2/4」「♩=80」贴左边距，
 *   右栏「×× 作词」「×× 作曲」贴右边距，两栏同一水平带。
 * 调号 / 速度 / 词曲作者一律下移到居中栏之下，于是标题与演唱都不必跟小字抢同一行
 * （旧版把词曲作者压在标题基线、把调号速度压在演唱基线，整块页眉读起来很挤）。
 * 窄页下左右两栏彼此相撞时把右栏整栏下移到左栏之下，页眉带随之变高，
 * 谱表整体下移 —— 不裁剪、不重叠。
 */
export function layoutHeader(
  score: Score,
  pageWidth: number,
  margins: { left: number; right: number } = { left: LEFT_MARGIN, right: RIGHT_MARGIN },
): HeaderLayout {
  const meta = score.meta;
  const items: HeaderText[] = [];
  const cx = pageWidth / 2;

  // 1) 居中栏：标题独占一行 → 副标题 → 演唱
  let centerY = HEADER_TOP_PAD;

  const title = meta.title.trim();
  if (title) {
    // letter-spacing 在每个字符后都追加一份字距（含末尾），居中时补回半个字距
    items.push({
      role: 'title',
      text: title,
      x: cx + TITLE_TRACKING / 2,
      y: headerBaseline(centerY, TITLE_FONT_SIZE),
      fontSize: TITLE_FONT_SIZE,
      anchor: 'middle',
      tracking: TITLE_TRACKING,
    });
    centerY += TITLE_FONT_SIZE + TITLE_LINE_GAP;
  }

  const subtitle = meta.subtitle.trim();
  if (subtitle) {
    items.push({
      role: 'subtitle',
      text: subtitle,
      x: cx,
      y: headerBaseline(centerY, SUBTITLE_FONT_SIZE),
      fontSize: SUBTITLE_FONT_SIZE,
      anchor: 'middle',
      tracking: 0,
    });
    centerY += SUBTITLE_FONT_SIZE + HEADER_LINE_GAP;
  }

  const singer = meta.singer.trim();
  if (singer) {
    const text = `演唱  ${singer}`;
    items.push({
      role: 'singer',
      text,
      x: cx,
      y: headerBaseline(centerY, SUBTITLE_FONT_SIZE),
      fontSize: SUBTITLE_FONT_SIZE,
      anchor: 'middle',
      tracking: 0,
    });
    centerY += SUBTITLE_FONT_SIZE + HEADER_LINE_GAP;
  }
  const centerBottom = centerY;

  // 2) 信息带顶边：居中栏之下。没有任何居中内容时（只有调号拍号与速度）不额外留白，
  //    否则空谱面的页眉会凭空多出一段空白。
  const bandTop = centerBottom > HEADER_TOP_PAD ? centerBottom + HEADER_BLOCK_GAP : HEADER_TOP_PAD;

  // 3) 左栏：调号 + 拍号、速度
  const left: HeaderColumn = {
    lines: [
      { role: 'key', text: `1=${formatTonic(meta.tonic)} ${meta.timeSig.num}/${meta.timeSig.den}` },
      { role: 'tempo', text: `♩=${meta.tempo}` },
    ],
    top: bandTop,
    x: margins.left,
    anchor: 'start',
    width: 0,
  };
  left.width = left.lines.reduce((acc, l) => Math.max(acc, textWidth(l.text, HEADER_META_FONT_SIZE)), 0);

  // 4) 右栏：词曲作者（与信息带左栏同一水平带）
  const credits: { role: HeaderRole; text: string }[] = [];
  if (meta.lyricist.trim()) credits.push({ role: 'credit', text: `${meta.lyricist.trim()} 作词` });
  if (meta.composer.trim()) credits.push({ role: 'credit', text: `${meta.composer.trim()} 作曲` });
  const right: HeaderColumn = {
    lines: credits,
    top: bandTop,
    x: pageWidth - margins.right,
    anchor: 'end',
    width: credits.reduce((acc, l) => Math.max(acc, textWidth(l.text, HEADER_META_FONT_SIZE)), 0),
  };

  // 5) 冲突处理：窄页下右栏压到左栏时，右栏整栏下移到左栏之下，页眉带随之变高
  const rightLeft = right.x - right.width;
  const hitsLeft = right.lines.length > 0 && rightLeft < left.x + left.width + HEADER_SIDE_GAP;
  if (hitsLeft) {
    right.top = Math.max(bandTop, columnBottom(left) + HEADER_LINE_GAP);
  }

  pushColumn(items, left);
  pushColumn(items, right);

  const bottom = Math.max(centerBottom, columnBottom(left), columnBottom(right));
  return { items, height: bottom + HEADER_BOTTOM_PAD };
}

interface BlockInfo {
  system: number;
  block: NoteBlock;
}

/** 按文档顺序列出所有音符（休止符与延长线不打断圆滑线） */
interface NoteRef {
  id: string;
  barIndex: number;
  eventIndex: number;
  note: NoteEvent;
}

/** 记号自然宽度（glyph box），用于拍份列宽下限 */
function blockNaturalWidth(e: ScoreEvent, dashBeats: number, showLyrics: boolean): number {
  if (e.kind === 'dash') return DASH_W;
  if (e.kind === 'rest') {
    // 全休止符占满整小节、二分休止符占两拍：自然宽度须随时值放大，
    // 否则窄容器里整小节会被压到装不下休止符记号
    if (e.duration === 1) return DIGIT_W * 4;
    if (e.duration === 2) return DIGIT_W * 2;
    return DIGIT_W;
  }
  const dashes = dashCount(noteBeats(e), dashBeats);
  let w = DIGIT_W;
  // 满两拍的音符写作「数字 + 延长线」，附点的那半拍也由横线表达 → 不写附点
  if (e.dotted && dashes === 0) w += DOTTED_DOT_W;
  if (e.accidental !== 'natural') w += ACCIDENTAL_W;
  // 长时值音符写作「数字 + 延长线」：每根横线至少占一个拍份单位，
  // 否则紧凑网格下渲染层的横线区会塌陷成一小段
  w += dashes * DASH_UNIT_W;
  // 歌词音节居中落在数字中心（= 盒左边缘 + 升降号宽 + 半个数字宽）下方：
  // ① 音节的右半边要留在盒内；② 相邻音节的中心相距正好等于记号盒宽（两者中心都取
  // 各自盒子的同一偏移），所以盒宽还须 >= 整个音节宽，相邻音节才不会互相压字。
  // 只有「记号盒必须撑住记号」的场合才用到这两项（见 isStrictBox）；
  // 其余场合由 centerGap 的相邻记号中心距约束给出，短音符不必为歌词撑宽整张谱面。
  if (showLyrics && e.lyric) {
    const accExtra = e.accidental !== 'natural' ? ACCIDENTAL_W : 0;
    const lw = lyricWidth(e.lyric);
    w = Math.max(w, accExtra + DIGIT_W / 2 + lw / 2, lw);
  }
  return w;
}

/** 记号拍数（以四分音符 = 1 拍）；延长线继承前一个音符基础时值 */
function eventBeats(e: ScoreEvent, lastNote: NoteEvent | null): number {
  if (e.kind === 'note') return noteBeats(e);
  if (e.kind === 'rest') return restBeats(e);
  return lastNote ? durationBeats(lastNote.duration) : 1;
}

/** 小节内容占几个拍份（不足一拍的零头进位）；空小节为 0 */
function contentBeats(bar: Bar, beatSize: number): number {
  return Math.ceil(barBeatLength(bar) / beatSize - 1e-9);
}

/**
 * 全曲共用的拍份数 = 拍号拍数；所有小节都不满时取最长的那个（否则每小节右侧都空一截）。
 * 超拍的小节**不**算在内：它自己多开几列（见 measureBar），不能让整首歌陪着它空出那几拍。
 */
function sharedBeatCount(bars: Bar[], ts: TimeSignature): number {
  const full = Math.max(1, Math.round(ts.num));
  const longest = bars.reduce((acc, bar) => Math.max(acc, contentBeats(bar, 4 / ts.den)), 0);
  return longest > 0 ? Math.min(full, longest) : full;
}

interface BarPlan {
  /** 本小节的拍份数（列数）：一般等于全曲共用的拍份数，超拍的小节更多 */
  beatCount: number;
  /** 每记号起始拍份（拍份 = 拍号 denominator unit） */
  start: number[];
  /** 每记号拍份长度 */
  span: number[];
  /** 每记号所属拍份序号（0-based，同一小节内） */
  beat: number[];
  /** 每记号自然宽度（glyph box） */
  natural: number[];
  /** 每记号升降号占位：记号整体右移量（数字中心 = 盒左缘 + 本值 + 半个数字宽） */
  acc: number[];
  /** 每记号歌词音节宽度（不显示歌词时全为 0） */
  lyricW: number[];
  /** 该记号是否真写出附点（满两拍以上的音符把附点摊进延长线，不写附点） */
  dotted: boolean[];
  /** 记号本身的墨迹半宽（不含附点 / 升降号 / 歌词） */
  half: number[];
  /** 该记号的记号盒必须撑住记号本身，见 isStrictBox */
  strict: boolean[];
}

/** 把小节记号按拍份坐标：拍份边界 = 累计拍数 / 拍份大小 */
function planBar(
  bar: Bar,
  beatCount: number,
  beatSize: number,
  dashBeats: number,
  showLyrics: boolean,
): BarPlan {
  const start: number[] = [];
  const span: number[] = [];
  const beat: number[] = [];
  const natural: number[] = [];
  const acc: number[] = [];
  const lyricW: number[] = [];
  const dotted: boolean[] = [];
  const half: number[] = [];
  const strict: boolean[] = [];
  let cursor = 0;
  let lastNote: NoteEvent | null = null;
  const events = bar.events;
  events.forEach((e, i) => {
    const beats = eventBeats(e, lastNote) / beatSize;
    const len = beats > 0 ? beats : 0.25;
    const dashes = e.kind === 'note' ? dashCount(noteBeats(e), dashBeats) : 0;
    start.push(cursor);
    span.push(len);
    beat.push(Math.max(0, Math.min(beatCount - 1, Math.floor(cursor + 1e-9))));
    natural.push(blockNaturalWidth(e, dashBeats, showLyrics));
    acc.push(e.kind === 'note' && e.accidental !== 'natural' ? ACCIDENTAL_W : 0);
    lyricW.push(showLyrics && e.kind === 'note' ? lyricWidth(e.lyric) : 0);
    dotted.push(e.kind !== 'dash' && e.dotted && dashes === 0);
    half.push((e.kind === 'dash' ? DASH_W : DIGIT_W) / 2);
    strict.push(isStrictBox(e, dashes, i, events.length));
    cursor += len;
    if (e.kind === 'note') lastNote = e;
    else if (e.kind === 'rest') lastNote = null;
  });
  return { beatCount, start, span, beat, natural, acc, lyricW, dotted, half, strict };
}

/**
 * 记号盒「必须撑住记号」的场合（盒宽 >= 自然宽度）：
 * ① 小节末记号——盒宽不足会越出小节线（顺带保证跨小节的两个记号中心距 >= 一个数字宽 + 留白）；
 * ② 带延长线的长音与显式延长线——每根横线各占一拍（`dashSplitSlots` 落在拍份网格上）；
 * ③ 拆成若干「0」的二分 / 全休止符——每个「0」各占一拍（`restSplitSlots`）。
 * 其余记号只受「相邻记号墨迹不相撞」约束（见 centerGap），不必撑满自己那格。
 */
function isStrictBox(e: ScoreEvent, dashes: number, index: number, count: number): boolean {
  if (index === count - 1) return true;
  if (e.kind === 'dash' || dashes > 0) return true;
  return e.kind === 'rest' && !e.dotted && restSplitParts(e.duration) > 1;
}

/**
 * 相邻两个记号（plan 的第 i、i+1 个）的**拍份间距**下限，使两侧墨迹不相撞。
 *
 * 记号左对齐拍份，数字中心 = 盒左缘 + 升降号宽 + 半个数字宽，故
 * 中心距 = 拍份间距 + acc[i+1] - acc[i]。墨迹需求按中心算：
 *   中心距 >= 左记号右半墨迹 + 右记号左半墨迹，
 * 其中右记号的左半墨迹要算上升降号（它写在数字**左侧**，相对数字中心再往左 ACCIDENTAL_W），
 * 歌词音节居中落在数字下方（与升降号无关），取两者更长的一侧；
 * 再把「acc[i+1] - acc[i]」这一项从拍份间距里补回来（左边带升降号的记号整体右移，
 * 得为它的升降号腾出位置）。
 */
function centerGap(plan: BarPlan, i: number): number {
  const leftOfNext = Math.max(plan.acc[i + 1] + plan.half[i + 1], plan.lyricW[i + 1] / 2);
  const right = Math.max(plan.half[i], inkHalfRight(plan.lyricW[i], plan.dotted[i]));
  // 再留一条缝：相邻两个音节挨着会读成一个词，拍内的短音符挨着会读成一个多位数
  const sung = plan.lyricW[i] > 0 && plan.lyricW[i + 1] > 0;
  const air = sung ? LYRIC_GAP : plan.span[i] < 1 ? NOTE_GAP : 0;
  return right + leftOfNext + air + plan.acc[i] - plan.acc[i + 1];
}

/**
 * 把 total 按 weights 的比例分给各项，但每项不少于 mins：先按比例分，分不到下限的就给它下限，
 * 剩下的再按比例分给其余各项。total 连下限都凑不齐时原样返回下限（总和会超过 total）。
 * 排版的三层都用它：一行分给各小节 → 小节分给各拍 → 一拍分给各记号。
 */
export function distribute(mins: number[], weights: number[], total: number): number[] {
  const pinned = mins.map(() => false);
  for (;;) {
    let rest = total;
    let weight = 0;
    mins.forEach((min, i) => {
      if (pinned[i]) rest -= min;
      else weight += weights[i];
    });
    const unit = weight > 0 ? rest / weight : 0;
    let changed = false;
    mins.forEach((min, i) => {
      if (!pinned[i] && unit * weights[i] < min - 1e-9) {
        pinned[i] = true;
        changed = true;
      }
    });
    if (!changed) return mins.map((min, i) => (pinned[i] ? min : unit * weights[i]));
  }
}

/** 一个小节的宽度需求 */
interface BarMetrics {
  plan: BarPlan;
  /** 拐点的拍份坐标（递增，首 0 尾 beatCount）：每个拍份边界 + 每个记号起点 */
  points: number[];
  /** 相邻拐点之间的宽度下限（比 points 少一项） */
  needs: number[];
  /** 每个拍份的宽度下限 */
  colNeeds: number[];
  /** 放得下的最小宽度：各拍各取所需，再窄记号就相撞了 */
  min: number;
  /** 每拍等宽时的宽度：节拍网格不变形。有一拍特别密时它会比 min 大得多 */
  even: number;
}

/**
 * 量一个小节。相邻记号（及必须撑住的记号盒）的宽度需求，按时值摊到它跨过的拐点区间上；
 * 一拍的需求 = 拍内各区间**之和**。
 *
 * 旧模型取的是「需求 / 时值占比」的最大值，且全曲共用：一个带音节的十六分音符要 28 宽，
 * 除以 1/4 拍就成了 112，于是全曲每一拍都 112 宽——A4 上最小字号也只排得下两小节。
 */
function measureBar(plan: BarPlan): BarMetrics {
  const n = plan.start.length;
  const raw = [...plan.start];
  for (let j = 0; j <= plan.beatCount; j += 1) raw.push(j);
  const points = raw
    .filter((t) => t <= plan.beatCount + 1e-9)
    .sort((a, b) => a - b)
    .filter((t, k, all) => k === 0 || t - all[k - 1] > 1e-9);

  const needs = new Array<number>(points.length - 1).fill(0);
  for (let i = 0; i < n; i += 1) {
    const from = plan.start[i];
    const to = i + 1 < n ? plan.start[i + 1] : from + plan.span[i];
    const gap = i + 1 < n ? centerGap(plan, i) : 0;
    const need = Math.max(gap, plan.strict[i] ? plan.natural[i] : 0);
    needs.forEach((_, k) => {
      const dt = Math.min(points[k + 1], to) - Math.max(points[k], from);
      if (dt > 1e-9) needs[k] = Math.max(needs[k], (need * dt) / (to - from));
    });
  }

  const colNeeds = new Array<number>(plan.beatCount).fill(0);
  needs.forEach((need, k) => {
    colNeeds[columnAt(points[k], plan.beatCount)] += need;
  });
  const padding = BAR_PADDING * 2;
  return {
    plan,
    points,
    needs,
    colNeeds,
    min: padding + Math.max(DIGIT_W, colNeeds.reduce((sum, w) => sum + w, 0)),
    even: padding + plan.beatCount * Math.max(DIGIT_W, ...colNeeds),
  };
}

function columnAt(t: number, beatCount: number): number {
  return Math.max(0, Math.min(beatCount - 1, Math.floor(t + 1e-9)));
}

/** 把小节内容宽度分给各拍、再分给拍内各记号；宽裕时处处等比 = 节拍网格 */
function placeBar(m: BarMetrics, contentWidth: number): { slotWidths: number[]; grid: BarSlot['grid'] } {
  const { points, needs, colNeeds, plan } = m;
  const slotWidths = distribute(colNeeds, colNeeds.map(() => 1), contentWidth);
  const grid: BarSlot['grid'] = [{ t: points[0], x: 0 }];
  let x = 0;
  slotWidths.forEach((width, j) => {
    const ks = needs.flatMap((_, k) => (columnAt(points[k], plan.beatCount) === j ? [k] : []));
    const widths = distribute(
      ks.map((k) => needs[k]),
      ks.map((k) => points[k + 1] - points[k]),
      width,
    );
    ks.forEach((k, idx) => {
      x += widths[idx];
      grid.push({ t: points[k + 1], x });
    });
  });
  return { slotWidths, grid };
}

const sumOf = (values: number[]): number => values.reduce((sum, v) => sum + v, 0);

/** 按每行 perLine 小节切行，遇到手动断点提前断行、之后从头数 */
function chunkBars(bars: Bar[], perLine: number): number[][] {
  const groups: number[][] = [];
  bars.forEach((bar, i) => {
    const group = groups[groups.length - 1];
    if (!group || group.length >= perLine || bar.breakBefore) groups.push([i]);
    else group.push(i);
  });
  return groups;
}

/**
 * 每行最多几小节：不超过 limit，且**绝大多数**行都放得下的最大值。
 * 允许少数行（至多四分之一）放不下——挤一挤或由 splitGroup 对半拆开，
 * 免得一两个特别密的小节拖累整首歌。
 * @param uniform 「放得下」按小节等宽算（每个小节都不超过平分的宽度）；否则按总宽算，行内可以互相借
 */
function fitPerLine(
  bars: Bar[],
  widths: number[],
  available: number,
  limit: number,
  uniform = false,
): number {
  const max = Math.min(limit, bars.length, Math.floor(available / Math.min(...widths)));
  for (let n = max; n > 1; n -= 1) {
    const groups = chunkBars(bars, n);
    const over = groups.filter((g) => {
      const ws = g.map((i) => widths[i]);
      return (uniform ? Math.max(...ws) * n : sumOf(ws)) > available + 1e-6;
    }).length;
    if (over <= groups.length / 4) return n;
  }
  return 1;
}

/** 放不下的一行对半拆开：4 小节拆成 2 + 2，后面的行仍从乐句开头起 */
function splitGroup(group: number[], widths: number[], available: number): number[][] {
  if (group.length === 1 || sumOf(group.map((i) => widths[i])) <= available + 1e-6) return [group];
  const half = Math.ceil(group.length / 2);
  return [group.slice(0, half), group.slice(half)].flatMap((g) => splitGroup(g, widths, available));
}

/** 简谱最常见的一行小节数：凑不满 4 小节时，宁可让密集的那一拍变宽，也不再减少每行小节数 */
const PHRASE_BARS = 4;

function underlinesFor(d: Duration): number {
  switch (d) {
    case 8:
      return 1;
    case 16:
      return 2;
    case 32:
      return 3;
    default:
      return 0;
  }
}

/**
 * 延长线根数：简谱里时值满两拍及以上的音符写作「数字 + 横线」，
 * 一根横线代表一拍；复合拍子（x/8）里一拍是附点四分音符。
 * 拍数换算不成整数拍时（如 6/8 里的四分音符）不补横线。
 */
function dashCount(beats: number, dashBeats: number): number {
  if (dashBeats <= 0) return 0;
  const units = beats / dashBeats;
  if (!Number.isInteger(units) || units < 2) return 0;
  return units - 1;
}

/** 休止符按四分休止符拆开的份数：全休止符 4 份、二分休止符 2 份，其余不拆 */
function restSplitParts(d: Duration): number {
  if (d === 1) return 4;
  if (d === 2) return 2;
  return 1;
}

/**
 * 二分 / 全休止符的拆分位置：简谱里它们写作若干四分休止符（「0 0」/「0 0 0 0」），
 * 因此每个「0」都落在自己那一份四分拍份的左边缘（与四分休止符同一记号位置），
 * 而不是居中摊在整段时值里——这样休止符也参与全局节拍网格的对齐。
 * 每份的拍份宽 = 记号盒拍份跨度 / 份数，故任意拍号（含 x/2、x/8）都成立。
 */
function restSplitSlots(
  e: ScoreEvent,
  plan: BarPlan,
  eventIndex: number,
  systemX: number,
  slotAt: (t: number) => number,
): number[] | undefined {
  if (e.kind !== 'rest' || e.dotted) return undefined;
  const parts = restSplitParts(e.duration);
  if (parts <= 1) return undefined;
  const start = plan.start[eventIndex];
  const step = plan.span[eventIndex] / parts;
  const slots: number[] = [];
  for (let i = 0; i < parts; i += 1) {
    slots.push(systemX + BAR_PADDING + slotAt(start + step * i) + DIGIT_W / 2);
  }
  return slots;
}

/**
 * 长时值音符的延长线位置：简谱里「数字 + 横线」每根横线占一拍，位置取自拍份网格——
 * 与落在同一拍上的普通音符取同一记号位置（拍份左边缘 + 半个数字宽），
 * 而不是居中摊在拍份里（那样横线会比同拍的音符右移半个拍份，谱面上下对不齐）。
 * 每根的拍份步长 = 记号盒拍份跨度 / (横线数 + 1) = 一拍（x/8 里是附点一拍），
 * 故任意拍号下横线都落在拍份边界上。
 */
function dashSplitSlots(
  e: ScoreEvent,
  plan: BarPlan,
  eventIndex: number,
  dashes: number,
  systemX: number,
  slotAt: (t: number) => number,
): number[] | undefined {
  if (e.kind !== 'note' || dashes <= 0) return undefined;
  const start = plan.start[eventIndex];
  const step = plan.span[eventIndex] / (dashes + 1);
  const slots: number[] = [];
  for (let i = 1; i <= dashes; i += 1) {
    slots.push(systemX + BAR_PADDING + slotAt(start + step * i) + DIGIT_W / 2);
  }
  return slots;
}

function computeExtents(
  kind: 'note' | 'rest' | 'dash',
  opts: {
    accidental: Accidental;
    underlines: number;
    dotsAbove: number;
    dotsBelow: number;
    triplet: boolean;
    lyric: string;
    showLyrics: boolean;
  },
): { top: number; bottom: number; lyricOffset: number } {
  let top = CAP_HEIGHT / 2;
  let bottom = CAP_HEIGHT / 2;
  if (kind === 'note') {
    if (opts.accidental !== 'natural') top = Math.max(top, CAP_HEIGHT / 2 + ACCIDENTAL_UP);
    if (opts.triplet) top = Math.max(top, CAP_HEIGHT / 2 + TRIPLET_UP);
  }
  if (opts.dotsAbove > 0) {
    top = Math.max(top, CAP_HEIGHT / 2 + DOT_OFFSET + (opts.dotsAbove - 1) * DOT_GAP + DOT_R);
  }
  if (opts.underlines > 0) {
    bottom = Math.max(
      bottom,
      CAP_HEIGHT / 2 + UNDERLINE_OFFSET + (opts.underlines - 1) * UNDERLINE_GAP + 2,
    );
  }
  if (opts.dotsBelow > 0) {
    bottom = Math.max(
      bottom,
      CAP_HEIGHT / 2 +
        UNDERLINE_OFFSET +
        opts.underlines * UNDERLINE_GAP +
        DOT_OFFSET +
        (opts.dotsBelow - 1) * DOT_GAP +
        DOT_R,
    );
  }
  let lyricOffset = 0;
  if (opts.showLyrics && opts.lyric) {
    // 歌词基线随下划线 / 低音点下移，行高（bottomExtent）取到歌词底边，
    // 于是相邻两行也不会压住歌词
    lyricOffset = lyricBaseline(opts.underlines, opts.dotsBelow);
    bottom = Math.max(bottom, CAP_HEIGHT / 2 + lyricOffset + LYRIC_FONT_SIZE / 2);
  }
  return { top, bottom, lyricOffset };
}

/**
 * 排版引擎：把 bar 序列按可用宽度切成若干视觉行（system）。
 * 行内小节等宽、小节内每拍等宽 → 节拍网格在整页上下对齐；放不下的密集小节只影响它所在的那一行
 * （向同行的邻居借宽度，还不够就把这一行对半拆开）。
 * 手动换行 / 换页（Bar.breakBefore）处提前断行，之后从头数起。
 */
export function layoutScore(score: Score, containerWidth: number, options: LayoutOptions = {}): LayoutResult {
  const page = options.page ?? score.meta.page;
  const paper = paperMm(page);
  const bars = score.bars.length > 0 ? score.bars : [makeBar([])];
  const ts = score.meta.timeSig;
  // 谱面字号：排版在「容器宽度 / 字号系数」内进行，单位仍是标准字号下的用户单位，
  // 于是字号越大每行装得下的小节越少（谱面自动重排）；渲染层再把整张谱面按系数整体
  // 放大（见 render.ts 的 scaledSize），排版与渲染的几何逻辑不必随字号改动。
  const fontScale = fontScaleFor(score.meta.fontSize);

  // 0) 逐小节量宽度需求
  const beatSize = 4 / ts.den;
  const sharedBeats = sharedBeatCount(bars, ts);
  // 一拍对应的四分音符拍数：复合拍子（x/8）里一拍是附点四分音符
  const dashBeats = ts.den % 8 === 0 ? 1.5 : beatSize;
  const plans = bars.map((bar) => {
    const beats = Math.max(sharedBeats, contentBeats(bar, beatSize));
    return planBar(bar, beats, beatSize, dashBeats, score.meta.showLyrics);
  });
  // 小节首的长音节（拉丁单词、一音多字）会向左越过小节线，由前一小节的末记号让出来
  plans.forEach((plan, i) => {
    const next = plans[i + 1];
    if (!next || plan.natural.length === 0 || next.natural.length === 0) return;
    const overhang = next.lyricW[0] / 2 - (BAR_PADDING + next.acc[0] + DIGIT_W / 2);
    plan.natural[plan.natural.length - 1] += Math.max(0, overhang);
  });
  const metrics = plans.map(measureBar);
  const minWidths = metrics.map((m) => m.min);
  const evenWidths = metrics.map((m) => m.even);

  // 行宽：连续视图取容器宽度；页面视图取纸宽减页边距（与窗口无关 → 换行不随窗口变）。
  // 纸张没有横向滚动条可用，一小节比纸还宽时把整张谱面再缩小到放得下
  const marginPx = page.marginMm * MM_TO_PX;
  const paperContentPx = paper ? paper.width * MM_TO_PX - marginPx * 2 : 0;
  const viewScale = paper ? Math.min(fontScale, paperContentPx / Math.max(...minWidths)) : fontScale;
  const available = paper
    ? paperContentPx / viewScale
    : Math.max(240, containerWidth / viewScale - LEFT_MARGIN - RIGHT_MARGIN);
  const margins = paper
    ? { left: marginPx / viewScale, right: marginPx / viewScale }
    : { left: LEFT_MARGIN, right: RIGHT_MARGIN };

  // 1) 切行。先按「每拍等宽」的宽度看一行排得下几小节；一行凑不满一个乐句（4 小节）时，
  //    改按最小宽度再试——节拍网格在密集处略有变形，好过一行只剩一两小节。
  //    用户固定了每行小节数时，挤得下就照办。
  //    连续视图少排一小节无所谓，所以要求小节处处等宽；纸上要凑 4 的倍数，
  //    不是 8 就是 4，允许密集小节向邻居借一点宽度
  const fixed = Math.max(0, Math.round(score.meta.barsPerLine || 0));
  const even = fitPerLine(bars, evenWidths, available, Number.POSITIVE_INFINITY, !paper);
  let perLine = even;
  if (fixed > 0) perLine = fitPerLine(bars, minWidths, available, fixed);
  else if (even < PHRASE_BARS) perLine = fitPerLine(bars, minWidths, available, PHRASE_BARS);
  // 页面视图向下取 4 的倍数：一行 5 / 7 / 10 小节会把换行甩在乐句中间
  else if (paper && even < bars.length) perLine = even - (even % PHRASE_BARS);

  const groups: { bars: number[]; split: boolean }[] = chunkBars(bars, perLine).flatMap((chunk) => {
    const parts = splitGroup(chunk, minWidths, available);
    return parts.map((part) => ({ bars: part, split: parts.length > 1 }));
  });

  // 小节的标准宽度：行宽度按**最长一行**的小节数平分。不能按 perLine 分：
  // 用户把每一行都手动断成 2 小节时，按 4 分就整篇只占左半边
  const longest = groups.reduce((acc, g) => Math.max(acc, g.bars.length), 1);
  const barWidth = available / longest;

  const systems: SystemLayout[] = [];
  const blockIndexById = new Map<string, BlockInfo>();
  let lastNoteDuration: Duration = 4;
  let lastNoteUnderlines = 0;

  for (let s = 0; s < groups.length; s += 1) {
    const group = groups[s].bars;
    const mins = group.map((i) => minWidths[i]);
    const evens = group.map((i) => evenWidths[i]);
    // 拆开的行本来就是因为太挤，铺满整行；其余的短行（末行 / 手动断行）保持标准宽度、左对齐
    const target = groups[s].split
      ? available
      : Math.min(available, Math.max(barWidth * group.length, sumOf(mins)));
    // 各小节等宽；装不下「每拍等宽」的小节向邻居借，全行都不够时按需求的比例分
    const barWidths =
      sumOf(evens) <= target + 1e-6
        ? distribute(evens, evens.map(() => 1), target)
        : distribute(mins, evens, target);
    const barSlots: BarSlot[] = [];
    const blocks: NoteBlock[] = [];
    const barlines: Barline[] = [];
    const barNumbers: BarNumberLabel[] = [];

    let x = 0;
    group.forEach((barIndex, slotIdx) => {
      const bar = bars[barIndex];
      const plan = metrics[barIndex].plan;
      const width = barWidths[slotIdx];
      const placed = placeBar(metrics[barIndex], width - BAR_PADDING * 2);
      const slotAt = (t: number): number => slotPosition(placed, t);
      const isFirst = slotIdx === 0;
      const isLast = slotIdx === group.length - 1;

      bar.events.forEach((e, eventIndex) => {
        const beat = plan.beat[eventIndex];
        const bx = x + BAR_PADDING + slotAt(plan.start[eventIndex]);
        const bw =
          slotAt(plan.start[eventIndex] + plan.span[eventIndex]) - slotAt(plan.start[eventIndex]);
        const kind: NoteBlock['kind'] =
          e.kind === 'note' ? 'note' : e.kind === 'rest' ? 'rest' : 'dash';

        // 记号左对齐拍份：记号盒贴拍份左边缘，小节内记号都落在拍份网格线
        // （简谱惯例：记号在左侧，延长线 / 剩余时值向右）
        const accExtra = e.kind === 'note' && e.accidental !== 'natural' ? ACCIDENTAL_W : 0;
        const cx = bx + accExtra + DIGIT_W / 2;
        // 二分 / 全休止符：拆成若干四分休止符，每个「0」各就各位（见 restSplitSlots）
        const restSlots = restSplitSlots(e, plan, eventIndex, x, slotAt);

        const degree = e.kind === 'note' ? e.degree : (0 as Degree);
        const octave = e.kind === 'note' ? e.octave : 0;
        const accidental: Accidental = e.kind === 'note' ? e.accidental : 'natural';
        let duration: Duration;
        let underlines: number;
        if (e.kind === 'dash') {
          // 延长线继承前一个音符的时值与下划线数量（render.ts 按下划线数量连接相邻记号）
          duration = lastNoteDuration;
          underlines = lastNoteUnderlines;
        } else {
          duration = e.duration;
          underlines = underlinesFor(duration);
          lastNoteDuration = duration;
          // 休止符自身有下划线，但其后的延长线不继承（休止符后不接延长线）
          lastNoteUnderlines = kind === 'note' ? underlines : 0;
        }
        // 二分/全音符等长时值：模型里只有一个事件，横线由排版层按拍数补出
        const dashes = e.kind === 'note' ? dashCount(noteBeats(e), dashBeats) : 0;
        // 补出的横线各就各位：落在其后各拍的记号网格上（与普通音符同一位置）
        const dashSlots = dashSplitSlots(e, plan, eventIndex, dashes, x, slotAt);

        // 简谱里满两拍的音符写作「数字 + 延长线」，附点的那半拍同样落在横线上，
        // 所以有延长线时不再写附点：附点二分音符是「5 - -」，不是「5. - -」
        const dotted = e.kind !== 'dash' && e.dotted && dashes === 0;
        const triplet = e.kind === 'note' && e.triplet;
        // 歌词只在「显示歌词」开启时交给渲染层（与 showBarNumbers 同法：排版层决定画什么，
        // 渲染层只画排版给出的东西）。关闭时既不占列宽、也不占行高，谱面上不会出现歌词。
        const lyric = score.meta.showLyrics && e.kind === 'note' ? e.lyric : '';
        const dotsAbove = kind === 'note' && octave > 0 ? octave : 0;
        const dotsBelow = kind === 'note' && octave < 0 ? -octave : 0;

        const extents = computeExtents(kind, {
          accidental,
          underlines,
          dotsAbove,
          dotsBelow,
          triplet,
          lyric,
          showLyrics: score.meta.showLyrics,
        });

        const blockWidth = kind === 'dash' ? DASH_W : bw;
        // 显式延长线与普通音符取同一记号位置（拍份左边缘 + 半个数字宽），
        // 这样「5 - -」里的横线与同拍上的音符竖向对齐
        const blockCx = kind === 'dash' ? bx + DIGIT_W / 2 : cx;

        const block: NoteBlock = {
          eventId: e.id,
          barIndex,
          eventIndex,
          kind,
          x: bx,
          width: blockWidth,
          cx: blockCx,
          restSlots,
          dashSlots,
          beatIndex: beat,
          degree,
          octave,
          accidental,
          duration,
          dotted,
          triplet,
          lyric,
          lyricOffset: extents.lyricOffset,
          underlines,
          dashes,

          dotsAbove,
          dotsBelow,
          topExtent: extents.top,
          bottomExtent: extents.bottom,
        };
        blocks.push(block);
        blockIndexById.set(e.id, { system: systems.length, block });
      });

      barSlots.push({
        barIndex,
        x,
        width,
        slotWidths: placed.slotWidths,
        slotWidth: (width - BAR_PADDING * 2) / plan.beatCount,
        grid: placed.grid,
        leftBarline: bar.left,
        rightBarline: bar.right,
      });

      if (isFirst && bar.left === 'repeat-start') {
        barlines.push({ x, kind: 'repeat-start', top: 0, bottom: 0 });
      }
      // 每小节右侧画小节线；行末普通小节线省略
      if (!isLast || bar.right === 'repeat-end' || bar.right === 'final') {
        barlines.push({
          x: x + width,
          kind: bar.right === 'none' ? 'normal' : bar.right,
          top: 0,
          bottom: 0,
        });
      }

      if (score.meta.showBarNumbers && (barIndex % 4 === 0 || isFirst)) {
        barNumbers.push({ barIndex, x: x + 2 });
      }

      x += width;
    });

    systems.push({
      index: systems.length,
      startBarIndex: group[0],
      breakBefore: s > 0 ? bars[group[0]].breakBefore : undefined,
      barSlots,
      blocks,
      barlines,
      arcs: [],
      barNumbers,
      topPad: 0,
      bottomPad: 0,
      height: 0,
      width: x,
      centerY: 0,
    });
  }

  // 2) 弧线：连音线逐对连接；圆滑线把连续标记的音符合并成一组，共用一条弧线
  const notes = collectNotes(bars);

  // 2a) 连音线（tie）：始终只连接相邻两个音
  for (const ref of notes) {
    if (!ref.note.tie) continue;
    const prev = findPrevNote(bars, ref.barIndex, ref.eventIndex);
    if (!prev) continue;
    const from = blockIndexById.get(prev.id);
    const to = blockIndexById.get(ref.id);
    if (!from || !to) continue;
    pushPairArc(systems, from, to, 'tie');
  }

  // 2b) 圆滑线（slur）：一组三个以上音符共用一条弧线，跨行时按行分段续接
  for (const group of slurGroups(notes)) {
    const infos = group
      .map((ref) => blockIndexById.get(ref.id))
      .filter((info): info is BlockInfo => info !== undefined);
    if (infos.length < 2) continue;

    let start = 0;
    while (start < infos.length) {
      const systemIndex = infos[start].system;
      let end = start;
      while (end + 1 < infos.length && infos[end + 1].system === systemIndex) end += 1;

      const segment = infos.slice(start, end + 1);
      const system = systems[systemIndex];
      const clearance = segment.reduce((acc, item) => Math.max(acc, item.block.dotsAbove), 0);
      const firstSegment = start === 0;
      const lastSegment = end === infos.length - 1;
      const x1 = firstSegment ? segment[0].block.cx : 0;
      const x2 = lastSegment ? segment[segment.length - 1].block.cx : system.width;
      const partial: Arc['partial'] =
        firstSegment && lastSegment
          ? 'none'
          : firstSegment
            ? 'end'
            : lastSegment
              ? 'start'
              : 'both';

      system.arcs.push({ kind: 'slur', x1, x2, partial, clearance, noteCount: segment.length });
      start = end + 1;
    }
  }

  // 3) 歌词基线：同一行所有音节共用一条基线（歌词成行，不阶梯），
  //    并让开本行**所有**记号（含没有歌词的音符）的下划线 / 低音八度点堆叠 ——
  //    否则低音点会正好落在邻居音节的字面上。
  for (const system of systems) {
    let line = 0;
    let hasLyric = false;
    for (const b of system.blocks) {
      if (b.lyric) hasLyric = true;
      line = Math.max(line, lyricBaseline(b.underlines, b.dotsBelow));
    }
    if (!hasLyric) continue;
    for (const b of system.blocks) {
      if (!b.lyric) continue;
      b.lyricOffset = line;
      b.bottomExtent = Math.max(b.bottomExtent, CAP_HEIGHT / 2 + line + LYRIC_FONT_SIZE / 2);
    }
  }

  // 4) 上下留白：取本行所有记号与弧线的最大高度
  for (const system of systems) {
    let topPad = 0;
    let bottomPad = 0;
    for (const b of system.blocks) {
      topPad = Math.max(topPad, b.topExtent);
      bottomPad = Math.max(bottomPad, b.bottomExtent);
    }
    for (const arc of system.arcs) {
      const clearance = arc.clearance > 0 ? DOT_OFFSET + arc.clearance * DOT_GAP + 3 : 6;
      topPad = Math.max(topPad, CAP_HEIGHT / 2 + clearance + arcLift(arc) + 4);
    }
    topPad = Math.max(topPad, 18) + SYSTEM_TOP_PAD;
    // 小节号贴着谱行顶边：小节第一个记号顶着高音点 / 升降号时整行下移，免得叠在一起
    for (const label of system.barNumbers) {
      const first = system.blocks.find((b) => b.barIndex === label.barIndex);
      if (first) topPad = Math.max(topPad, first.topExtent + BAR_NUMBER_CLEARANCE);
    }
    bottomPad = Math.max(bottomPad, 18);
    system.topPad = topPad;
    system.bottomPad = bottomPad;
    system.height = topPad + bottomPad;
    system.centerY = topPad;
  }

  // 5) 小节线长度：只覆盖音符区（数字 + 下划线 + 低音八度点），不伸进歌词带。
  //    歌词行里所有音节共用一条基线，故整行小节线取同一长度，竖向齐平。
  //    歌词顶边始终在「下划线 / 低音点堆叠」之下留出 LYRIC_CLEARANCE（见 lyricBaseline），
  //    于是「止于歌词之上」永远不会把小节线压缩到盖不住低音点。
  for (const system of systems) {
    if (system.barlines.length === 0) continue;
    let noteBottom = CAP_HEIGHT / 2;
    let lyricTop = Infinity;
    for (const b of system.blocks) {
      noteBottom = Math.max(noteBottom, CAP_HEIGHT / 2 + belowStack(b.underlines, b.dotsBelow));
      if (b.lyric) {
        lyricTop = Math.min(
          lyricTop,
          system.centerY + CAP_HEIGHT / 2 + b.lyricOffset - LYRIC_FONT_SIZE / 2,
        );
      }
    }
    const top = system.centerY - CAP_HEIGHT / 2 - BARLINE_TOP_ABOVE;
    let bottom = system.centerY + Math.max(noteBottom, BARLINE_MIN_BELOW);
    if (Number.isFinite(lyricTop)) bottom = Math.min(bottom, lyricTop - BARLINE_LYRIC_GAP);
    for (const bl of system.barlines) {
      bl.top = top;
      bl.bottom = bottom;
    }
  }

  const maxWidth = systems.reduce((acc, s) => Math.max(acc, s.width), 0);
  const pageWidth = paper ? (paper.width * MM_TO_PX) / viewScale : maxWidth + LEFT_MARGIN + RIGHT_MARGIN;
  // 页眉（歌曲信息）占一条带，谱表整体从 header.height 起排；页眉宽度取整页宽度，
  // 于是标题居中于谱面、左右栏分别贴左右边距（与图例的歌本版式一致）
  const header = layoutHeader(score, pageWidth, margins);

  // 6) 分页：连续视图（与长图）是一页到底。header.height 已含顶部留白 HEADER_TOP_PAD，
  //    页面视图的顶部留白由页边距负责，所以把这一份扣掉
  const marginY = marginPx / viewScale;
  const headerY = paper ? marginY - HEADER_TOP_PAD : 0;
  const bottomPad = paper ? marginY : SCORE_BOTTOM_PAD;
  const pageHeight =
    paper && !options.continuous ? (paper.height * MM_TO_PX) / viewScale : Number.POSITIVE_INFINITY;
  const pages = paginate(systems, headerY + header.height, marginY, pageHeight - bottomPad).map(
    (placed, index): PageLayout => ({ index, systems: placed, headerY: index === 0 ? headerY : null, pageNumber: null }),
  );
  if (pages.length > 1) {
    for (const p of pages) {
      p.pageNumber = {
        text: `${p.index + 1} / ${pages.length}`,
        x: pageWidth / 2,
        y: pageHeight - bottomPad / 2,
        fontSize: PAGE_NUMBER_FONT_SIZE,
      };
    }
  }
  const last = pages[0].systems[pages[0].systems.length - 1];

  return {
    systems,
    header,
    pages,
    marginLeft: margins.left,
    width: pageWidth,
    height: Number.isFinite(pageHeight) ? pageHeight : last.y + last.system.height + bottomPad,
    paged: paper !== null,
    scale: viewScale,
  };
}

/**
 * 把谱行逐行码进页面：放不下或手动换页就换页，谱行不拆开。
 * @param firstTop 第一页谱表的起始 y（页眉之下）
 * @param top 其余各页的起始 y（上页边距）
 * @param bottom 谱行底边的下限（下页边距）；连续视图传 Infinity（没有页，手动换页只当换行）
 */
export function paginate(
  systems: SystemLayout[],
  firstTop: number,
  top: number,
  bottom: number,
): PageLayout['systems'][] {
  const pages: PageLayout['systems'][] = [[]];
  let y = firstTop;
  for (const system of systems) {
    const current = pages[pages.length - 1];
    const full = y + system.height > bottom + 1e-6;
    const manual = system.breakBefore === 'page' && Number.isFinite(bottom);
    // 一行比整页还高时也得放下（空页不再换页），否则会无限开新页
    if (current.length > 0 && (full || manual)) {
      pages.push([]);
      y = top;
    }
    pages[pages.length - 1].push({ system, y });
    y += system.height + SYSTEM_GAP;
  }
  return pages;
}

function findPrevNote(bars: Bar[], barIndex: number, eventIndex: number) {
  let b = barIndex;
  let i = eventIndex - 1;
  for (;;) {
    if (b < 0) return null;
    const bar = bars[b];
    while (i >= 0) {
      const e = bar.events[i];
      if (isNote(e)) return e;
      i -= 1;
    }
    b -= 1;
    if (b < 0) return null;
    i = bars[b].events.length - 1;
  }
}

/** 按文档顺序收集所有音符 */
function collectNotes(bars: Bar[]): NoteRef[] {
  const out: NoteRef[] = [];
  bars.forEach((bar, barIndex) => {
    bar.events.forEach((event, eventIndex) => {
      if (isNote(event)) out.push({ id: event.id, barIndex, eventIndex, note: event });
    });
  });
  return out;
}

/**
 * 圆滑线分组：组内第一个音之后的每个音只要标记了 slur，就并入同一组。
 * 因此连续标记三个、四个……音符会得到一条覆盖整组的弧线。
 * 导出 MusicXML（`musicxml/export.ts`）用同一条规则决定 `<slur>` 的起止，所以导出并泛型化。
 */
export function slurGroups<T extends { note: NoteEvent }>(notes: T[]): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  for (const ref of notes) {
    if (current.length > 0 && ref.note.slur) {
      current.push(ref);
      continue;
    }
    if (current.length > 1) groups.push(current);
    current = [ref];
  }
  if (current.length > 1) groups.push(current);
  return groups;
}

/** 相邻两个音之间的弧线（连音线专用），跨行时拆成 end / start 两段 */
function pushPairArc(
  systems: SystemLayout[],
  from: BlockInfo,
  to: BlockInfo,
  kind: Arc['kind'],
): void {
  if (from.system === to.system) {
    systems[from.system].arcs.push({
      kind,
      x1: from.block.cx,
      x2: to.block.cx,
      partial: 'none',
      clearance: Math.max(from.block.dotsAbove, to.block.dotsAbove),
      noteCount: 2,
    });
    return;
  }

  const prevSystem = systems[from.system];
  prevSystem.arcs.push({
    kind,
    x1: from.block.cx,
    x2: prevSystem.width,
    partial: 'end',
    clearance: from.block.dotsAbove,
    noteCount: 2,
  });
  systems[to.system].arcs.push({
    kind,
    x1: 0,
    x2: to.block.cx,
    partial: 'start',
    clearance: to.block.dotsAbove,
    noteCount: 2,
  });
}
