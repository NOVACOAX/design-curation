// Content script: answers the service worker's `start` messages and owns this tab's TabSession.
// Built as one IIFE (vite.content.config.ts), so no dynamic imports here or in anything it imports.
import type { SaveKind } from '../shared/categories.ts';
import type { Rect } from '../shared/geometry.ts';
import { planImageSave, planVideoSave } from '../shared/mediaPlan.ts';
import type { BgToContent, ContentToBg, PanelInit, RecordingResult } from '../shared/messages.ts';
import { getVideoSitePref } from '../shared/videoPref.ts';
import { fetchMedia } from './fetchMedia.ts';
import { trackContextTarget } from './contextTarget.ts';
import { focusPanel, isPanelOpen, openPanel } from './panelHost.ts';
import { showRecordFrame } from './recordFrame.ts';
import { beginRecording } from './recording.ts';
import type { ActiveRecording } from './recording.ts';
import { selectArea } from './selection.ts';
import { TabSession } from './session.ts';
import { elementRect, takeSnapshot } from './snapshot.ts';

type Start = Extract<BgToContent, { type: 'start' }>;

const IMAGE_ERROR = "Couldn't get this image.";
const VIDEO_OFF_SCREEN = "The video isn't on screen. Scroll to it and try again.";

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/** A failure with no panel to show it in becomes a notification from the worker. */
function notify(message: string): void {
  const request: ContentToBg = { type: 'notify', message };
  chrome.runtime.sendMessage(request).catch(error => console.error('Design Curation:', message, error));
}

// The service worker injects this file into tabs opened before the extension loaded; never run twice in one page.
const loaded = window as unknown as { designCurationContent?: boolean };
if (!loaded.designCurationContent) {
  loaded.designCurationContent = true;
  listen();
}

