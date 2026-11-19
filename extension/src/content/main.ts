// Content script: answers the service worker's `start` messages and owns this tab's TabSession.
// Built as one IIFE (vite.content.config.ts), so no dynamic imports here or in anything it imports.
import type { SaveKind } from '../shared/categories.ts';
import type { Rect } from '../shared/geometry.ts';
import { planImageSave, planVideoSave } from '../shared/mediaPlan.ts';
import type { BgToContent, ContentToBg, PanelInit } from '../shared/messages.ts';
import { getVideoSitePref } from '../shared/videoPref.ts';
import { fetchMedia } from './fetchMedia.ts';
import { trackContextTarget } from './contextTarget.ts';
import { focusPanel, isPanelOpen, openPanel } from './panelHost.ts';
import { selectArea } from './selection.ts';
import { TabSession } from './session.ts';
import { elementRect, takeSnapshot } from './snapshot.ts';

type Start = Extract<BgToContent, { type: 'start' }>;

const IMAGE_ERROR = "Couldn't get this image.";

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

  /** Task 8 replaces this: record the video element's on-screen box. For now the panel has just closed. */
  function onRecordElement(_video: HTMLVideoElement | null): void {}

  /** `element` is the right-clicked image or video, for the panel's "snapshot it" and "record it" fallbacks. */
  function showPanel(init: PanelInit, media?: Promise<Blob | null>, element: Element | null = null): Promise<void> {
    return openPanel(init, media, message => {
      if (message.type === 'close') session.end();
      if (message.type === 'record-element') {
        session.end();
        onRecordElement(element instanceof HTMLVideoElement ? element : null);
      }
      if (message.type === 'snapshot-element') {
        session.end();
        if (element) void snapshotElement(element);
        else notify(IMAGE_ERROR);
      }
    });
  }

  /**
   * Takes the shot of `rect` and opens the panel on it. The tab is held in `selecting` and every overlay is already
   * off the page. Whatever happens, the tab ends up idle or showing the panel, and a failure is shown.
   */
  async function snapshotRect(rect: Rect, kind: 'snapshot' | 'image'): Promise<void> {
    const shot = await takeSnapshot(rect, { dpr: window.devicePixelRatio, nextFrame, send: message => chrome.runtime.sendMessage(message) });
    session.end();
    if (!shot.ok) return notify(shot.message);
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
    if (!rect) return notify(IMAGE_ERROR);
    if (!session.begin('selecting')) return;
    await snapshotRect(rect, 'image');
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
    if (kind === 'recording') {
      // Task 8 adds the recording here. Until then only the guard runs, so nothing stacks.
      if (session.begin('selecting')) session.end();
      return;
    }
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
    }
  }

  chrome.runtime.onMessage.addListener((message: BgToContent, _sender, sendResponse) => {
    if (message.type === 'ping') sendResponse({ ok: true });
    if (message.type === 'start') {
      // Answer at once: the service worker treats no answer as a page the extension can't run on.
      sendResponse({ ok: true });
      void start(message);
    }
  });
}
