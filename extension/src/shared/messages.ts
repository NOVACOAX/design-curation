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

/**
 * Content script → service worker. `panel-register` hands the worker the init for a panel about to open, under a
 * random nonce that only the content script and the panel's own URL know (ruling R10).
 */
export type ContentToBg = { type: 'open-options' } | { type: 'panel-register'; nonce: string; init: PanelInit };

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

/** Panel iframe → the content script hosting it. Seen by the page too, so never anything secret (nor the nonce). */
export type PanelToHost =
  | { type: 'close' }
  | { type: 'resize'; height: number }
  | { type: 'record-element' }
  | { type: 'saved' };

/**
 * Content script host → panel iframe. Each carries the panel's nonce; the panel drops anything without it. The panel
 * gets its init from the service worker, never from a message. For an image or video save the host sends one
 * `media` message once the iframe has loaded: the bytes the page fetched, or null when it couldn't.
 */
export type HostToPanel = { type: 'media'; nonce: string; blob: Blob | null } | { type: 'focus'; nonce: string };

/**
 * Extension page → service worker. `popup-action` runs one of the popup's buttons on its tab, like a menu item.
 * `panel-init` is the panel claiming the init registered under its nonce; the worker answers `{ init }` once.
 */
export type PageToBg =
  | { type: 'ensure-offscreen' }
  | { type: 'popup-action'; kind: SaveKind; tabId: number }
  | { type: 'panel-init'; nonce: string };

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
