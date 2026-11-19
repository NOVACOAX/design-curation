// The frame shown while an area records: a thin accent line just outside the box and a bar with a running timer
// and Stop. Nothing of it is ever inside the box, so none of it ends up in the clip. The page stays usable: only
// the bar takes the mouse. Lives in a closed shadow root on a zero-size host, reset against page CSS.
import type { Rect, Viewport } from '../shared/geometry.ts';
import type { TrustCheck } from './selection.ts';

/** The bar's fixed size, so it can be placed before it is drawn. */
export const RECORD_BAR = { width: 132, height: 30 };
/** Space between the box and the bar; the frame takes the first 3 px of it. */
const GAP = 8;
/** The closest the bar may come to the box when there's no room for the full gap. */
const TIGHT = 2;
/** How far outside the box the frame sits, and how thick it is. */
const OUTSET = 3;
const LINE = 2;
/** The bar stays this far clear of the box on every side, so rounding the crop's edges can never pull it in. */
const CLEAR = 1;
/** The smallest box worth recording once it has been shrunk to make room for the bar (CSS px each way). */
const MIN_SIDE = 2;

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });

/**
 * Where the bar goes (viewport px): below the box, else above it, else beside it or in a corner of the viewport,
 * always at least 1 px clear of the box. A box filling (nearly) the whole viewport leaves nowhere: null.
 */
export function placeRecordBar(rect: Rect, bar: { width: number; height: number }, viewport: Viewport): { x: number; y: number } | null {
  const maxX = Math.max(viewport.width - bar.width, 0);
  const maxY = Math.max(viewport.height - bar.height, 0);
  const alignedX = Math.min(Math.max(rect.x - OUTSET, 0), maxX);
  const bottom = rect.y + rect.height;
  const candidates = [
    { x: alignedX, y: bottom + GAP },
    { x: alignedX, y: rect.y - GAP - bar.height },
    // Close to the box: over the frame line, but still clear of the clip.
    { x: alignedX, y: bottom + TIGHT },
    { x: alignedX, y: rect.y - TIGHT - bar.height },
    { x: rect.x + rect.width + GAP, y: Math.min(Math.max(bottom - bar.height, 0), maxY) },
    { x: rect.x - GAP - bar.width, y: Math.min(Math.max(bottom - bar.height, 0), maxY) },
    { x: maxX - GAP, y: maxY - GAP },
    { x: maxX - GAP, y: GAP },
    { x: GAP, y: maxY - GAP },
    { x: GAP, y: GAP },
  ];
  const clear = grow(rect, CLEAR);
  const fits = (at: { x: number; y: number }) =>
    at.x >= 0 && at.y >= 0 && at.x <= maxX && at.y <= maxY && !intersects({ ...at, ...bar }, clear);
  return candidates.find(fits) ?? null;
}

/** What gets recorded and where the bar goes, both settled before the recording starts. */
export type RecordingPlan = { rect: Rect; bar: { x: number; y: number } };

/**
 * The box to record and the bar's place. A box with no room for the bar anywhere loses a strip the bar's height
 * (plus a small gap) off its bottom, or else its top, and the bar sits in that strip: the frame and the crop then
 * both use the smaller box, so the bar is never in the clip. Null when what's left would be too small to record.
 */
export function planRecording(rect: Rect, bar: { width: number; height: number }, viewport: Viewport): RecordingPlan | null {
  const at = placeRecordBar(rect, bar, viewport);
  if (at) return { rect, bar: at };
  const trim = bar.height + 2 * TIGHT;
  const height = rect.height - trim;
  if (rect.width < MIN_SIDE || height < MIN_SIDE) return null;
  for (const shrunk of [
    { ...rect, height }, // off the bottom
    { ...rect, y: rect.y + trim, height }, // off the top
  ]) {
    const placed = placeRecordBar(shrunk, bar, viewport);
    if (placed) return { rect: shrunk, bar: placed };
  }
  return null;
}

// Inline !important beats any page stylesheet, including `* { all: unset !important }`. The host has no size, so it
// covers nothing; its children are placed in viewport px from its corner at (0, 0).
const HOST_STYLE = [
  'all: initial',
  'display: block',
  'position: fixed',
  'top: 0',
  'left: 0',
  'width: 0',
  'height: 0',
  'overflow: visible',
  'z-index: 2147483647',
  'margin: 0',
  'padding: 0',
  'border: 0',
  'visibility: visible',
  'opacity: 1',
  'transform: none',
  'pointer-events: none',
]
  .map(rule => `${rule} !important;`)
  .join(' ');

