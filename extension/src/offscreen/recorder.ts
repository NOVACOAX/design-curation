// The offscreen document's recorder: opens the tab's stream, crops each frame to the chosen box on a canvas and
// records the canvas with the tab's audio. `createRecorder` holds the rules (one at a time, the 2 minute cap, short
// clips refused) with the browser parts injected so it runs in tests; `captureTab` is the browser part.
import { cropRect } from '../shared/geometry.ts';
import type { Rect, Viewport } from '../shared/geometry.ts';
import { fileNameFor } from '../shared/mediaPlan.ts';
import type { StoredMedia } from '../shared/mediaStore.ts';
import { RECORDING_CAP_MS } from '../shared/messages.ts';
import type { OffscreenRequest, RecordingResult, RecordStartReply, RecordStopReason } from '../shared/messages.ts';
import { startTicks } from './ticker.ts';

type RecordRequest = Extract<OffscreenRequest, { type: 'record' }>;

/** The recorder stops itself here; the timer in the page is only for show. */
export { RECORDING_CAP_MS };
const MIN_RECORDING_MS = 500;

const MIME_PREFERENCE = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

/** MP4 (H.264 + AAC) when the browser can record it, otherwise WebM: VP9, then VP8, then whatever WebM it has. */
export function pickRecorderMime(isTypeSupported: (mime: string) => boolean): string {
  return MIME_PREFERENCE.find(mime => isTypeSupported(mime)) ?? 'video/webm';
}

/** Anything under half a second is taken as a mistake and not saved. */
export function recordingOutcome(durationMs: number): 'too-short' | 'ok' {
  return durationMs < MIN_RECORDING_MS ? 'too-short' : 'ok';
}

/** Tab capture's largest frame side. */
const MAX_CAPTURE_SIDE = 4096;

/**
 * The frame size to ask tab capture for: the tab's real pixels (viewport × devicePixelRatio), shrunk to fit 4096 if
 * need be, keeping its shape. Chrome sends frames at the size asked for, so a bigger request only upscales, and a
 * request of another shape is letterboxed.
 */
export function captureSize(viewport: Viewport, dpr: number): { width: number; height: number } {
  const width = viewport.width * dpr;
  const height = viewport.height * dpr;
  const fit = Math.min(1, MAX_CAPTURE_SIDE / Math.max(width, height, 1));
  return { width: Math.max(2, Math.round(width * fit)), height: Math.max(2, Math.round(height * fit)) };
}

/**
 * Where `rect` (CSS px in `viewport`) is in a captured frame (device px). The page is fitted into the frame keeping
 * its shape, centred, so a frame of another shape has bars to skip. The scale comes from the frame, not from
 * devicePixelRatio (ruling R12): the capture can be another size than viewport × devicePixelRatio.
 */
