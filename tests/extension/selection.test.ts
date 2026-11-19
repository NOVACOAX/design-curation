import { afterEach, describe, expect, test } from 'vitest';
import { selectArea } from '../../extension/src/content/selection.ts';
import type { Rect } from '../../extension/src/shared/geometry.ts';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const host = () => document.querySelector('design-curation-selection') as HTMLElement | null;

function pointer(type: string, x: number, y: number): void {
  host()!.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true, bubbles: true, composed: true, cancelable: true }));
}

function drag(from: [number, number], to: [number, number]): void {
  pointer('pointerdown', ...from);
  pointer('pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  pointer('pointermove', ...to);
  pointer('pointerup', ...to);
}

/** Records how a promise settled without awaiting it. */
function watch(promise: Promise<Rect | null>) {
  const state: { settled: boolean; value?: Rect | null } = { settled: false };
  void promise.then(value => {
    state.settled = true;
    state.value = value;
  });
  return state;
}

afterEach(() => {
  host()?.remove();
});

/** jsdom's dispatched events are never trusted; these tests stand in for the user, so they count as the user's. */
const asUser = () => true;

describe('selectArea', () => {
  test('a drag from (10,10) to (110,60) resolves that box in CSS px, and leaves nothing behind', async () => {
    const before = document.documentElement.outerHTML;
    const result = selectArea(document, asUser);
    expect(host()).not.toBeNull();
    drag([10, 10], [110, 60]);
    expect(await result).toEqual({ x: 10, y: 10, width: 100, height: 50 });
    expect(host()).toBeNull();
    expect(document.documentElement.outerHTML).toBe(before);
  });

  test('a drag from bottom right to top left gives the same box', async () => {
    const result = selectArea(document, asUser);
    drag([110, 60], [10, 10]);
    expect(await result).toEqual({ x: 10, y: 10, width: 100, height: 50 });
  });

  test('Esc resolves null and removes every node the selection added', async () => {
    const before = document.documentElement.outerHTML;
    const result = selectArea(document, asUser);
    pointer('pointerdown', 10, 10);
    pointer('pointermove', 50, 50);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.dispatchEvent(esc);
    expect(await result).toBeNull();
    expect(esc.defaultPrevented).toBe(true);
    expect(document.documentElement.outerHTML).toBe(before);
  });

  test("a 2 px drag is a click: it doesn't resolve, and the next real drag does", async () => {
    const state = watch(selectArea(document, asUser));
    drag([10, 10], [12, 12]);
    await flush();
    expect(state.settled).toBe(false);
    expect(host()).not.toBeNull();
    drag([20, 20], [80, 30]);
    await flush();
    expect(state.value).toEqual({ x: 20, y: 20, width: 60, height: 10 });
  });

  test('a drag past the edge of the viewport is clamped to it', async () => {
    const result = selectArea(document, asUser);
    drag([window.innerWidth - 50, 100], [window.innerWidth + 200, -40]);
    expect(await result).toEqual({ x: window.innerWidth - 50, y: 0, width: 50, height: 100 });
  });

  test('the overlay is fixed, on top and reset against page CSS, with its parts in a closed shadow root', () => {
    void selectArea(document, asUser);
    const style = host()!.getAttribute('style') ?? '';
    expect(style).toContain('all: initial');
    expect(style).toContain('position: fixed');
    expect(style).toContain('z-index: 2147483647');
    expect(host()!.parentElement).toBe(document.documentElement);
    expect(host()!.shadowRoot).toBeNull();
  });

  test('events the page makes up (untrusted) are ignored: a script can neither pick the area nor cancel', async () => {
    const state = watch(selectArea(document));
    drag([10, 10], [110, 60]);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(state.settled).toBe(false);
    expect(host()).not.toBeNull();
  });

  test('if the page removes the overlay, the selection ends with null', async () => {
    const result = selectArea(document, asUser);
    host()!.remove();
    expect(await result).toBeNull();
  });
});