function listen(): void {
  const session = new TabSession();
  const contextTarget = trackContextTarget(document);

  const pageInit = (kind: SaveKind) => ({ kind, tabUrl: location.href, pageTitle: document.title });

  /** The recording this tab is showing, with the page it started on. */
  let recording: (ActiveRecording & { started: PanelInit }) | null = null;

  /**
   * True from a panel handing its notes to the worker for its replacement (a snapshot of the image, a recording of
   * the video) until that replacement's panel opens. A replacement that ends without a panel tells the worker to
   * drop them, so they never land in an unrelated panel later.
   */
  let carrying = false;
  const fail = (message: string) => {
    notify(message);
    if (!carrying) return;
    carrying = false;
    const drop: ContentToBg = { type: 'carry-drop' };
    chrome.runtime.sendMessage(drop).catch(() => {});
  };

  /** `element` is the right-clicked image or video, for the panel's "snapshot it" and "record it" fallbacks. */
  function showPanel(init: PanelInit, media?: Promise<Blob | null>, element: Element | null = null): Promise<void> {
    carrying = false; // this panel's register uses up any carried notes (the worker merges or drops them)
    return openPanel(init, media, message => {
      if (message.type === 'close') session.end();
      if (message.type === 'record-element') {
        session.end();
        carrying = true;
        void recordElement(element);
      }
      if (message.type === 'snapshot-element') {
        session.end();
        carrying = true;
        if (element) void snapshotElement(element);
        else fail(IMAGE_ERROR);
      }
    });
  }

  /**
   * Takes the shot of `rect` and opens the panel on it. The tab is held in `selecting` and every overlay is already
   * off the page. Whatever happens, the tab ends up idle or showing the panel, and a failure is shown.
   */
  async function snapshotRect(rect: Rect, kind: 'snapshot' | 'image'): Promise<void> {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const shot = await takeSnapshot(rect, { viewport, nextFrame, send: message => chrome.runtime.sendMessage(message) });
    session.end();
    if (!shot.ok) return fail(shot.message);
    session.begin('panel', focusPanel);
    try {
      await showPanel({ ...pageInit(kind), captureId: shot.captureId, mime: shot.mime });
      session.shown(isPanelOpen);
    } catch (error) {
      // The PNG stays in the media store until the 24 h sweep; nothing in the page can reach that store.
      console.error('Design Curation could not open the save panel', error);
      session.end();
      notify("Couldn't open the save panel, so the snapshot wasn't saved. Try again.");
    }
  }

  /** The page dims, the user drags a box, and the panel opens on a snapshot of it. */
  async function snapshotArea(): Promise<void> {
    if (!session.begin('selecting')) return;
    const rect = await selectArea(document).catch(() => null);
    if (!rect) return session.end();
    await snapshotRect(rect, 'snapshot');
  }

  /** Saves an image that can't be fetched as a snapshot of its on-screen box. Call with the tab idle. */
  async function snapshotElement(el: Element): Promise<void> {
    const rect = elementRect(el, window.innerWidth, window.innerHeight);
    if (!rect) return fail(IMAGE_ERROR);
    if (!session.begin('selecting')) return;
    await snapshotRect(rect, 'image');
  }

  /**
   * Records `rect`. The frame and Stop bar appear once a recorder is running; the clip comes back later as
   * `recording-finished`. Call with the tab idle and every overlay of ours off the page.
   */
  async function recordRect(rect: Rect): Promise<void> {
    if (!session.begin('recording', () => recording?.reveal())) return;
    const started = pageInit('recording');
    const result = await beginRecording(rect, {
      win: window,
      host: location.hostname,
      send: message => chrome.runtime.sendMessage(message),
      showFrame: showRecordFrame,
      onGivenUp: () => {
        recording = null;
        session.end();
        // Not `fail`: a clip that finishes after all still opens in save.html, with any carried notes.
        carrying = false;
        notify("The recording didn't come back. If it finishes later, it opens in its own tab.");
      },
    });
    if (!result.ok) {
      session.end();
      return fail(result.message);
    }
    recording = { ...result.recording, started };
  }

  /** The page dims, the user drags a box, and it records until Stop. */
  async function recordArea(): Promise<void> {
    if (!session.begin('selecting')) return;
    const rect = await selectArea(document).catch(() => null);
    session.end();
    if (rect) await recordRect(rect);
  }

  /** "Record it" from a video's panel: records the video's on-screen box. Call with the tab idle. */
  async function recordElement(el: Element | null): Promise<void> {
    const rect = el instanceof HTMLVideoElement ? elementRect(el, window.innerWidth, window.innerHeight) : null;
    if (!rect) return fail(VIDEO_OFF_SCREEN);
    await recordRect(rect);
  }

  /** The clip is stored (or failed): take the frame down and open the panel on it. */
  async function finishRecording(active: ActiveRecording & { started: PanelInit }, result: RecordingResult): Promise<void> {
    active.close();
    recording = null;
    session.end();
    if (!result.ok) return fail(result.message);
    session.begin('panel', focusPanel);
    try {
      await showPanel({ ...active.started, captureId: result.captureId, mime: result.mime });
      session.shown(isPanelOpen);
    } catch (error) {
      // The clip stays in the media store until the 24 h sweep; nothing in the page can reach that store.
      console.error('Design Curation could not open the save panel', error);
      session.end();
      notify("Couldn't open the save panel, so the recording wasn't saved. Try again.");
    }
  }

  /** Called with the tab held for the panel. */
  function saveImage(srcUrl: string | undefined): Promise<void> {
    const img = contextTarget.take('img', srcUrl);
    const plan = planImageSave(img ?? { currentSrc: srcUrl ?? '', src: srcUrl ?? '' });
    const onScreen = !!img && elementRect(img, window.innerWidth, window.innerHeight) !== null;
    if (plan.kind === 'snapshot-element') {
      // No address to fetch: snapshot the element, or say so in the panel when it isn't on screen.
      if (!img || !onScreen) return showPanel(pageInit('image'), Promise.resolve(null));
      session.end();
      return snapshotElement(img);
    }
    const init: PanelInit = { ...pageInit('image'), fetchUrl: plan.url, convertToPng: plan.convertToPng, canSnapshot: onScreen };
    return showPanel(init, fetchMedia(plan.url), img);
  }

  async function saveVideo(srcUrl: string | undefined): Promise<void> {
    const video = contextTarget.take('video', srcUrl);
    const sitePref = await getVideoSitePref(location.hostname).catch(() => undefined);
    const plan = planVideoSave(video ?? { currentSrc: srcUrl ?? '' }, location.href, sitePref);
    const box = video?.getBoundingClientRect();
    const canRecord = !!box && box.width > 0 && box.height > 0;
    // A file the panel then can't get (not fetchable, or not video/*) turns into the link-or-record choice there.
    const videoChoice =
      plan.fileUrl && plan.primary !== 'choose'
        ? { primary: plan.primary, fileUrl: plan.fileUrl, canRecord }
        : { primary: 'choose' as const, canRecord };
    await showPanel({ ...pageInit('video'), videoChoice }, plan.fileUrl ? fetchMedia(plan.fileUrl) : Promise.resolve(null), video);
  }

  async function start(message: Start): Promise<void> {
    const { kind } = message;
    if (kind === 'snapshot') return snapshotArea();
    if (kind === 'recording') return recordArea();
    if (kind === 'link' && !message.linkUrl) {
      // The worker refuses these with a notification; never fall back to saving the page instead.
      console.error('Design Curation: a link save arrived without the link');
      return;
    }
    if (!session.begin('panel', focusPanel)) return;
    try {
      if (kind === 'page') await showPanel({ ...pageInit('page'), url: location.href });
      else if (kind === 'link') await showPanel({ ...pageInit('link'), url: message.linkUrl });
      else if (kind === 'image') await saveImage(message.srcUrl);
      else await saveVideo(message.srcUrl);
      // Only now is there a panel to check on: a panel the page later removes behind our back frees the tab.
      session.shown(isPanelOpen);
    } catch (error) {
      console.error('Design Curation could not open the save panel', error);
      session.end();
      notify("Couldn't open the save panel. Try again.");
    }
  }

  chrome.runtime.onMessage.addListener((message: BgToContent, _sender, sendResponse) => {
    if (message.type === 'ping') sendResponse({ ok: true });
    if (message.type === 'start') {
      // Answer at once: the service worker treats no answer as a page the extension can't run on.
      sendResponse({ ok: true });
      void start(message);
    }
    if (message.type === 'recording-finished') {
      // Not ours (this page loaded after the recording began, or gave up on it): the worker opens save.html instead.
      sendResponse({ handled: recording !== null });
      if (recording) void finishRecording(recording, message.result);
    }
  });
}