export function captureCrop(rect: Rect, viewport: Viewport, frame: { width: number; height: number }): Rect {
  if (!(viewport.width > 0 && viewport.height > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(frame.width / viewport.width, frame.height / viewport.height);
  const barX = (frame.width - viewport.width * scale) / 2 / scale;
  const barY = (frame.height - viewport.height * scale) / 2 / scale;
  return cropRect({ ...rect, x: rect.x + barX, y: rect.y + barY }, scale, frame.width, frame.height);
}

/** The canvas for a crop in device px: each side rounded down to even, since H.264 needs that (ruling R5). */
export function recordingCanvasSize(crop: Rect): { width: number; height: number } {
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return { width: even(crop.width), height: even(crop.height) };
}

/** A recording under way. `stop` ends it, frees the stream and resolves with the clip. */
export type RunningCapture = { stop: () => Promise<{ blob: Blob; mime: string; durationMs: number }> };

export type RecorderDeps = {
  /** Opens the stream and starts recording; `onEnded` is called if the tab's stream ends by itself. */
  capture: (request: RecordRequest, onEnded: () => void) => Promise<RunningCapture>;
  putMedia: (media: Omit<StoredMedia, 'created'>) => Promise<void>;
  newId: () => string;
  now: () => Date;
  setTimer: (fire: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** Announces how the recording for `tabId` ended. Called once per recording that started. */
  finished: (tabId: number, result: RecordingResult) => void;
};

const TOO_SHORT = "That recording was under half a second, so it wasn't saved.";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Current = {
  tabId: number;
  host: string;
  capture: RunningCapture | null;
  /** A stop that came while the stream was still opening. */
  pendingStop?: RecordStopReason;
  stopping: boolean;
  timer?: unknown;
};

/** One recorder for the whole browser. Neither `start` nor `stop` rejects. */
export function createRecorder(deps: RecorderDeps): {
  start: (request: RecordRequest) => Promise<RecordStartReply>;
  stop: (reason: RecordStopReason) => Promise<void>;
  /** Whether a recording is starting or running here (the worker asks, to spot a lock left by a lost recorder). */
  recording: () => boolean;
} {
  let current: Current | null = null;

  async function start(request: RecordRequest): Promise<RecordStartReply> {
    if (current) return { ok: false, message: 'Already recording in another tab.' };
    const mine: Current = { tabId: request.tabId, host: request.host, capture: null, stopping: false };
    current = mine;
    try {
      mine.capture = await deps.capture(request, () => void stop('tab-closed'));
    } catch (error) {
      current = null;
      return { ok: false, message: `Couldn't start recording: ${message(error)}` };
    }
    mine.timer = deps.setTimer(() => void stop('cap'), RECORDING_CAP_MS);
    if (mine.pendingStop) void stop(mine.pendingStop);
    return { ok: true };
  }

  async function stop(reason: RecordStopReason): Promise<void> {
    const mine = current;
    if (!mine || mine.stopping) return;
    if (!mine.capture) {
      mine.pendingStop ??= reason;
      return;
    }
    mine.stopping = true;
    deps.clearTimer(mine.timer);
    let result: RecordingResult;
    try {
      const clip = await mine.capture.stop();
      if (recordingOutcome(clip.durationMs) === 'too-short') {
        result = { ok: false, message: TOO_SHORT };
      } else if (clip.blob.size === 0) {
        result = { ok: false, message: 'The recording came out empty, so it wasn\'t saved. Try again.' };
      } else {
        const captureId = deps.newId();
        const fileName = fileNameFor('recording', mine.host, clip.mime, deps.now());
        await deps.putMedia({ id: captureId, blob: clip.blob, mime: clip.mime, fileName });
        result = { ok: true, captureId, mime: clip.mime, fileName, durationMs: Math.round(clip.durationMs), reason };
      }
    } catch (error) {
      result = { ok: false, message: `Couldn't save the recording: ${message(error)}` };
    }
    current = null;
    deps.finished(mine.tabId, result);
  }

  return { start, stop, recording: () => current !== null };
}

/** Resolves once the video has a frame, so its size is known. */
function firstFrame(video: HTMLVideoElement): Promise<void> {
  if (video.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the tab's picture never arrived.")), 5000);
    video.addEventListener(
      'resize',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Frames drawn per second. The offscreen document is never rendered, so requestVideoFrameCallback and
 * requestAnimationFrame never fire there (a real recording got one frame); a timer does. The timer runs in a
 * worker (ticker.ts), since the page's own timers are throttled once the document has been hidden a while.
 */
const FPS = 30;

/** The frame clock's worker. Kept as one literal `new Worker(new URL(…))` so Vite builds and links the file. */
const tickerWorker = () => new Worker(new URL('./ticker.worker.ts', import.meta.url), { type: 'module' });

/**
 * Opens tab stream `request.streamId` at the tab's real pixel size, draws `request.rect` of each frame to a canvas
 * and records the canvas at 30 fps with the tab's audio, which also plays on through an AudioContext because tab
 * capture mutes the tab.
 */
export async function captureTab(request: RecordRequest, onEnded: () => void): Promise<RunningCapture> {
  const source = { chromeMediaSource: 'tab', chromeMediaSourceId: request.streamId };
  const size = captureSize(request.viewport, request.dpr);
  // Chrome's tab capture still takes the legacy `mandatory` constraints, which the DOM types don't know.
  const constraints = {
    video: { mandatory: { ...source, maxWidth: size.width, maxHeight: size.height, maxFrameRate: FPS } },
    audio: { mandatory: source },
  } as unknown as MediaStreamConstraints;
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const cleanups: (() => void)[] = [() => stream.getTracks().forEach(track => track.stop())];
  const cleanUp = () => {
    for (const run of cleanups.splice(0)) {
      try {
        run();
      } catch {
        // Keep freeing the rest.
      }
    }
  };

  try {
    const video = document.createElement('video');
    video.muted = true; // the AudioContext plays the sound; the element must not play it twice
    video.srcObject = new MediaStream(stream.getVideoTracks());
    await video.play();
    await firstFrame(video);

    const crop = captureCrop(request.rect, request.viewport, { width: video.videoWidth, height: video.videoHeight });
    if (crop.width < 2 || crop.height < 2) throw new Error('the area is empty or off the screen.');
    const out = recordingCanvasSize(crop);
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error("the browser couldn't draw the frames.");

    const draw = () => context.drawImage(video, crop.x, crop.y, out.width, out.height, 0, 0, out.width, out.height);
    draw();
    cleanups.push(startTicks(tickerWorker, draw, 1000 / FPS));

    const audio = new AudioContext();
    cleanups.push(() => void audio.close().catch(() => {}));
    if (stream.getAudioTracks().length > 0) audio.createMediaStreamSource(stream).connect(audio.destination);
    // A context made without a user gesture can start suspended, and the user would hear nothing from the tab.
    await audio.resume().catch(() => {});

    const frames = canvas.captureStream(FPS);
    cleanups.push(() => frames.getTracks().forEach(track => track.stop()));
    const mixed = new MediaStream([...frames.getVideoTracks(), ...stream.getAudioTracks()]);
    const mimeType = pickRecorderMime(mime => MediaRecorder.isTypeSupported(mime));
    const mime = mimeType.split(';')[0]!;
    const recorder = new MediaRecorder(mixed, { mimeType, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', event => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    const started = new Promise<void>(resolve => recorder.addEventListener('start', () => resolve(), { once: true }));
    const stopped = new Promise<void>(resolve => recorder.addEventListener('stop', () => resolve(), { once: true }));
    // A timeslice, so a crash loses at most the last second.
    recorder.start(1000);
    await started;
    const startedAt = performance.now();
    stream.getVideoTracks()[0]?.addEventListener('ended', onEnded, { once: true });

    return {
      stop: async () => {
        const durationMs = performance.now() - startedAt;
        try {
          if (recorder.state !== 'inactive') recorder.stop();
          await stopped;
        } finally {
          cleanUp();
        }
        return { blob: new Blob(chunks, { type: mime }), mime, durationMs };
      },
    };
  } catch (error) {
    cleanUp();
    throw error;
  }
}
