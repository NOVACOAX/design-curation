import { describe, expect, test, vi } from 'vitest';
import { snapshotTab } from '../../extension/src/background/snapshot.ts';
import type { TabSnapshotDeps } from '../../extension/src/background/snapshot.ts';
import { elementRect, takeSnapshot } from '../../extension/src/content/snapshot.ts';
import { handleSnapshot } from '../../extension/src/offscreen/snapshot.ts';
import type { SnapshotDeps } from '../../extension/src/offscreen/snapshot.ts';
import type { ContentToBg, OffscreenRequest, SnapshotReply } from '../../extension/src/shared/messages.ts';

type SnapshotRequest = Extract<OffscreenRequest, { type: 'snapshot' }>;

const request = (extra: Partial<SnapshotRequest> = {}): SnapshotRequest => ({
  target: 'offscreen',
  type: 'snapshot',
  dataUrl: 'data:image/png;base64,AAAA',
  rect: { x: 10, y: 10, width: 100, height: 50 },
  viewport: { width: 1024, height: 768 },
  host: 'example.com',
  ...extra,
});

function offscreenDeps(extra: Partial<SnapshotDeps> = {}) {
  const close = vi.fn();
  const deps = {
    decode: vi.fn<SnapshotDeps['decode']>(async () => ({ width: 2048, height: 1536, source: {} as CanvasImageSource, close })),
    encode: vi.fn<SnapshotDeps['encode']>(async () => new Blob(['png'], { type: 'image/png' })),
    putMedia: vi.fn<SnapshotDeps['putMedia']>(async () => {}),
    newId: () => 'cap-9',
    now: () => new Date(2026, 10, 19, 14, 30, 5),
    ...extra,
  };
  return { deps, close };
}

