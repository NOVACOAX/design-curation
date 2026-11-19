// The content script's side of a recording: asking the worker to start one, the frame while it runs, and asking it
// to stop on Stop, Esc or a resize or zoom. The result comes back separately (`recording-finished`). The browser
// calls are injected so this runs in jsdom.
import type { Rect } from '../shared/geometry.ts';
import type { ContentToBg, RecordStartReply } from '../shared/messages.ts';
import { planRecording, RECORD_BAR } from './recordFrame.ts';
import type { RecordFrame } from './recordFrame.ts';

/** How long to wait for the clip after Stop before freeing the tab. A late clip still opens in save.html. */
const GIVE_UP_MS = 30_000;

export type RecordingIo = {
  win: Window;
  /** The page's bare hostname, which names the file. */
  host: string;
  send: (message: ContentToBg) => Promise<unknown>;
  showFrame: (rect: Rect, barAt: { x: number; y: number }, onStop: (reason: 'stop' | 'escape') => void) => RecordFrame;
  /** The clip never came back after Stop. */
  onGivenUp: () => void;
};

export type ActiveRecording = {
  /** Brings the frame to the user's attention (a second record trigger). */
  reveal(): void;
  /** Takes everything down; the result has arrived. */
  close(): void;
};

const failure = (error: unknown) => `Couldn't start recording: ${error instanceof Error ? error.message : String(error)}`;

const NO_ROOM = "Couldn't start recording: there's no room for the Stop bar outside that area. Drag a slightly smaller box.";

/**
 * Starts recording `chosen` (CSS px, every overlay of ours already gone). Where the Stop bar goes is settled first:
 * a box with no room for it outside is shrunk, and the smaller box is what gets recorded and framed. The frame goes
 * up only once the worker says a recorder is running, so there is never a frame with nothing recording behind it.
 * Never rejects.
 */
export async function beginRecording(chosen: Rect, io: RecordingIo): Promise<{ ok: true; recording: ActiveRecording } | { ok: false; message: string }> {
  const { win } = io;
  const viewport = { width: win.innerWidth, height: win.innerHeight };
  const plan = planRecording(chosen, RECORD_BAR, viewport);
  if (!plan) return { ok: false, message: NO_ROOM };
  const { rect } = plan;
  let reply: RecordStartReply | undefined;
  try {
    const start: ContentToBg = { type: 'record-start', rect, viewport, dpr: win.devicePixelRatio, host: io.host };
    reply = (await io.send(start)) as RecordStartReply | undefined;
  } catch (error) {
    return { ok: false, message: failure(error) };
  }
  if (!reply) return { ok: false, message: "Couldn't start recording: the extension didn't answer. Try again." };
  if (!reply.ok) return reply;

  let frame: RecordFrame | null = null;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  // A changed window size or zoom would crop the wrong place: stop with what there is.
  const zoom = win.matchMedia?.(`(resolution: ${win.devicePixelRatio}dppx)`);
  const onResize = () => stop('resize');

  const detach = () => {
    frame?.close();
    frame = null;
    win.removeEventListener('resize', onResize);
    zoom?.removeEventListener('change', onResize);
  };

  function stop(reason: 'stop' | 'escape' | 'resize'): void {
    if (!frame) return;
    detach();
    io.send({ type: 'record-stop', reason }).catch(error => console.error('Design Curation could not stop the recording', error));
    giveUp = setTimeout(io.onGivenUp, GIVE_UP_MS);
  }

  frame = io.showFrame(rect, plan.bar, stop);
  win.addEventListener('resize', onResize);
  zoom?.addEventListener('change', onResize);

  return {
    ok: true,
    recording: {
      reveal: () => frame?.reveal(),
      close: () => {
        clearTimeout(giveUp);
        detach();
      },
    },
  };
}
