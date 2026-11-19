// Messages between the extension's contexts. Each union is discriminated on `type`;
// later features add their members here.
import type { SaveFields } from './api.ts';
import type { SaveKind } from './categories.ts';
import type { Settings } from './settings.ts';

/**
 * Service worker → content script. `ping` answers whether a content script is listening in the tab.
 * `start` begins a save: `srcUrl` is the right-clicked image or video, `linkUrl` the right-clicked link.
 */
export type BgToContent = { type: 'ping' } | { type: 'start'; kind: SaveKind; srcUrl?: string; linkUrl?: string };

/** Content script → service worker. */
export type ContentToBg = { type: 'open-options' };

/** A right-clicked video, as the content script found it. `primary: 'choose'` means the file can't be had. */
export type VideoChoice = { fileUrl?: string; canRecord: boolean; primary: 'link' | 'file' | 'choose' };

/**
 * What the panel is opened with. `url` is what a page or link save sends. An image's bytes come from `fetchUrl`
 * and a video's from `videoChoice.fileUrl`: the host sends what the page could fetch, and the panel fetches them
 * itself when the page couldn't. `captureId` is media already in the store (snapshots and recordings).
 */
export type PanelInit = {
  kind: SaveKind;
  tabUrl: string;
  pageTitle: string;
  url?: string;
  fetchUrl?: string;
  convertToPng?: boolean;
  captureId?: string;
  mime?: string;
  videoChoice?: VideoChoice;
};

/** Panel iframe → the content script hosting it. Seen by the page too, so never anything secret. */
export type PanelToHost =
  | { type: 'ready' }
  | { type: 'close' }
  | { type: 'resize'; height: number }
  | { type: 'record-element' }
  | { type: 'saved' };

/**
 * Content script host → panel iframe. For an image or video save the host always follows `init` with one
 * `media` message: the bytes the page fetched, or null when it couldn't.
 */
export type HostToPanel = { type: 'init'; init: PanelInit } | { type: 'media'; blob: Blob | null } | { type: 'focus' };

/** Extension page → service worker. `popup-action` runs one of the popup's buttons on its tab, like a menu item. */
export type PageToBg = { type: 'ensure-offscreen' } | { type: 'popup-action'; kind: SaveKind; tabId: number };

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
