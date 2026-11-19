// Choosing an area: the page dims and the user drags a box, with its size in CSS px beside it. Esc cancels.
// Everything lives in a closed shadow root on one host element, reset against page CSS like the panel host,
// and every node goes again before the promise settles, so nothing of ours is left to end up in a capture.
import { clampToViewport } from '../shared/geometry.ts';
import type { Rect } from '../shared/geometry.ts';

/** A drag shorter than this in both directions is a click, and is ignored. */
const MIN_DRAG = 4;

// Inline !important beats any page stylesheet, including `* { all: unset !important }`.
const HOST_STYLE = [
  'all: initial',
  'display: block',
  'position: fixed',
  'top: 0',
  'left: 0',
  'right: 0',
  'bottom: 0',
  'z-index: 2147483647',
  'margin: 0',
  'padding: 0',
  'border: 0',
  'visibility: visible',
  'opacity: 1',
  'transform: none',
  'pointer-events: auto',
  'cursor: crosshair',
  'touch-action: none',
  'user-select: none',
]
  .map(rule => `${rule} !important;`)
  .join(' ');

// Paper Archive values from shared/styles.css. The dim is ink at 35%; while dragging, the box's shadow dims
// everything outside it instead, so the area being chosen shows at full strength.
const SHADOW_CSS = `
  .dim { position: absolute; inset: 0; background: rgba(27, 23, 18, 0.35); }
  .dragging .dim { background: transparent; }
  .box {
    position: absolute; display: none; box-sizing: border-box;
    border: 1px solid #F3EEE6; outline: 1px solid #1B1712;
    box-shadow: 0 0 0 100vmax rgba(27, 23, 18, 0.35);
  }
  .dragging .box { display: block; }
  .size {
    position: absolute; display: none; padding: 2px 6px; white-space: nowrap;
    font: 500 11px/1.4 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace; letter-spacing: 0.04em;
    color: #F3EEE6; background: #1B1712;
  }
  .dragging .size { display: block; }
`;

/** The box between two points, whichever way the drag went. */
function between(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** Whether an event came from the user rather than a page script. Injected only so tests can stand in for the user. */
export type TrustCheck = (event: Event) => boolean;
const fromUser: TrustCheck = event => event.isTrusted;

/**
 * Lets the user drag a box over the page. Resolves the box in CSS px relative to the viewport, clamped to it, or null
 * when he presses Esc (or the page removes the overlay). The overlay is gone from the DOM by the time it settles.
 * Events a page script made up are ignored, so the page can neither pick the area nor cancel it.
 */
export function selectArea(doc: Document, trusted: TrustCheck = fromUser): Promise<Rect | null> {
  const view = doc.defaultView ?? window;
  const host = doc.createElement('design-curation-selection');
  host.setAttribute('style', HOST_STYLE);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = doc.createElement('style');
  style.textContent = SHADOW_CSS;
  const frame = doc.createElement('div');
  const dim = doc.createElement('div');
  dim.className = 'dim';
  const box = doc.createElement('div');
  box.className = 'box';
  const size = doc.createElement('div');
  size.className = 'size';
  frame.append(dim, box, size);
  shadow.append(style, frame);

  return new Promise(resolve => {
    let start: { x: number; y: number } | null = null;
    let pointerId = -1;

    const viewportBox = (r: Rect) => clampToViewport(r, view.innerWidth, view.innerHeight);

    const draw = (r: Rect) => {
      Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
      size.textContent = `${Math.round(r.width)} × ${Math.round(r.height)}`;
      // Below the box's left corner, or inside its bottom edge when there's no room under it.
      const below = r.y + r.height + 6;
      size.style.left = `${r.x}px`;
      size.style.top = below + 22 <= view.innerHeight ? `${below}px` : `${Math.max(r.y + r.height - 24, 0)}px`;
    };

    const finish = (result: Rect | null) => {
      observer.disconnect();
      view.removeEventListener('keydown', onKey, true);
      host.remove();
      resolve(result);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !trusted(event)) return;
      event.preventDefault();
      event.stopPropagation();
      finish(null);
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || start || !trusted(event)) return;
      event.preventDefault();
      start = { x: event.clientX, y: event.clientY };
      pointerId = event.pointerId;
      try {
        dim.setPointerCapture(pointerId);
      } catch {
        // Not every environment supports capture; moves over the full-screen overlay still arrive.
      }
    };

    const onMove = (event: PointerEvent) => {
      if (!start || event.pointerId !== pointerId || !trusted(event)) return;
      frame.classList.add('dragging');
      draw(viewportBox(between(start, { x: event.clientX, y: event.clientY })));
    };

    const onUp = (event: PointerEvent) => {
      if (!start || event.pointerId !== pointerId || !trusted(event)) return;
      const raw = between(start, { x: event.clientX, y: event.clientY });
      start = null;
      frame.classList.remove('dragging');
      if (raw.width < MIN_DRAG && raw.height < MIN_DRAG) return; // a click: keep waiting for a drag
      finish(viewportBox(raw));
    };

    const onCancel = (event: PointerEvent) => {
      if (!trusted(event)) return;
      start = null;
      frame.classList.remove('dragging');
    };

    // The page could remove our overlay; that ends the selection rather than leaving the tab stuck in it.
    const observer = new MutationObserver(() => {
      if (!host.isConnected) finish(null);
    });

    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onCancel);
    host.addEventListener('contextmenu', event => event.preventDefault());
    view.addEventListener('keydown', onKey, true);
    doc.documentElement.append(host);
    observer.observe(doc.documentElement, { childList: true });
  });
}
