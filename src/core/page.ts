/**
 * 页面视图（纸张）：谱面排在固定尺寸的纸上，换行与分页只取决于纸张，不随窗口宽度变。
 * 这里只有纯计算（尺寸换算 + 取值校验 + 打印用的 @page 文本），排版在 layout.ts，分页见 paginate()。
 */

/** 'none' = 连续视图（不分页，宽度跟随窗口） */
export type PaperSize = 'none' | 'A4' | 'Letter';

export interface PageSetup {
  size: PaperSize;
  landscape: boolean;
  /** 四边页边距（毫米） */
  marginMm: number;
}

/** CSS 规定 1in = 96px：屏幕 100% 缩放与打印都按它换算，所以字号 30 在纸上就是 22.5pt */
export const MM_TO_PX = 96 / 25.4;

/** 纸张尺寸（毫米，纵向） */
const PAPER_MM: Record<Exclude<PaperSize, 'none'>, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  Letter: { width: 215.9, height: 279.4 },
};

export const PAPER_OPTIONS: { value: PaperSize; label: string }[] = [
  { value: 'none', label: '连续（随窗口换行）' },
  { value: 'A4', label: 'A4' },
  { value: 'Letter', label: 'Letter' },
];

export const DEFAULT_MARGIN_MM = 15;
/** 下限照顾打印机的不可打印边，上限保证横向 Letter + 最大字号仍排得下一行 */
export const MIN_MARGIN_MM = 5;
export const MAX_MARGIN_MM = 40;

export function defaultPage(): PageSetup {
  return { size: 'none', landscape: false, marginMm: DEFAULT_MARGIN_MM };
}

/** 逐字段校验：旧工程文件没有 page 字段、或字段损坏时退回默认值（连续视图） */
export function normalizePage(raw: unknown): PageSetup {
  const page = defaultPage();
  if (!raw || typeof raw !== 'object') return page;
  const r = raw as Record<string, unknown>;
  if (r.size === 'A4' || r.size === 'Letter') page.size = r.size;
  page.landscape = r.landscape === true;
  if (typeof r.marginMm === 'number' && Number.isFinite(r.marginMm)) page.marginMm = clampMargin(r.marginMm);
  return page;
}

export function clampMargin(mm: number): number {
  return Math.max(MIN_MARGIN_MM, Math.min(MAX_MARGIN_MM, mm));
}

export function isPaged(page: PageSetup): boolean {
  return page.size !== 'none';
}

/** 打印永远分页：连续视图没有选纸，按 A4 打（方向与页边距沿用） */
export function printPage(page: PageSetup): PageSetup {
  return isPaged(page) ? page : { ...page, size: 'A4' };
}

/** 纸张的实际宽高（毫米，已计入方向）；连续视图没有纸张，返回 null */
export function paperMm(page: PageSetup): { width: number; height: number } | null {
  if (page.size === 'none') return null;
  const { width, height } = PAPER_MM[page.size];
  return page.landscape ? { width: height, height: width } : { width, height };
}

/**
 * 打印用的 @page 规则。页边距写 0：边距已经排进每一页的 SVG 里，
 * 再让浏览器加一份就装不下一页了（也顺带去掉浏览器自带的网址 / 日期页眉页脚）。
 */
export function pageRule(page: PageSetup): string {
  const mm = paperMm(printPage(page));
  return mm ? `@page { size: ${mm.width}mm ${mm.height}mm; margin: 0; }` : '';
}