// Paper Archive values from shared/styles.css.
const SHADOW_CSS = `
  .edge { position: absolute; background: #C2512E; }
  .bar {
    position: absolute; box-sizing: border-box; display: flex; align-items: center; gap: 8px;
    padding: 0 3px 0 10px; background: #1B1712; color: #F3EEE6; pointer-events: auto;
    font: 500 11px/1 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace; letter-spacing: 0.04em;
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #C2512E; animation: pulse 1.6s ease-in-out infinite; }
  .time { font-variant-numeric: tabular-nums; }
  .stop {
    margin-left: auto; padding: 6px 10px; border: 0; border-radius: 0; cursor: pointer;
    background: #F3EEE6; color: #1B1712; font: inherit; letter-spacing: 0.08em; text-transform: uppercase;
  }
  .stop:hover { background: #C2512E; color: #FFFFFF; }
  .stop:focus-visible { outline: 2px solid #C2512E; outline-offset: 1px; }
  .flash .edge, .flash .bar { animation: flash 0.3s ease-in-out 3; }
  @keyframes pulse { 50% { opacity: 0.35; } }
  @keyframes flash { 50% { opacity: 0.15; } }
  @media (prefers-reduced-motion: reduce) { .dot, .flash .edge, .flash .bar { animation: none; } }
`;

const place = (el: HTMLElement, r: Rect) => Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });

/** `m:ss` */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export type RecordFrame = {
  /** Removes everything. */
  close(): void;
  /** Flashes the frame, for a second record trigger while this one runs. */
  reveal(): void;
};

/**
 * Draws the frame around `rect` (CSS px, viewport-fixed) with the timer and Stop bar at `barAt` (from
 * `planRecording`). `onStop` is called once: with `stop` for the button (or the page removing the frame) and
 * `escape` for Esc anywhere. An Esc a page script made up is ignored. `trusted` is injected only for tests.
 */
export function showRecordFrame(
  rect: Rect,
  barAt: { x: number; y: number },
  onStop: (reason: 'stop' | 'escape') => void,
  doc: Document = document,
  trusted: TrustCheck = event => event.isTrusted,
): RecordFrame {
  const view = doc.defaultView ?? window;
  const host = doc.createElement('design-curation-recording');
  host.setAttribute('style', HOST_STYLE);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = doc.createElement('style');
  style.textContent = SHADOW_CSS;
  const root = doc.createElement('div');

  const { x, y, width, height } = rect;
  const outer = { x: x - OUTSET, y: y - OUTSET, width: width + 2 * OUTSET, height: height + 2 * OUTSET };
  const edges: Rect[] = [
    { x: outer.x, y: outer.y, width: outer.width, height: LINE },
    { x: outer.x, y: y + height + OUTSET - LINE, width: outer.width, height: LINE },
    { x: outer.x, y: outer.y, width: LINE, height: outer.height },
    { x: x + width + OUTSET - LINE, y: outer.y, width: LINE, height: outer.height },
  ];
  for (const edge of edges) {
    const line = doc.createElement('div');
    line.className = 'edge';
    place(line, edge);
    root.append(line);
  }

  const bar = doc.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Design Curation recording');
  place(bar, { ...barAt, ...RECORD_BAR });
  const dot = doc.createElement('span');
  dot.className = 'dot';
  const time = doc.createElement('span');
  time.className = 'time';
  time.textContent = clock(0);
  const stop = doc.createElement('button');
  stop.type = 'button';
  stop.className = 'stop';
  stop.textContent = 'Stop';
  stop.title = 'Stop recording (Esc)';
  bar.append(dot, time, stop);
  root.append(bar);
  shadow.append(style, root);

  let stopped = false;
  const finish = (reason: 'stop' | 'escape') => {
    if (stopped) return;
    stopped = true;
    onStop(reason);
  };

  const started = Date.now();
  const ticker = view.setInterval(() => {
    time.textContent = clock(Math.floor((Date.now() - started) / 1000));
  }, 1000);

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !trusted(event)) return;
    event.preventDefault();
    event.stopPropagation();
    finish('escape');
  };
  // A frame the page removed would leave a recording with no Stop; end it instead.
  const observer = new MutationObserver(() => {
    if (!host.isConnected) finish('stop');
  });

  stop.addEventListener('click', () => finish('stop'));
  view.addEventListener('keydown', onKey, true);
  doc.documentElement.append(host);
  observer.observe(doc.documentElement, { childList: true });

  return {
    close() {
      stopped = true;
      observer.disconnect();
      view.clearInterval(ticker);
      view.removeEventListener('keydown', onKey, true);
      host.remove();
    },
    reveal() {
      root.classList.remove('flash');
      void root.offsetWidth; // restart the animation
      root.classList.add('flash');
    },
  };
}
