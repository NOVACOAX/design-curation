import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { recordingFinished, startTabRecording, stopTabRecording, tabNavigated, tabClosed } from '../../extension/src/background/recording.ts';
import type { RecordingDeps } from '../../extension/src/background/recording.ts';
import type { SessionArea } from '../../extension/src/background/panelInits.ts';
import { placeRecordBar, planRecording, RECORD_BAR, showRecordFrame } from '../../extension/src/content/recordFrame.ts';
import { beginRecording } from '../../extension/src/content/recording.ts';
import type { RecordingIo } from '../../extension/src/content/recording.ts';
import {
  captureCrop,
  captureSize,
  createRecorder,
  pickRecorderMime,
  RECORDING_CAP_MS,
  recordingCanvasSize,
  recordingOutcome,
} from '../../extension/src/offscreen/recorder.ts';
import type { RecorderDeps, RunningCapture } from '../../extension/src/offscreen/recorder.ts';
import type { Rect } from '../../extension/src/shared/geometry.ts';
import type { ContentToBg, OffscreenRequest, RecordingResult } from '../../extension/src/shared/messages.ts';

type RecordRequest = Extract<OffscreenRequest, { type: 'record' }>;

const MP4 = 'video/mp4;codecs=avc1.42E01E,mp4a.40.2';
const VP9 = 'video/webm;codecs=vp9,opus';
const VP8 = 'video/webm;codecs=vp8,opus';

describe('pickRecorderMime', () => {
  test('prefers MP4 (H.264 + AAC) when the browser can record it', () => {
    expect(pickRecorderMime(() => true)).toBe(MP4);
  });

  test('falls back to VP9, then VP8, then plain WebM', () => {
    expect(pickRecorderMime(m => m !== MP4)).toBe(VP9);
    expect(pickRecorderMime(m => m === VP8 || m === 'video/webm')).toBe(VP8);
    expect(pickRecorderMime(() => false)).toBe('video/webm');
  });
});

describe('recordingOutcome', () => {
  test('under half a second is a mistake', () => {
    expect(recordingOutcome(0)).toBe('too-short');
    expect(recordingOutcome(499)).toBe('too-short');
    expect(recordingOutcome(500)).toBe('ok');
    expect(recordingOutcome(120_000)).toBe('ok');
  });
});

describe('recordingCanvasSize', () => {
  test('rounds odd sides down to even (H.264 needs even sizes)', () => {
    expect(recordingCanvasSize({ x: 3, y: 5, width: 401, height: 223 })).toEqual({ width: 400, height: 222 });
    expect(recordingCanvasSize({ x: 0, y: 0, width: 400, height: 222 })).toEqual({ width: 400, height: 222 });
  });

  test('never goes below 2', () => {
    expect(recordingCanvasSize({ x: 0, y: 0, width: 1, height: 3 })).toEqual({ width: 2, height: 2 });
  });
});

describe('captureSize', () => {
  test("asks for the tab's real pixel size", () => {
    expect(captureSize({ width: 1440, height: 900 }, 2)).toEqual({ width: 2880, height: 1800 });
    expect(captureSize({ width: 1000, height: 700 }, 1.25)).toEqual({ width: 1250, height: 875 });
  });

  test('keeps the shape when it has to shrink to 4096', () => {
    expect(captureSize({ width: 2560, height: 1440 }, 2)).toEqual({ width: 4096, height: 2304 });
    expect(captureSize({ width: 800, height: 2400 }, 2)).toEqual({ width: 1365, height: 4096 });
  });
});

describe('captureCrop', () => {
  const viewport = { width: 1000, height: 700 };
  const rect = { x: 120, y: 100, width: 361, height: 201 };

  test('a frame the shape of the viewport crops at its scale', () => {
    expect(captureCrop(rect, viewport, { width: 2000, height: 1400 })).toEqual({ x: 240, y: 200, width: 722, height: 402 });
    expect(captureCrop(rect, viewport, { width: 1000, height: 700 })).toEqual(rect);
  });

  test('a letterboxed frame (taller than the page) is offset by the bars', () => {
    // 1000 × 700 fitted into 4096 × 4096: scale 4.096, the page 2867 px tall with 614.4 px of black above it.
    const crop = captureCrop(rect, viewport, { width: 4096, height: 4096 });
    expect(crop).toEqual({ x: 492, y: 1024, width: 1478, height: 823 });
  });

  test('a pillarboxed frame (wider than the page) is offset sideways', () => {
    const crop = captureCrop({ x: 0, y: 0, width: 1000, height: 700 }, viewport, { width: 2400, height: 1400 });
    expect(crop).toEqual({ x: 200, y: 0, width: 2000, height: 1400 });
  });

  test('a viewport with no size crops nothing', () => {
    expect(captureCrop(rect, { width: 0, height: 0 }, { width: 100, height: 100 })).toMatchObject({ width: 0, height: 0 });
  });
});

