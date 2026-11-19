// The service worker's side of a recording: getting the tab's stream ID, one recording at a time across tabs,
// stopping it when its tab closes or navigates, and sending the clip to the tab's panel, or to save.html when the
// tab can't show one. The worker can be stopped during a 2 minute recording, so what's running is kept in
// chrome.storage.session, never in a module variable. The chrome calls are injected so this can be tested.
import { RECORDING_CAP_MS } from '../shared/messages.ts';
import type { BgToContent, ContentToBg, OffscreenRequest, PanelInit, RecordingResult, RecordStartReply, RecordStopReason } from '../shared/messages.ts';
import { dropCarry, saveInitKey, takeCarry, withCarry } from './panelInits.ts';
import type { SessionArea } from './panelInits.ts';

type RecordStart = Extract<ContentToBg, { type: 'record-start' }>;

/** The recording under way. `closed` is set once its tab has gone, so the clip goes straight to save.html. */
type Active = { tabId: number; tabUrl: string; pageTitle: string; host: string; startedAt: number; closed?: boolean };

const KEY = 'recording';

/** A lock this old can't be a recording: the recorder stops itself at the cap. */
const STALE_AFTER_MS = RECORDING_CAP_MS + 30_000;
/**
 * A lock younger than this may be a recording still starting (the offscreen document not yet asked), so only an
 * older one is checked with the offscreen document.
 */
const START_GRACE_MS = 15_000;

