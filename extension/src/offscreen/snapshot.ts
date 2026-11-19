// The offscreen document's snapshot step: crop the captured tab to the chosen box at device resolution and keep
// the PNG in the media store. Decoding, encoding and storage are injected so it runs in tests.
import { cropRect } from '../shared/geometry.ts';
import type { Rect } from '../shared/geometry.ts';
import { fileNameFor } from '../shared/mediaPlan.ts';
import type { StoredMedia } from '../shared/mediaStore.ts';
import type { OffscreenRequest, SnapshotReply } from '../shared/messages.ts';

type SnapshotRequest = Extract<OffscreenRequest, { type: 'snapshot' }>;

/** A decoded capture. `close` frees it (an ImageBitmap's memory). */
export type Decoded = { width: number; height: number; source: CanvasImageSource; close?: () => void };

export type SnapshotDeps = {
  decode: (dataUrl: string) => Promise<Decoded>;
  /** Draws `crop` (device px) of the image onto a canvas of that size and encodes it as PNG. */
  encode: (image: Decoded, crop: Rect) => Promise<Blob | null>;
  putMedia: (media: Omit<StoredMedia, 'created'>) => Promise<void>;
  newId: () => string;
  now: () => Date;
};

const fail = (reason: string): SnapshotReply => ({ ok: false, message: `Couldn't take the snapshot: ${reason}` });

/** Never rejects: the worker relays whatever this answers to the content script. */
export async function handleSnapshot(req: SnapshotRequest, deps: SnapshotDeps): Promise<SnapshotReply> {
  let image: Decoded | undefined;
  try {
    if (!(req.viewport.width > 0)) return fail("the page's size couldn't be read.");
    image = await deps.decode(req.dataUrl);
    // The capture's own pixels per CSS px: right under page zoom and DevTools emulation alike (ruling R14).
    const crop = cropRect(req.rect, image.width / req.viewport.width, image.width, image.height);
    if (crop.width < 1 || crop.height < 1) return fail('the area is empty or off the screen.');
    const blob = await deps.encode(image, crop);
    if (!blob) return fail("the browser couldn't make the PNG.");
    const captureId = deps.newId();
    const mime = 'image/png';
    const fileName = fileNameFor('snapshot', req.host, mime, deps.now());
    await deps.putMedia({ id: captureId, blob, mime, fileName });
    return { ok: true, captureId, mime, fileName };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    image?.close?.();
  }
}