describe('handleSnapshot (offscreen)', () => {
  test('crops the box at device resolution, stores a PNG and answers with its capture', async () => {
    const { deps, close } = offscreenDeps();
    const reply = await handleSnapshot(request(), deps);
    expect(deps.decode).toHaveBeenCalledWith('data:image/png;base64,AAAA');
    expect(vi.mocked(deps.encode).mock.calls[0]![1]).toEqual({ x: 20, y: 20, width: 200, height: 100 });
    const fileName = 'snapshot-example.com-20261119-143005.png';
    expect(deps.putMedia).toHaveBeenCalledWith({ id: 'cap-9', blob: expect.any(Blob), mime: 'image/png', fileName });
    expect(reply).toEqual({ ok: true, captureId: 'cap-9', mime: 'image/png', fileName });
    expect(close).toHaveBeenCalled();
  });

  test('takes its scale from the captured image, not devicePixelRatio (DevTools emulation, zoom)', async () => {
    // A 1000 px wide viewport captured at 1x even though the page reports a dpr of 2.
    const { deps } = offscreenDeps({ decode: async () => ({ width: 1000, height: 700, source: {} as CanvasImageSource }) });
    await handleSnapshot(request({ viewport: { width: 1000, height: 700 } }), deps);
    expect(vi.mocked(deps.encode).mock.calls[0]![1]).toEqual({ x: 10, y: 10, width: 100, height: 50 });
  });

  test('refuses a viewport with no width rather than cropping garbage', async () => {
    const { deps } = offscreenDeps();
    expect(await handleSnapshot(request({ viewport: { width: 0, height: 0 } }), deps)).toMatchObject({ ok: false });
    expect(deps.putMedia).not.toHaveBeenCalled();
  });

  test('refuses a box that misses the captured image, and stores nothing', async () => {
    const { deps, close } = offscreenDeps();
    const reply = await handleSnapshot(request({ rect: { x: 5000, y: 10, width: 100, height: 50 } }), deps);
    expect(reply).toEqual({ ok: false, message: expect.stringMatching(/empty/i) });
    expect(deps.encode).not.toHaveBeenCalled();
    expect(deps.putMedia).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  test('never rejects: a failed decode, encode or store is an answer', async () => {
    const decodeFails = offscreenDeps({ decode: async () => Promise.reject(new Error('bad data')) }).deps;
    expect(await handleSnapshot(request(), decodeFails)).toEqual({ ok: false, message: expect.stringContaining('bad data') });

    const encodeFails = offscreenDeps({ encode: async () => null }).deps;
    expect(await handleSnapshot(request(), encodeFails)).toMatchObject({ ok: false });
    expect(encodeFails.putMedia).not.toHaveBeenCalled();

    const storeFails = offscreenDeps({ putMedia: async () => Promise.reject(new Error('quota')) }).deps;
    expect(await handleSnapshot(request(), storeFails)).toEqual({ ok: false, message: expect.stringContaining('quota') });
  });
});

describe('elementRect', () => {
  const at = (left: number, top: number, width: number, height: number) => {
    const el = document.createElement('img');
    el.getBoundingClientRect = () => ({ left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON() {} }) as DOMRect;
    return el;
  };

  test("is the element's box clamped to the viewport", () => {
    expect(elementRect(at(20, 30, 200, 100), 1000, 800)).toEqual({ x: 20, y: 30, width: 200, height: 100 });
    expect(elementRect(at(-50, 700, 200, 300), 1000, 800)).toEqual({ x: 0, y: 700, width: 150, height: 100 });
  });

  test('is null for an empty or off-screen element', () => {
    expect(elementRect(at(20, 30, 0, 0), 1000, 800)).toBeNull();
    expect(elementRect(at(20, 900, 200, 100), 1000, 800)).toBeNull();
    expect(elementRect(at(-300, 30, 200, 100), 1000, 800)).toBeNull();
  });
});

describe('takeSnapshot (content)', () => {
  const rect = { x: 1, y: 2, width: 30, height: 40 };

  test('waits two frames after the overlay went before asking the worker', async () => {
    const order: string[] = [];
    const reply: SnapshotReply = { ok: true, captureId: 'c', mime: 'image/png', fileName: 'f.png' };
    const send = vi.fn(async (message: ContentToBg) => {
      order.push(`send ${message.type}`);
      return reply;
    });
    const viewport = { width: 1280, height: 720 };
    const result = await takeSnapshot(rect, { viewport, nextFrame: async () => void order.push('frame'), send });
    expect(order).toEqual(['frame', 'frame', 'send snapshot']);
    expect(send).toHaveBeenCalledWith({ type: 'snapshot', rect, viewport });
    expect(result).toBe(reply);
  });

  test('no answer, or a failed send, is an error to show', async () => {
    const nextFrame = async () => {};
    const viewport = { width: 800, height: 600 };
    expect(await takeSnapshot(rect, { viewport, nextFrame, send: async () => undefined })).toMatchObject({ ok: false });
    const failed = await takeSnapshot(rect, { viewport, nextFrame, send: async () => Promise.reject(new Error('gone')) });
    expect(failed).toEqual({ ok: false, message: expect.stringContaining('gone') });
  });
});

describe('snapshotTab (worker)', () => {
  const reply: SnapshotReply = { ok: true, captureId: 'c', mime: 'image/png', fileName: 'f.png' };
  const deps = (extra: Partial<TabSnapshotDeps> = {}): TabSnapshotDeps => ({
    capture: vi.fn(async () => 'data:image/png;base64,QQ=='),
    ensureOffscreen: vi.fn(async () => {}),
    crop: vi.fn(async () => reply),
    wait: vi.fn(async () => {}),
    ...extra,
  });
  const rect = { x: 0, y: 0, width: 10, height: 10 };

  const viewport = { width: 800, height: 600 };

  test('captures the tab and hands the image, box, viewport and host to the offscreen document', async () => {
    const d = deps();
    expect(await snapshotTab({ rect, viewport, host: 'example.com' }, d)).toBe(reply);
    expect(d.crop).toHaveBeenCalledWith({ target: 'offscreen', type: 'snapshot', dataUrl: 'data:image/png;base64,QQ==', rect, viewport, host: 'example.com' });
  });

  test("tries once more after Chrome's capture rate limit, then gives up with the reason", async () => {
    const limit = new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
    const capture = vi.fn<TabSnapshotDeps['capture']>().mockRejectedValueOnce(limit).mockResolvedValueOnce('data:x');
    const d = deps({ capture });
    expect(await snapshotTab({ rect, viewport, host: 'h' }, d)).toBe(reply);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(d.wait).toHaveBeenCalledTimes(1);

    const refused = deps({ capture: async () => Promise.reject(new Error('Cannot access contents of the page')) });
    expect(await snapshotTab({ rect, viewport, host: 'h' }, refused)).toEqual({ ok: false, message: expect.stringContaining('Cannot access') });
    expect(refused.wait).not.toHaveBeenCalled();
  });

  test('an offscreen document that never answers is an error', async () => {
    expect(await snapshotTab({ rect, viewport, host: 'h' }, deps({ crop: async () => undefined }))).toMatchObject({ ok: false });
    expect(await snapshotTab({ rect, viewport, host: 'h' }, deps({ ensureOffscreen: async () => Promise.reject(new Error('no doc')) }))).toEqual({
      ok: false,
      message: expect.stringContaining('no doc'),
    });
  });
});