export type RecordingDeps = {
  area: SessionArea;
  /** `chrome.tabCapture.getMediaStreamId` for the tab. IDs expire within seconds, so only ask when starting. */
  streamIdFor: (tabId: number) => Promise<string>;
  ensureOffscreen: () => Promise<void>;
  /** Sends to the offscreen document; resolves with its answer (undefined when it gave none). */
  toOffscreen: (request: OffscreenRequest) => Promise<unknown>;
  /** Brings a tab and its window to the front. */
  focusTab: (tabId: number) => Promise<void>;
  /** Sends to the tab's top frame; rejects when no content script is there. */
  toTab: (tabId: number, message: BgToContent) => Promise<unknown>;
  /** Opens save.html for the clip in a new tab. */
  openSavePage: (captureId: string) => Promise<void>;
  notify: (message: string) => void;
  now: () => number;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const withoutHash = (url: string) => url.split('#')[0];

async function active(area: SessionArea): Promise<Active | null> {
  return ((await area.get(KEY))[KEY] as Active | undefined) ?? null;
}

/** Clears the lock only while it is still `mine`: another tab's recording that replaced it is left alone. */
async function release(area: SessionArea, mine: Active): Promise<void> {
  const now = await active(area);
  if (now && now.tabId === mine.tabId && now.startedAt === mine.startedAt) await area.remove(KEY);
}

/** Whether the offscreen document has a recorder starting or running. No document, or no answer, is no. */
async function offscreenRecording(deps: RecordingDeps): Promise<boolean> {
  try {
    const reply = (await deps.toOffscreen({ target: 'offscreen', type: 'record-status' })) as { recording?: boolean } | undefined;
    return reply?.recording === true;
  } catch {
    return false;
  }
}

/**
 * A lock whose recorder is gone: past the cap, or (once past starting) the offscreen document isn't recording. A
 * crashed or recreated offscreen document never sends `record-finished`, and its lock would refuse every later
 * recording until Chrome restarted.
 */
async function isStale(running: Active, deps: RecordingDeps): Promise<boolean> {
  const age = deps.now() - running.startedAt;
  if (age > STALE_AFTER_MS) return true;
  if (age < START_GRACE_MS) return false;
  return !(await offscreenRecording(deps));
}

/**
 * Starts recording `request.rect` of `tab`, the tab that asked. Refused while any tab is recording; when that's
 * another tab, it's brought to the front. Never rejects: anything that goes wrong is an `ok: false` to show.
 */
export async function startTabRecording(
  tab: { id: number; url?: string; title?: string },
  request: RecordStart,
  deps: RecordingDeps,
): Promise<RecordStartReply> {
  const { area } = deps;
  let entry: Active;
  try {
    const found = await active(area);
    const running = found && (await isStale(found, deps)) ? null : found;
    if (found && !running) await release(area, found);
    if (running) {
      if (running.tabId === tab.id) return { ok: false, message: 'Already recording in this tab.' };
      await deps.focusTab(running.tabId).catch(() => {});
      return { ok: false, message: 'Already recording in another tab.' };
    }
    // Kept before the recorder starts, so a tab closed while it starts still stops it.
    entry = { tabId: tab.id, tabUrl: tab.url ?? '', pageTitle: tab.title ?? '', host: request.host, startedAt: deps.now() };
    await area.set({ [KEY]: entry });
  } catch (error) {
    return { ok: false, message: `Couldn't start recording: ${message(error)}` };
  }
  try {
    const streamId = await deps.streamIdFor(tab.id);
    await deps.ensureOffscreen();
    const { rect, viewport, dpr, host } = request;
    const record: OffscreenRequest = { target: 'offscreen', type: 'record', streamId, rect, viewport, dpr, host, tabId: tab.id };
    const reply = (await deps.toOffscreen(record)) as RecordStartReply | undefined;
    if (reply?.ok) return reply;
    await release(area, entry);
    return reply ?? { ok: false, message: "Couldn't start recording: the recorder didn't answer. Try again." };
  } catch (error) {
    await release(area, entry).catch(() => {});
    return { ok: false, message: `Couldn't start recording: ${message(error)}` };
  }
}

async function stop(running: Active, reason: RecordStopReason, deps: RecordingDeps): Promise<void> {
  try {
    await deps.toOffscreen({ target: 'offscreen', type: 'record-stop', reason });
  } catch (error) {
    // No offscreen document, so no recorder: forget the recording rather than refuse every later one.
    console.error('Design Curation could not stop the recording', error);
    await release(deps.area, running).catch(() => {});
  }
}

/** Stop, Esc or a resize in tab `tabId`. Only the tab being recorded can stop it. */
export async function stopTabRecording(tabId: number, reason: 'stop' | 'escape' | 'resize', deps: RecordingDeps): Promise<void> {
  const running = await active(deps.area);
  if (running?.tabId === tabId) await stop(running, reason, deps);
}

/** A tab closed: if it was recording, stop, and send the clip to save.html since the tab can't show a panel. */
export async function tabClosed(tabId: number, deps: RecordingDeps): Promise<void> {
  const running = await active(deps.area);
  if (running?.tabId !== tabId) return;
  const closed: Active = { ...running, closed: true };
  await deps.area.set({ [KEY]: closed });
  await stop(closed, 'tab-closed', deps);
}

/** A tab's address changed: if it was recording and this is more than a new #hash, stop. */
export async function tabNavigated(tabId: number, url: string, deps: RecordingDeps): Promise<void> {
  const running = await active(deps.area);
  if (running?.tabId !== tabId || withoutHash(url) === withoutHash(running.tabUrl)) return;
  await stop(running, 'navigated', deps);
}

/** Whether the tab's content script took the result, which it does only while it still shows that recording. */
async function delivered(tabId: number, result: RecordingResult, deps: RecordingDeps): Promise<boolean> {
  try {
    const reply = (await deps.toTab(tabId, { type: 'recording-finished', result })) as { handled?: boolean } | undefined;
    return reply?.handled === true;
  } catch {
    return false;
  }
}

/**
 * The offscreen recorder finished for `tabId`. The tab's page opens the panel on the clip; a tab that closed or
 * navigated away (its new page doesn't know the recording) gets save.html in a new tab instead, so the clip isn't
 * lost. A failure the page can't show becomes a notification.
 */
export async function recordingFinished(tabId: number, result: RecordingResult, deps: RecordingDeps): Promise<void> {
  const { area } = deps;
  const running = await active(area);
  if (running?.tabId === tabId) await release(area, running);
  const tabGone = running?.tabId === tabId && running.closed === true;

  if (!result.ok) {
    await dropCarry(area, tabId);
    if (!tabGone && (await delivered(tabId, result, deps))) return;
    deps.notify(result.message);
    return;
  }
  if (!tabGone && (await delivered(tabId, result, deps))) return;

  const init: PanelInit = {
    kind: 'recording',
    tabUrl: running?.tabUrl ?? '',
    pageTitle: running?.pageTitle ?? '',
    captureId: result.captureId,
    mime: result.mime,
  };
  await area.set({ [saveInitKey(result.captureId)]: withCarry(init, await takeCarry(area, tabId, deps.now())) });
  await deps.openSavePage(result.captureId);
}
