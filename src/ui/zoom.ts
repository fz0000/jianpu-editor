/**
 * 页面视图的缩放：只改纸张在屏幕上显示多大，**不参与排版**（换行 / 分页 / 打印都不受影响）。
 * 它是看谱的偏好、不是谱面内容，所以存 localStorage，不进工程文件、不进撤销历史。
 */

/** 'fit' = 适合宽度；null = 用户没设过（100%，窗口比纸窄时适合宽度） */
export type Zoom = number | 'fit' | null;

export const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

const STORAGE_KEY = 'jianpu-editor:zoom:v1';

const clampZoom = (value: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));

/** 实际缩放系数：available = 谱面区可用宽度，pageWidth = 纸张 100% 时的宽度（都是 CSS 像素） */
export function resolveZoom(zoom: Zoom, available: number, pageWidth: number): number {
  if (typeof zoom === 'number') return clampZoom(zoom);
  const fit = available / pageWidth;
  return clampZoom(zoom === 'fit' ? fit : Math.min(1, fit));
}

/** 从当前系数走到相邻的一档；当前值不在档位上（适合宽度）时取该方向最近的一档 */
export function stepZoom(current: number, direction: 1 | -1): number {
  const eps = 0.005;
  if (direction > 0) return ZOOM_STEPS.find((s) => s > current + eps) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < current - eps) ?? MIN_ZOOM;
}

export function loadZoom(): Zoom {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'fit') return 'fit';
    const value = Number(raw);
    return raw && Number.isFinite(value) ? clampZoom(value) : null;
  } catch {
    return null;
  }
}

export function saveZoom(zoom: Zoom): void {
  try {
    if (zoom === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(zoom));
  } catch {
    // 隐私模式等场景写不进去：本次会话内照样生效，只是不记住
  }
}

/** 状态栏右侧的缩放控件：`− 100% + 适合宽度`，只在页面视图显示 */
export class ZoomControl {
  private readonly out = document.createElement('button');
  private readonly label = document.createElement('button');
  private readonly in = document.createElement('button');
  private readonly fit = document.createElement('button');
  private factor = 1;

  constructor(
    private readonly root: HTMLElement,
    onZoom: (zoom: Zoom) => void,
  ) {
    const setup = (button: HTMLButtonElement, text: string, title: string, onClick: () => void): void => {
      button.type = 'button';
      button.className = 'zoom-btn';
      button.textContent = text;
      button.title = title;
      button.addEventListener('click', () => {
        onClick();
        // 焦点留在按钮上的话，接下来按空格会再点一次它，而不是播放
        button.blur();
      });
      root.appendChild(button);
    };
    setup(this.out, '−', '缩小显示（不影响换行与打印）', () => onZoom(stepZoom(this.factor, -1)));
    setup(this.label, '100%', '点击恢复 100%（与打印同大小）', () => onZoom(1));
    setup(this.in, '＋', '放大显示（不影响换行与打印）', () => onZoom(stepZoom(this.factor, 1)));
    setup(this.fit, '适合宽度', '让纸张撑满谱面区的宽度', () => onZoom('fit'));
    root.hidden = true;
  }

  update(state: { visible: boolean; factor: number; zoom: Zoom }): void {
    this.factor = state.factor;
    this.root.hidden = !state.visible;
    this.label.textContent = `${Math.round(state.factor * 100)}%`;
    this.out.disabled = state.factor <= MIN_ZOOM;
    this.in.disabled = state.factor >= MAX_ZOOM;
    this.fit.classList.toggle('is-active', state.zoom === 'fit');
  }
}
