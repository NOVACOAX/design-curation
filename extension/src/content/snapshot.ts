// The content script's side of a snapshot: which box to take, and asking the worker for it once our overlays are
// off the screen. The browser calls are injected so this runs in jsdom.
import { clampToViewport } from '../shared/geometry.ts';
import type { Rect, Viewport } from '../shared/geometry.ts';
import type { ContentToBg, SnapshotReply } from '../shared/messages.ts';

/** An element's on-screen box, clamped to the viewport. Null when nothing of it is on screen. */
export function elementRect(el: Element, viewportWidth: number, viewportHeight: number): Rect | null {
  const r = el.getBoundingClientRect();
  const box = clampToViewport({ x: r.left, y: r.top, width: r.width, height: r.height }, viewportWidth, viewportHeight);
  return box.width > 0 && box.height > 0 ? box : null;
}

export type SnapshotIo = {
  /** `innerWidth` × `innerHeight`; the crop scale is the captured width over this width. */
  viewport: Viewport;
  /** Resolves on the next animation frame. */
  nextFrame: () => Promise<void>;
  send: (message: ContentToBg) => Promise<unknown>;
};

/**
 * Asks the worker to capture `rect`. The caller has already removed every overlay; waiting two frames lets the page
 * paint without them before the tab is captured. Never rejects: anything that goes wrong is an `ok: false` to show.
 */
export async function takeSnapshot(rect: Rect, io: SnapshotIo): Promise<SnapshotReply> {
  await io.nextFrame();
  await io.nextFrame();
  try {
    const reply = (await io.send({ type: 'snapshot', rect, viewport: io.viewport })) as SnapshotReply | undefined;
    return reply ?? { ok: false, message: "Couldn't take the snapshot: the extension didn't answer. Try again." };
  } catch (error) {
    return { ok: false, message: `Couldn't take the snapshot: ${error instanceof Error ? error.message : String(error)}` };
  }
}