// --- the frame and its bar

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const viewport = { width: 1000, height: 700 };
const bar = { width: RECORD_BAR.width, height: RECORD_BAR.height };
/** The box with 1 px more on every side: the bar must stay clear of this, so edge rounding can't pull it in. */
const grow = (r: Rect): Rect => ({ x: r.x - 1, y: r.y - 1, width: r.width + 2, height: r.height + 2 });

describe('placeRecordBar', () => {
  test('sits just below the box when there is room', () => {
    const rect = { x: 100, y: 100, width: 300, height: 200 };
    const at = placeRecordBar(rect, bar, viewport)!;
    expect(at.y).toBeGreaterThanOrEqual(rect.y + rect.height + 3);
    expect(at.y + bar.height).toBeLessThanOrEqual(viewport.height);
    expect(intersects({ ...at, ...bar }, rect)).toBe(false);
  });

  test('goes above the box when there is not room below', () => {
    const rect = { x: 100, y: 300, width: 300, height: 390 };
    const at = placeRecordBar(rect, bar, viewport)!;
    expect(at.y + bar.height).toBeLessThanOrEqual(rect.y - 3);
    expect(at.y).toBeGreaterThanOrEqual(0);
    expect(intersects({ ...at, ...bar }, rect)).toBe(false);
  });

  test('stays inside the viewport sideways', () => {
    const rect = { x: 950, y: 100, width: 50, height: 50 };
    const at = placeRecordBar(rect, bar, viewport)!;
    expect(at.x + bar.width).toBeLessThanOrEqual(viewport.width);
    expect(at.x).toBeGreaterThanOrEqual(0);
  });

  test('a box the full height of the page puts the bar in a corner, still clear of the box', () => {
    const left = { x: 0, y: 0, width: 600, height: 700 };
    expect(intersects({ ...placeRecordBar(left, bar, viewport)!, ...bar }, grow(left))).toBe(false);
    const right = { x: 400, y: 0, width: 600, height: 700 };
    expect(intersects({ ...placeRecordBar(right, bar, viewport)!, ...bar }, grow(right))).toBe(false);
  });

  test('never sits flush against the box: at least 1 px clear on every side', () => {
    // Exactly the bar's height free above and below: a bar touching the box edge would put a sub-pixel row of it
    // in the crop, so it goes beside the box instead.
    const rect = { x: 100, y: bar.height, width: 300, height: 700 - 2 * bar.height };
    const at = placeRecordBar(rect, bar, viewport);
    expect(at).not.toBeNull();
    expect(intersects({ ...at!, ...bar }, grow(rect)), JSON.stringify(at)).toBe(false);
  });

  test('a box filling the viewport leaves nowhere: no place, never a fallback inside the box', () => {
    const big = { width: 1440, height: 800 };
    expect(placeRecordBar({ x: 0, y: 0, width: 1440, height: 800 }, bar, big)).toBeNull();
    expect(placeRecordBar({ x: 40, y: 20, width: 1360, height: 770 }, bar, big)).toBeNull();
  });

  test('never intersects the box wherever it is', () => {
    for (let x = 0; x < 1000; x += 97) {
      for (let y = 0; y < 700; y += 61) {
        const rect = { x, y, width: Math.min(260, 1000 - x), height: Math.min(150, 700 - y) };
        const at = placeRecordBar(rect, bar, viewport);
        expect(at, JSON.stringify(rect)).not.toBeNull();
        expect(intersects({ ...at!, ...bar }, grow(rect)), JSON.stringify({ rect, at })).toBe(false);
      }
    }
  });
});

describe('planRecording', () => {
  const big = { width: 1440, height: 800 };
  const inside = (inner: Rect, outer: Rect) =>
    inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

  test('a box with room for the bar is recorded as it is', () => {
    const rect = { x: 100, y: 100, width: 300, height: 200 };
    expect(planRecording(rect, bar, viewport)).toEqual({ rect, bar: placeRecordBar(rect, bar, viewport) });
    const tall = { x: 0, y: 0, width: 600, height: 800 };
    expect(planRecording(tall, bar, big)?.rect).toEqual(tall);
  });

  test('a box with no room anywhere is shrunk so the bar sits outside it, and the bar is clear of the shrunk box', () => {
    for (const rect of [
      { x: 0, y: 0, width: 1440, height: 800 },
      { x: 40, y: 20, width: 1360, height: 770 },
      { x: 0, y: 0, width: 600, height: 800 },
      { x: 0.4, y: 0.6, width: 1439.6, height: 799.4 },
    ]) {
      const plan = planRecording(rect, bar, big);
      expect(plan, JSON.stringify(rect)).not.toBeNull();
      expect(inside(plan!.rect, rect), JSON.stringify(plan)).toBe(true);
      expect(intersects({ ...plan!.bar, ...bar }, grow(plan!.rect)), JSON.stringify(plan)).toBe(false);
      expect(plan!.bar.x).toBeGreaterThanOrEqual(0);
      expect(plan!.bar.y).toBeGreaterThanOrEqual(0);
      expect(plan!.bar.x + bar.width).toBeLessThanOrEqual(big.width);
      expect(plan!.bar.y + bar.height).toBeLessThanOrEqual(big.height);
    }
    // Only the height goes, and only by the bar and a small gap.
    const full = planRecording({ x: 0, y: 0, width: 1440, height: 800 }, bar, big)!;
    expect(full.rect.width).toBe(1440);
    expect(full.rect.height).toBeLessThan(800 - bar.height);
    expect(full.rect.height).toBeGreaterThanOrEqual(800 - bar.height - 8);
  });

  test('a box too small to keep once the bar is made room for is refused', () => {
    expect(planRecording({ x: 0, y: 0, width: 1440, height: 33 }, bar, { width: 1440, height: 33 })).toBeNull();
  });
});

