// Content script: answers the service worker's `start` messages and owns this tab's TabSession.
// Built as one IIFE (vite.content.config.ts), so no dynamic imports here or in anything it imports.
import type { SaveKind } from '../shared/categories.ts';
import { planImageSave, planVideoSave } from '../shared/mediaPlan.ts';
import type { BgToContent, PanelInit } from '../shared/messages.ts';
import { getVideoSitePref } from '../shared/videoPref.ts';
import { fetchMedia } from './fetchMedia.ts';
import { focusPanel, openPanel } from './panelHost.ts';
import { TabSession } from './session.ts';

type Start = Extract<BgToContent, { type: 'start' }>;

// The service worker injects this file into tabs opened before the extension loaded; never run twice in one page.
const loaded = window as unknown as { designCurationContent?: boolean };
if (!loaded.designCurationContent) {
  loaded.designCurationContent = true;
  listen();
}

function listen(): void {
  const session = new TabSession();
  /** What was last right-clicked, so a menu item can find the image or video element behind its srcUrl. */
  let contextTarget: Element | null = null;

  document.addEventListener(
    'contextmenu',
    event => {
      const target = event.composedPath()[0];
      contextTarget = target instanceof Element ? target : null;
    },
    true,
  );

  function findElement<K extends 'img' | 'video'>(tag: K, srcUrl: string | undefined): HTMLElementTagNameMap[K] | null {
    const near = contextTarget?.closest(tag);
    if (near) return near as HTMLElementTagNameMap[K];
    if (!srcUrl) return null;
    return [...document.querySelectorAll(tag)].find(el => el.currentSrc === srcUrl || el.src === srcUrl) ?? null;
  }

  const pageInit = (kind: SaveKind) => ({ kind, tabUrl: location.href, pageTitle: document.title });

  /** Task 8 replaces this: record the video element's on-screen box. For now the panel has just closed. */
  function onRecordElement(_video: HTMLVideoElement | null): void {}

  function showPanel(init: PanelInit, media?: Promise<Blob | null>, video: HTMLVideoElement | null = null): void {
    openPanel(init, media, message => {
      if (message.type === 'close') session.end();
      if (message.type === 'record-element') {
        session.end();
        onRecordElement(video);
      }
    });
  }

  function saveImage(srcUrl: string | undefined): void {
    const img = findElement('img', srcUrl);
    const plan = planImageSave(img ?? { currentSrc: srcUrl ?? '', src: srcUrl ?? '' });
    if (plan.kind === 'snapshot-element') {
      // No address to fetch: the panel reports it can't get the image (Task 7 snapshots the element instead).
      showPanel(pageInit('image'), Promise.resolve(null));
      return;
    }
    showPanel({ ...pageInit('image'), fetchUrl: plan.url, convertToPng: plan.convertToPng }, fetchMedia(plan.url));
  }

  async function saveVideo(srcUrl: string | undefined): Promise<void> {
    const video = findElement('video', srcUrl);
    const sitePref = await getVideoSitePref(location.hostname).catch(() => undefined);
    const plan = planVideoSave(video ?? { currentSrc: srcUrl ?? '' }, location.href, sitePref);
    const box = video?.getBoundingClientRect();
    const canRecord = !!box && box.width > 0 && box.height > 0;
    // A file the panel then can't get (not fetchable, or not video/*) turns into the link-or-record choice there.
    const videoChoice =
      plan.fileUrl && plan.primary !== 'choose'
        ? { primary: plan.primary, fileUrl: plan.fileUrl, canRecord }
        : { primary: 'choose' as const, canRecord };
    showPanel({ ...pageInit('video'), videoChoice }, plan.fileUrl ? fetchMedia(plan.fileUrl) : Promise.resolve(null), video);
  }

  async function start(message: Start): Promise<void> {
    const { kind } = message;
    if (kind === 'snapshot' || kind === 'recording') {
      // Tasks 7 and 8 add the area selection here. Until then only the guard runs, so nothing stacks.
      if (session.begin('selecting')) session.end();
      return;
    }
    if (!session.begin('panel', focusPanel)) return;
    try {
      if (kind === 'page') showPanel({ ...pageInit('page'), url: location.href });
      else if (kind === 'link') showPanel({ ...pageInit('link'), url: message.linkUrl ?? location.href });
      else if (kind === 'image') saveImage(message.srcUrl);
      else await saveVideo(message.srcUrl);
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
