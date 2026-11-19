// The service worker's side of a snapshot: capture the visible tab and hand it to the offscreen document to crop
// and store. The chrome calls are injected so this can be tested.
import type { Rect, Viewport } from '../shared/geometry.ts';
import type { OffscreenRequest, SnapshotReply } from '../shared/messages.ts';

type SnapshotRequest = Extract<OffscreenRequest, { type: 'snapshot' }>;

export type TabSnapshotDeps = {
  /** `chrome.tabs.captureVisibleTab` as a PNG data URL, for the tab that asked. */
  capture: () => Promise<string>;
  ensureOffscreen: () => Promise<void>;
  /** Sends the request to the offscreen document; undefined when nothing answered. */
  crop: (request: SnapshotRequest) => Promise<SnapshotReply | undefined>;
  wait: (ms: number) => Promise<void>;
};

/** Chrome allows about two captures a second; one that comes too soon after the last is refused with this. */
const RATE_LIMITED = /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/;

/** Never rejects: anything that goes wrong is an `ok: false` with a message the content script shows. */
export async function snapshotTab(shot: { rect: Rect; viewport: Viewport; host: string }, deps: TabSnapshotDeps): Promise<SnapshotReply> {
  try {
    let dataUrl: string;
    try {
      dataUrl = await deps.capture();
    } catch (error) {
      if (!(error instanceof Error && RATE_LIMITED.test(error.message))) throw error;
      await deps.wait(600);
      dataUrl = await deps.capture();
    }
    await deps.ensureOffscreen();
    const reply = await deps.crop({ target: 'offscreen', type: 'snapshot', dataUrl, ...shot });
    return reply ?? { ok: false, message: "Couldn't take the snapshot: the cropper stopped before answering. Try again." };
  } catch (error) {
    return { ok: false, message: `Couldn't take the snapshot: ${error instanceof Error ? error.message : String(error)}` };
  }
}