describe('showRecordFrame', () => {
  let roots: ShadowRoot[] = [];
  beforeEach(() => {
    roots = [];
    document.documentElement.querySelectorAll('design-curation-recording').forEach(n => n.remove());
    // The real root is closed; open it for the test so the elements inside can be checked.
    const attach = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
      const root = attach.call(this, { ...init, mode: 'open' });
      roots.push(root);
      return root;
    });
    Object.assign(window, { innerWidth: 1000, innerHeight: 700 });
  });
  afterEach(() => vi.restoreAllMocks());

  /** jsdom has no layout: an element's box is its own inline left/top/width/height, or its nearest placed ancestor's. */
  function box(el: Element): Rect {
    const style = (el as HTMLElement).style;
    if (style?.left) {
      return { x: parseFloat(style.left), y: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) };
    }
    const parent = el.parentElement;
    return parent ? box(parent) : { x: 0, y: 0, width: 0, height: 0 };
  }

  const rect = { x: 200, y: 150, width: 400, height: 250 };
  const barAt = { x: 197, y: 408 };

  test('nothing it adds touches the recorded box', () => {
    const frame = showRecordFrame(rect, barAt, () => {});
    const host = document.querySelector('design-curation-recording')!;
    expect(host).not.toBeNull();
    expect(roots).toHaveLength(1);
    const added = [host, ...roots[0]!.querySelectorAll('*')].filter(el => el.tagName !== 'STYLE');
    expect(added.length).toBeGreaterThan(4);
    for (const el of added) {
      const b = el === host ? { x: 0, y: 0, width: 0, height: 0 } : box(el);
      expect(intersects(b, rect), `${el.tagName}.${el.className} ${JSON.stringify(b)}`).toBe(false);
    }
    // The frame's four edges sit 1–3 px outside the box, all the way round.
    const edges = [...roots[0]!.querySelectorAll('.edge')].map(box);
    expect(edges).toHaveLength(4);
    expect(Math.min(...edges.map(e => e.x))).toBe(rect.x - 3);
    expect(Math.max(...edges.map(e => e.x + e.width))).toBe(rect.x + rect.width + 3);
    // The bar goes where it was placed before the recording started.
    expect(box(roots[0]!.querySelector('.bar')!)).toEqual({ ...barAt, ...RECORD_BAR });
    frame.close();
  });

  test('Stop calls onStop once, and close() removes everything', () => {
    const onStop = vi.fn();
    const frame = showRecordFrame(rect, barAt, onStop);
    const stop = roots[0]!.querySelector('button')!;
    expect(stop.textContent).toMatch(/stop/i);
    stop.click();
    stop.click();
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith('stop');
    frame.close();
    expect(document.querySelector('design-curation-recording')).toBeNull();
  });

  test('an Esc the page makes up (untrusted) is ignored', () => {
    const onStop = vi.fn();
    const frame = showRecordFrame(rect, barAt, onStop);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onStop).not.toHaveBeenCalled();
    frame.close();
  });

  test('Esc anywhere stops, once', () => {
    const onStop = vi.fn();
    // jsdom's events are never trusted; this one stands in for the user's key.
    const frame = showRecordFrame(rect, barAt, onStop, document, () => true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith('escape');
    frame.close();
    // Closed: Esc no longer reaches it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  test('the timer counts up in m:ss', () => {
    vi.useFakeTimers();
    try {
      const frame = showRecordFrame(rect, barAt, () => {});
      const timer = roots[0]!.querySelector('.time')!;
      expect(timer.textContent).toBe('0:00');
      vi.advanceTimersByTime(65_000);
      expect(timer.textContent).toBe('1:05');
      frame.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

// --- the offscreen recorder

const recordRequest = (extra: Partial<RecordRequest> = {}): RecordRequest => ({
  target: 'offscreen',
  type: 'record',
  streamId: 'stream-1',
  rect: { x: 10, y: 10, width: 100, height: 50 },
  viewport: { width: 1000, height: 700 },
  dpr: 2,
  host: 'example.com',
  tabId: 7,
  ...extra,
});

function recorderDeps(durationMs = 3000, extra: Partial<RecorderDeps> = {}) {
  const stopCapture = vi.fn(async () => ({ blob: new Blob(['mp4'], { type: 'video/mp4' }), mime: 'video/mp4', durationMs }));
  let ended: () => void = () => {};
  let capFire: () => void = () => {};
  const deps = {
    capture: vi.fn<RecorderDeps['capture']>(async (_req, onEnded) => {
      ended = onEnded;
      return { stop: stopCapture } satisfies RunningCapture;
    }),
    putMedia: vi.fn<RecorderDeps['putMedia']>(async () => {}),
    newId: () => 'rec-1',
    now: () => new Date(2026, 10, 19, 14, 30, 5),
    setTimer: vi.fn<RecorderDeps['setTimer']>((fire, _ms) => {
      capFire = fire;
      return 1;
    }),
    clearTimer: vi.fn<RecorderDeps['clearTimer']>(),
    finished: vi.fn<RecorderDeps['finished']>(),
    ...extra,
  };
  return { deps, stopCapture, ended: () => ended(), cap: () => capFire() };
}

describe('createRecorder (offscreen)', () => {
  test('records, stores the clip on stop and announces it for the tab', async () => {
    const { deps, stopCapture } = recorderDeps();
    const recorder = createRecorder(deps);
    expect(await recorder.start(recordRequest())).toEqual({ ok: true });
    expect(deps.setTimer).toHaveBeenCalledWith(expect.any(Function), RECORDING_CAP_MS);
    expect(RECORDING_CAP_MS).toBe(120_000);
    await recorder.stop('stop');
    expect(stopCapture).toHaveBeenCalledTimes(1);
    expect(deps.clearTimer).toHaveBeenCalled();
    const fileName = 'recording-example.com-20261119-143005.mp4';
    expect(deps.putMedia).toHaveBeenCalledWith({ id: 'rec-1', blob: expect.any(Blob), mime: 'video/mp4', fileName });
    expect(deps.finished).toHaveBeenCalledWith(7, { ok: true, captureId: 'rec-1', mime: 'video/mp4', fileName, durationMs: 3000, reason: 'stop' });
  });

  test('says whether it is recording, from the moment a start arrives until the clip is announced', async () => {
    const { deps } = recorderDeps();
    const recorder = createRecorder(deps);
    expect(recorder.recording()).toBe(false);
    const starting = recorder.start(recordRequest());
    expect(recorder.recording()).toBe(true);
    await starting;
    expect(recorder.recording()).toBe(true);
    await recorder.stop('stop');
    expect(recorder.recording()).toBe(false);
  });

  test('one recorder at a time: a second start is refused while one runs', async () => {
    const { deps } = recorderDeps();
    const recorder = createRecorder(deps);
    await recorder.start(recordRequest());
    expect(await recorder.start(recordRequest({ tabId: 8 }))).toEqual({ ok: false, message: 'Already recording in another tab.' });
    expect(deps.capture).toHaveBeenCalledTimes(1);
    await recorder.stop('stop');
    // Free again afterwards.
    expect(await recorder.start(recordRequest({ tabId: 8 }))).toEqual({ ok: true });
  });

  test('a recording under half a second is not stored', async () => {
    const { deps } = recorderDeps(499);
    const recorder = createRecorder(deps);
    await recorder.start(recordRequest());
    await recorder.stop('escape');
    expect(deps.putMedia).not.toHaveBeenCalled();
    expect(deps.finished).toHaveBeenCalledWith(7, { ok: false, message: "That recording was under half a second, so it wasn't saved." });
  });

  test('an empty clip is an error, never a blank save', async () => {
    const stop = async () => ({ blob: new Blob([], { type: 'video/mp4' }), mime: 'video/mp4', durationMs: 2000 });
    const { deps } = recorderDeps(2000, { capture: async () => ({ stop }) });
    const recorder = createRecorder(deps);
    await recorder.start(recordRequest());
    await recorder.stop('stop');
    expect(deps.putMedia).not.toHaveBeenCalled();
    expect(vi.mocked(deps.finished).mock.calls[0]![1]).toMatchObject({ ok: false });
  });

  test('stops itself at the 2 minute cap, and when the tab stream ends', async () => {
    const capped = recorderDeps(RECORDING_CAP_MS);
    await createRecorder(capped.deps).start(recordRequest());
    capped.cap();
    await vi.waitFor(() => expect(capped.deps.finished).toHaveBeenCalled());
    expect(vi.mocked(capped.deps.finished).mock.calls[0]![1]).toMatchObject({ ok: true, reason: 'cap' });

    const ended = recorderDeps();
    await createRecorder(ended.deps).start(recordRequest());
    ended.ended();
    await vi.waitFor(() => expect(ended.deps.finished).toHaveBeenCalled());
    expect(vi.mocked(ended.deps.finished).mock.calls[0]![1]).toMatchObject({ ok: true, reason: 'tab-closed' });
  });

  test('stopping twice stores once', async () => {
    const { deps, stopCapture } = recorderDeps();
    const recorder = createRecorder(deps);
    await recorder.start(recordRequest());
    await Promise.all([recorder.stop('stop'), recorder.stop('resize')]);
    expect(stopCapture).toHaveBeenCalledTimes(1);
    expect(deps.finished).toHaveBeenCalledTimes(1);
  });

  test('a stop that arrives while the stream is still opening ends the recording once it opens', async () => {
    let open!: (capture: RunningCapture) => void;
    const stop = vi.fn(async () => ({ blob: new Blob(['x'], { type: 'video/webm' }), mime: 'video/webm', durationMs: 10 }));
    const { deps } = recorderDeps(10, { capture: () => new Promise(resolve => (open = resolve)) });
    const recorder = createRecorder(deps);
    const started = recorder.start(recordRequest());
    await recorder.stop('tab-closed');
    open({ stop });
    expect(await started).toEqual({ ok: true });
    await vi.waitFor(() => expect(deps.finished).toHaveBeenCalled());
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test("never rejects: a stream that won't open, or a failed store, is an answer", async () => {
    const refused = recorderDeps(3000, { capture: async () => Promise.reject(new Error('Permission dismissed')) });
    const recorder = createRecorder(refused.deps);
    expect(await recorder.start(recordRequest())).toEqual({ ok: false, message: "Couldn't start recording: Permission dismissed" });
    // A failed start leaves the recorder free.
    expect(await createRecorder(recorderDeps().deps).start(recordRequest())).toEqual({ ok: true });

    const storeFails = recorderDeps(3000, { putMedia: async () => Promise.reject(new Error('quota')) });
    const r2 = createRecorder(storeFails.deps);
    await r2.start(recordRequest());
    await r2.stop('stop');
    expect(vi.mocked(storeFails.deps.finished).mock.calls[0]![1]).toEqual({ ok: false, message: expect.stringContaining('quota') });
  });
});

// --- the content script's side

describe('beginRecording (content)', () => {
  const rect = { x: 20, y: 30, width: 200, height: 100 };

  function io(reply: unknown, extra: Partial<RecordingIo> = {}) {
    const frame = { close: vi.fn(), reveal: vi.fn() };
    let stopFrame: (reason: 'stop' | 'escape') => void = () => {};
    const sent: ContentToBg[] = [];
    const value: RecordingIo = {
      win: Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2 }) as unknown as Window,
      host: 'example.com',
      send: vi.fn(async (message: ContentToBg) => {
        sent.push(message);
        if (message.type === 'record-start') {
          if (reply instanceof Error) throw reply;
          return reply;
        }
        return undefined;
      }),
      showFrame: vi.fn((_rect, _bar, onStop) => {
        stopFrame = onStop;
        return frame;
      }),
      onGivenUp: vi.fn(),
      ...extra,
    };
    return { io: value, frame, sent, stop: (reason: 'stop' | 'escape') => stopFrame(reason) };
  }

  test('asks the worker with the box, the viewport and the host, and shows the frame only once it says yes', async () => {
    const t = io({ ok: true });
    const started = await beginRecording(rect, t.io);
    expect(started.ok).toBe(true);
    expect(t.sent[0]).toEqual({ type: 'record-start', rect, viewport: { width: 1280, height: 720 }, dpr: 2, host: 'example.com' });
    expect(t.io.showFrame).toHaveBeenCalledWith(rect, placeRecordBar(rect, RECORD_BAR, { width: 1280, height: 720 }), expect.any(Function));
  });

  test('a box with no room for the bar is shrunk before the recording starts; the frame and the crop use the same box', async () => {
    const t = io({ ok: true });
    Object.assign(t.io.win, { innerWidth: 1440, innerHeight: 800 });
    const full = { x: 0, y: 0, width: 1440, height: 800 };
    await beginRecording(full, t.io);
    const sent = t.sent[0] as Extract<ContentToBg, { type: 'record-start' }>;
    expect(sent.rect.height).toBeLessThan(800);
    const [framed, at] = vi.mocked(t.io.showFrame).mock.calls[0]!;
    expect(framed).toEqual(sent.rect);
    expect(intersects({ ...at, ...RECORD_BAR }, grow(sent.rect))).toBe(false);
  });

  test('a box too small to keep once the bar has room is refused before anything starts', async () => {
    const t = io({ ok: true });
    Object.assign(t.io.win, { innerWidth: 1440, innerHeight: 33 });
    const result = await beginRecording({ x: 0, y: 0, width: 1440, height: 33 }, t.io);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/stop bar/i) });
    expect(t.sent).toEqual([]);
    expect(t.io.showFrame).not.toHaveBeenCalled();
  });

  test('no frame without a recorder behind it: a refusal or a failed send is a message to show', async () => {
    const refused = io({ ok: false, message: 'Already recording in another tab.' });
    expect(await beginRecording(rect, refused.io)).toEqual({ ok: false, message: 'Already recording in another tab.' });
    expect(refused.io.showFrame).not.toHaveBeenCalled();

    const failed = io(new Error('activeTab not granted'));
    expect(await beginRecording(rect, failed.io)).toEqual({ ok: false, message: "Couldn't start recording: activeTab not granted" });
    expect(failed.io.showFrame).not.toHaveBeenCalled();

    const silent = io(undefined);
    expect(await beginRecording(rect, silent.io)).toMatchObject({ ok: false });
  });

  test('Stop or Esc removes the frame and asks the worker to stop, with the reason', async () => {
    const t = io({ ok: true });
    await beginRecording(rect, t.io);
    t.stop('escape');
    expect(t.frame.close).toHaveBeenCalled();
    expect(t.sent).toContainEqual({ type: 'record-stop', reason: 'escape' });
  });

  test('a window resize stops the recording once', async () => {
    const t = io({ ok: true });
    await beginRecording(rect, t.io);
    t.io.win.dispatchEvent(new Event('resize'));
    t.io.win.dispatchEvent(new Event('resize'));
    expect(t.sent.filter(m => m.type === 'record-stop')).toEqual([{ type: 'record-stop', reason: 'resize' }]);
  });

  test('gives up waiting when the recording never comes back after Stop', async () => {
    vi.useFakeTimers();
    try {
      const t = io({ ok: true });
      const started = await beginRecording(rect, t.io);
      t.stop('stop');
      vi.advanceTimersByTime(29_000);
      expect(t.io.onGivenUp).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);
      expect(t.io.onGivenUp).toHaveBeenCalledTimes(1);

      // close() (the result arrived) cancels the wait.
      const t2 = io({ ok: true });
      const s2 = await beginRecording(rect, t2.io);
      t2.stop('stop');
      if (s2.ok) s2.recording.close();
      vi.advanceTimersByTime(60_000);
      expect(t2.io.onGivenUp).not.toHaveBeenCalled();
      expect(started.ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// --- the service worker's side

function fakeArea(): SessionArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get(key) {
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

function swDeps(extra: Partial<Omit<RecordingDeps, 'area'>> = {}, area = fakeArea()) {
  const deps = {
    area,
    streamIdFor: vi.fn<RecordingDeps['streamIdFor']>(async () => 'stream-9'),
    ensureOffscreen: vi.fn<RecordingDeps['ensureOffscreen']>(async () => {}),
    toOffscreen: vi.fn<RecordingDeps['toOffscreen']>(async request => (request.type === 'record-status' ? { recording: true } : { ok: true })),
    focusTab: vi.fn<RecordingDeps['focusTab']>(async () => {}),
    toTab: vi.fn<RecordingDeps['toTab']>(async () => ({ handled: true })),
    openSavePage: vi.fn<RecordingDeps['openSavePage']>(async () => {}),
    notify: vi.fn<RecordingDeps['notify']>(),
    now: () => 1000,
    ...extra,
  };
  return deps;
}

const tab = { id: 7, url: 'https://example.com/work#top', title: 'Work' };
const startMessage = {
  type: 'record-start' as const,
  rect: { x: 1, y: 2, width: 300, height: 200 },
  viewport: { width: 1280, height: 720 },
  dpr: 2,
  host: 'example.com',
};
const okResult: RecordingResult = { ok: true, captureId: 'rec-1', mime: 'video/mp4', fileName: 'r.mp4', durationMs: 3000, reason: 'stop' };

describe('startTabRecording (worker)', () => {
  test('gets a stream ID for the tab only now, and has the offscreen document record it', async () => {
    const deps = swDeps();
    expect(await startTabRecording(tab, startMessage, deps)).toEqual({ ok: true });
    expect(deps.streamIdFor).toHaveBeenCalledWith(7);
    expect(deps.toOffscreen).toHaveBeenCalledWith({
      target: 'offscreen',
      type: 'record',
      streamId: 'stream-9',
      rect: startMessage.rect,
      viewport: startMessage.viewport,
      dpr: 2,
      host: 'example.com',
      tabId: 7,
    });
  });

  test('another tab already recording: refused, and that tab is brought to the front', async () => {
    const deps = swDeps();
    await startTabRecording(tab, startMessage, deps);
    const other = { id: 8, url: 'https://other.com/', title: 'Other' };
    expect(await startTabRecording(other, startMessage, deps)).toEqual({ ok: false, message: 'Already recording in another tab.' });
    expect(deps.focusTab).toHaveBeenCalledWith(7);
    expect(deps.streamIdFor).toHaveBeenCalledTimes(1);
  });

  test('no stream (no activeTab grant) or a recorder that refuses: an error, and nothing is left recording', async () => {
    const noGrant = swDeps({ streamIdFor: async () => Promise.reject(new Error('Extension has not been invoked for the current page')) });
    expect(await startTabRecording(tab, startMessage, noGrant)).toEqual({
      ok: false,
      message: "Couldn't start recording: Extension has not been invoked for the current page",
    });
    expect(await startTabRecording({ ...tab, id: 8 }, startMessage, swDeps({}, noGrant.area))).toEqual({ ok: true });

    const refused = swDeps({ toOffscreen: async () => ({ ok: false, message: "Couldn't start recording: Permission denied" }) });
    expect(await startTabRecording(tab, startMessage, refused)).toEqual({ ok: false, message: "Couldn't start recording: Permission denied" });
    expect(await startTabRecording({ ...tab, id: 8 }, startMessage, swDeps({}, refused.area))).toEqual({ ok: true });
  });
});

describe('a recording lock that outlived its recorder (worker)', () => {
  const other = { tabId: 8, tabUrl: 'https://other.com/', pageTitle: 'Other', host: 'other.com' };
  const status = (recording: unknown) =>
    vi.fn<RecordingDeps['toOffscreen']>(async request => (request.type === 'record-status' ? recording : { ok: true }));

  test('older than the cap plus 30 s: cleared, and this recording starts', async () => {
    const deps = swDeps({ now: () => RECORDING_CAP_MS + 30_001 });
    deps.area.data.set('recording', { ...other, startedAt: 0 });
    expect(await startTabRecording(tab, startMessage, deps)).toEqual({ ok: true });
    expect(deps.focusTab).not.toHaveBeenCalled();
    expect(deps.area.data.get('recording')).toMatchObject({ tabId: 7 });
  });

  test('the offscreen document says it is not recording (or is gone, or says nothing): cleared, and this one starts', async () => {
    for (const answer of [{ recording: false }, undefined]) {
      const deps = swDeps({ now: () => 60_000, toOffscreen: status(answer) });
      deps.area.data.set('recording', { ...other, startedAt: 1000 });
      expect(await startTabRecording(tab, startMessage, deps), JSON.stringify(answer)).toEqual({ ok: true });
      expect(deps.toOffscreen).toHaveBeenCalledWith({ target: 'offscreen', type: 'record-status' });
      expect(deps.focusTab).not.toHaveBeenCalled();
    }
    const gone = swDeps({
      now: () => 60_000,
      toOffscreen: vi.fn<RecordingDeps['toOffscreen']>(async request => {
        if (request.type === 'record-status') throw new Error('Could not establish connection. Receiving end does not exist.');
        return { ok: true };
      }),
    });
    gone.area.data.set('recording', { ...other, startedAt: 1000 });
    expect(await startTabRecording(tab, startMessage, gone)).toEqual({ ok: true });

    // The same tab's own stuck lock is cleared the same way.
    const same = swDeps({ now: () => 60_000, toOffscreen: status({ recording: false }) });
    same.area.data.set('recording', { tabId: 7, tabUrl: tab.url, pageTitle: 'Work', host: 'example.com', startedAt: 1000 });
    expect(await startTabRecording(tab, startMessage, same)).toEqual({ ok: true });
  });

  test('still recording: refused, and that tab is brought to the front', async () => {
    const deps = swDeps({ now: () => 60_000, toOffscreen: status({ recording: true }) });
    deps.area.data.set('recording', { ...other, startedAt: 1000 });
    expect(await startTabRecording(tab, startMessage, deps)).toEqual({ ok: false, message: 'Already recording in another tab.' });
    expect(deps.focusTab).toHaveBeenCalledWith(8);
    expect(deps.area.data.get('recording')).toMatchObject({ tabId: 8 });
  });

  test('a recording still starting (its recorder not yet asked) is never taken for stale', async () => {
    const deps = swDeps({ now: () => 2000, toOffscreen: status({ recording: false }) });
    deps.area.data.set('recording', { ...other, startedAt: 1000 });
    expect(await startTabRecording(tab, startMessage, deps)).toEqual({ ok: false, message: 'Already recording in another tab.' });
  });

  test("a failed start only clears its own lock, never another tab's that replaced it", async () => {
    const deps = swDeps();
    vi.mocked(deps.toOffscreen).mockImplementation(async request => {
      if (request.type !== 'record') return { recording: true };
      deps.area.data.set('recording', { ...other, startedAt: 2000 }); // another tab's start won the race
      return { ok: false, message: "Couldn't start recording: Permission denied" };
    });
    expect(await startTabRecording(tab, startMessage, deps)).toMatchObject({ ok: false });
    expect(deps.area.data.get('recording')).toEqual({ ...other, startedAt: 2000 });

    const throwing = swDeps({ streamIdFor: async () => {
      throwing.area.data.set('recording', { ...other, startedAt: 2000 });
      throw new Error('no grant');
    } });
    expect(await startTabRecording(tab, startMessage, throwing)).toMatchObject({ ok: false });
    expect(throwing.area.data.get('recording')).toEqual({ ...other, startedAt: 2000 });
  });
});

describe('stopping and finishing (worker)', () => {
  test('only the recording tab can stop it', async () => {
    const deps = swDeps();
    await startTabRecording(tab, startMessage, deps);
    await stopTabRecording(8, 'stop', deps);
    expect(deps.toOffscreen).toHaveBeenCalledTimes(1);
    await stopTabRecording(7, 'escape', deps);
    expect(deps.toOffscreen).toHaveBeenLastCalledWith({ target: 'offscreen', type: 'record-stop', reason: 'escape' });
  });

  test('closing the tab, or navigating it (not just its hash), stops the recording', async () => {
    const deps = swDeps();
    await startTabRecording(tab, startMessage, deps);
    await tabNavigated(7, 'https://example.com/work#other', deps);
    await tabNavigated(8, 'https://elsewhere.com/', deps);
    expect(deps.toOffscreen).toHaveBeenCalledTimes(1);
    await tabNavigated(7, 'https://example.com/next', deps);
    expect(deps.toOffscreen).toHaveBeenLastCalledWith({ target: 'offscreen', type: 'record-stop', reason: 'navigated' });

    const closing = swDeps();
    await startTabRecording(tab, startMessage, closing);
    await tabClosed(7, closing);
    expect(closing.toOffscreen).toHaveBeenLastCalledWith({ target: 'offscreen', type: 'record-stop', reason: 'tab-closed' });
  });

  test("a finished recording goes to the tab's content script, which opens the panel", async () => {
    const deps = swDeps();
    await startTabRecording(tab, startMessage, deps);
    await recordingFinished(7, okResult, deps);
    expect(deps.toTab).toHaveBeenCalledWith(7, { type: 'recording-finished', result: okResult });
    expect(deps.openSavePage).not.toHaveBeenCalled();
    // The tab is free to record again.
    expect(await startTabRecording(tab, startMessage, deps)).toEqual({ ok: true });
  });

  test('a tab that was closed, or whose page no longer knows the recording, gets save.html with the clip', async () => {
    const deps = swDeps();
    await startTabRecording(tab, startMessage, deps);
    await tabClosed(7, deps);
    await recordingFinished(7, { ...okResult, reason: 'tab-closed' }, deps);
    expect(deps.toTab).not.toHaveBeenCalled();
    expect(deps.openSavePage).toHaveBeenCalledWith('rec-1');
    expect(deps.area.data.get('save:rec-1')).toEqual({ kind: 'recording', tabUrl: tab.url, pageTitle: 'Work', captureId: 'rec-1', mime: 'video/mp4' });

    const navigated = swDeps({ toTab: async () => ({ handled: false }) });
    await startTabRecording(tab, startMessage, navigated);
    await recordingFinished(7, okResult, navigated);
    expect(navigated.openSavePage).toHaveBeenCalledWith('rec-1');

    const gone = swDeps({ toTab: async () => Promise.reject(new Error('Receiving end does not exist')) });
    await startTabRecording(tab, startMessage, gone);
    await recordingFinished(7, okResult, gone);
    expect(gone.openSavePage).toHaveBeenCalledWith('rec-1');
  });

  test('carried notes travel to save.html too', async () => {
    const deps = swDeps();
    deps.area.data.set('carry:7', { note: 'that easing', category: 'videography', for: 'recording', at: 1000 });
    await startTabRecording(tab, startMessage, deps);
    await tabClosed(7, deps);
    await recordingFinished(7, okResult, deps);
    expect(deps.area.data.get('save:rec-1')).toMatchObject({ carry: { note: 'that easing', category: 'videography' } });
    expect(deps.area.data.has('carry:7')).toBe(false);
  });

  test('a failed recording with no page to show it becomes a notification, and drops any carried notes', async () => {
    const deps = swDeps();
    deps.area.data.set('carry:7', { note: 'n', category: 'motion', for: 'recording' });
    await startTabRecording(tab, startMessage, deps);
    await tabClosed(7, deps);
    await recordingFinished(7, { ok: false, message: "That recording was under half a second, so it wasn't saved." }, deps);
    expect(deps.notify).toHaveBeenCalledWith("That recording was under half a second, so it wasn't saved.");
    expect(deps.openSavePage).not.toHaveBeenCalled();
    expect(deps.area.data.has('carry:7')).toBe(false);
  });
});
