// Messages between the extension's contexts. Each union is discriminated on `type`;
// later features add their members here.
import type { SaveFields } from './api.ts';
import type { Settings } from './settings.ts';

/** Service worker → content script. `ping` answers whether a content script is listening in the tab. */
export type BgToContent = { type: 'ping' };

/** Content script → service worker. */
export type ContentToBg = { type: 'open-options' };

/** Panel iframe → the content script hosting it. */
export type PanelToHost = { type: 'close' } | { type: 'resize'; height: number };

/** What the panel is opened with. */
export type PanelInit = { tabUrl: string; pageTitle: string; url?: string };

/** Content script host → panel iframe. */
export type HostToPanel = { type: 'init'; init: PanelInit };

/** Extension page → service worker. */
export type PageToBg = { type: 'ensure-offscreen' };

/**
 * Anything sent to the offscreen document carries `target: 'offscreen'`; its listener ignores the rest and the
 * service worker ignores these. The offscreen document has no chrome.storage, so an upload carries the settings.
 * The upload reads its file from the media store by `captureId`; without one, `payload.url` is what gets saved.
 */
export type OffscreenRequest = {
  target: 'offscreen';
  type: 'upload';
  settings: Settings;
  captureId?: string;
  payload: SaveFields & { url?: string };
};

/** Offscreen document → whoever is listening (the panel). Broadcast while an upload with a `captureId` runs. */
export type UploadProgress = { type: 'upload-progress'; captureId: string; fraction: number };
